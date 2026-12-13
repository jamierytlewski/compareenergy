import { env, waitUntil } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import {
	providerConnectionsTable,
	utilityapiIntervalsTable,
	utilityapiWebhooksTable,
	user
} from '../../../db/schema';
import { decryptSecret, verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { checkRateLimit } from '#lib/server/rateLimit.ts';
import {
	fetchAndSyncUtilityApiIntervals,
	resolveUtilityApiToken,
	syncUtilityApiMeterIncremental,
	UTILITYAPI_ENV_TOKEN_SENTINEL
} from '#lib/server/utilityapi.ts';
import { isPlainObject, readBoundedText } from '#lib/server/validation.ts';
import type { Webhook } from '../../../models/UtilityApi/WebHook';

const MAX_WEBHOOK_BYTES = 256 * 1024;
const MAX_EVENTS_PER_WEBHOOK = 25;
const MAX_SEEN_EVENT_UIDS = 500;
const seenEventUids = new Set<string>();

function rememberEventUid(uid: string): boolean {
	if (seenEventUids.has(uid)) {
		return false;
	}
	if (seenEventUids.size >= MAX_SEEN_EVENT_UIDS) {
		const oldest = seenEventUids.values().next().value;
		if (oldest !== undefined) seenEventUids.delete(oldest);
	}
	seenEventUids.add(uid);
	return true;
}

export const POST: RequestHandler = async ({ request }) => {
	const expectedSecret = env.UTILITY_API_WEBHOOK_SECRET;
	const providedSecret = request.headers.get('x-utilityapi-secret');
	const isAuthorized = await verifySecretConstantTime(providedSecret, expectedSecret);
	if (!isAuthorized) {
		console.warn(
			JSON.stringify({
				event: 'utilityapi_webhook_unauthorized',
				hasProvidedSecret: Boolean(providedSecret),
				hasExpectedSecret: Boolean(expectedSecret)
			})
		);
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const rl = checkRateLimit('utilityapi_webhook', { limit: 60, windowMs: 60_000 });
	if (!rl.allowed) {
		return json(
			{ error: 'Rate limit exceeded' },
			{ status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
		);
	}

	const rawBody = await readBoundedText(request, MAX_WEBHOOK_BYTES);
	if (rawBody === null) {
		return json({ error: 'Webhook payload exceeds 256 KB limit' }, { status: 413 });
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawBody);
	} catch {
		return json({ error: 'Invalid JSON webhook payload' }, { status: 400 });
	}
	if (!isPlainObject(parsed)) {
		return json({ error: 'Invalid JSON webhook payload' }, { status: 400 });
	}
	const response = parsed as unknown as Webhook;
	const events = Array.isArray(response.events)
		? response.events.slice(0, MAX_EVENTS_PER_WEBHOOK)
		: [];
	const db = getDb();

	try {
		await db.insert(utilityapiWebhooksTable).values({
			payload_json: JSON.stringify(response),
			received_at: new Date().toISOString()
		});
	} catch (error) {
		console.error(
			JSON.stringify({
				event: 'utilityapi_webhook_log_error',
				error: error instanceof Error ? error.message : String(error)
			})
		);
	}

	const processEvents = async () => {
		for (const event of events) {
			if (!isPlainObject(event) || typeof event.meter_uid !== 'string' || !event.meter_uid) {
				continue;
			}
			const eventUid = typeof event.uid === 'string' ? event.uid.trim() : '';
			if (eventUid && !rememberEventUid(eventUid)) {
				continue;
			}
			try {
				const matchingConn = await db
					.select()
					.from(providerConnectionsTable)
					.where(
						and(
							eq(providerConnectionsTable.provider, 'utilityapi'),
							eq(providerConnectionsTable.external_account_id, event.meter_uid)
						)
					)
					.limit(1);

				const siteId = matchingConn[0]?.site_id ?? null;
				const connection = matchingConn[0];
				const decryptedToken = await decryptSecret(connection?.access_token);
				const owner =
					decryptedToken === UTILITYAPI_ENV_TOKEN_SENTINEL && connection
						? await db
								.select({ email: user.email })
								.from(user)
								.where(eq(user.id, connection.user_id))
								.limit(1)
						: [];
				const token = resolveUtilityApiToken(decryptedToken, owner[0]?.email);

				if (!token) {
					console.warn(
						JSON.stringify({
							event: 'utilityapi_webhook_missing_token',
							meterUid: event.meter_uid,
							eventType: event.type
						})
					);
					continue;
				}

				if (
					event.type === 'meter_historical_collection_finished_successful' ||
					event.type === 'meter_intervals_added'
				) {
					const existingCountRows = await db
						.select({ id: utilityapiIntervalsTable.id })
						.from(utilityapiIntervalsTable)
						.where(eq(utilityapiIntervalsTable.meter_uid, event.meter_uid))
						.limit(1);

					const result = await syncUtilityApiMeterIncremental(db, {
						meterUid: event.meter_uid,
						siteId,
						token,
						fullIfEmpty:
							event.type === 'meter_historical_collection_finished_successful' &&
							existingCountRows.length === 0
					});

					if (matchingConn[0]) {
						const nowIso = new Date().toISOString();
						await db
							.update(providerConnectionsTable)
							.set({ last_sync_at: nowIso, updated_at: nowIso })
							.where(eq(providerConnectionsTable.id, matchingConn[0].id));
					}

					console.log(
						JSON.stringify({
							event: 'utilityapi_webhook_synced',
							meterUid: event.meter_uid,
							eventType: event.type,
							syncedCount: result.syncedCount,
							pagesFetched: result.pagesFetched
						})
					);
				} else if (event.type === 'archive') {
					const result = await fetchAndSyncUtilityApiIntervals(db, {
						meterUid: event.meter_uid,
						siteId,
						start: event.ts,
						token
					});
					console.log(
						JSON.stringify({
							event: 'utilityapi_webhook_archive_synced',
							meterUid: event.meter_uid,
							syncedCount: result.syncedCount
						})
					);
				}
			} catch (err) {
				console.error(
					JSON.stringify({
						event: 'utilityapi_webhook_event_error',
						meterUid: event.meter_uid,
						eventType: event.type,
						error: err instanceof Error ? err.message : String(err)
					})
				);
			}
		}
	};

	waitUntil(processEvents());

	return new Response('Webhook received', { status: 200 });
};
