import { env, waitUntil } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import {
	providerConnectionsTable,
	sitesTable,
	utilityapiIntervalsTable,
	utilityapiWebhooksTable
} from '../../../db/schema';
import { verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import {
	fetchAndSyncUtilityApiIntervals,
	resolveUtilityApiToken,
	syncUtilityApiMeterIncremental
} from '#lib/server/utilityapi.ts';
import type { Webhook } from '../../../models/UtilityApi/WebHook';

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

	let response: Webhook;
	try {
		response = (await request.json()) as Webhook;
	} catch {
		return json({ error: 'Invalid JSON webhook payload' }, { status: 400 });
	}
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
		for (const event of response.events || []) {
			try {
				const [matchingSite, matchingConn] = await Promise.all([
					db
						.select({ id: sitesTable.id })
						.from(sitesTable)
						.where(eq(sitesTable.utilityapi_meter_uid, event.meter_uid))
						.limit(1),
					db
						.select()
						.from(providerConnectionsTable)
						.where(
							and(
								eq(providerConnectionsTable.provider, 'utilityapi'),
								eq(providerConnectionsTable.external_account_id, event.meter_uid)
							)
						)
						.limit(1)
				]);

				const siteId = matchingSite[0]?.id ?? matchingConn[0]?.site_id ?? null;
				const token = resolveUtilityApiToken(matchingConn[0]?.access_token);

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
