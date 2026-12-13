import { env } from 'cloudflare:workers';
import { fail } from '@sveltejs/kit';
import { and, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { providerConnectionsTable, sitesTable, utilityapiIntervalsTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import {
	getOrCreateDefaultSite,
	getUserProviderConnection,
	upsertProviderConnection
} from '#lib/server/sites.ts';
import { formatDateInTimeZone, toSiteLocalDate } from '#lib/server/timezone.ts';
import { isValidIsoDate } from '#lib/server/validation.ts';
import {
	fetchAndSyncUtilityApiIntervals,
	fetchUtilityApiMeters,
	canUseSharedUtilityApiKey,
	resolveUtilityApiToken,
	UTILITYAPI_ENV_TOKEN_SENTINEL,
	type UtilityApiMeter
} from '#lib/server/utilityapi.ts';
import type { Actions, PageServerLoad } from './$types';

export interface UtilityApiDailySummary {
	date: string;
	fwdKwh: number;
	revKwh: number;
	netKwh: number;
	intervals: number;
}

function parseMetersMetadata(raw?: string | null): UtilityApiMeter[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as { meters?: UtilityApiMeter[] };
		return Array.isArray(parsed.meters) ? parsed.meters : [];
	} catch {
		return [];
	}
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		return {
			authenticated: false as const,
			site: null,
			meterUid: '',
			hasSavedToken: false,
			hasEnvApiKey: Boolean(env.UTILITY_API_KEY),
			lastSyncAt: null as string | null,
			discoveredMeters: [] as UtilityApiMeter[],
			stats: {
				intervalCount: 0,
				earliestStart: null as string | null,
				latestEnd: null as string | null
			},
			dailySummary: [] as UtilityApiDailySummary[]
		};
	}

	const db = getDb();
	const site = await getOrCreateDefaultSite(db, locals.user);
	const connection = await getUserProviderConnection(db, locals.user.id, 'utilityapi');
	const meterUid = connection?.external_account_id || site.utilityapi_meter_uid || '';
	const discoveredMeters = parseMetersMetadata(connection?.metadata_json);

	let intervalCount = 0;
	let earliestStart: string | null = null;
	let latestEnd: string | null = null;
	let dailySummary: UtilityApiDailySummary[] = [];

	if (meterUid) {
		const statsRows = await db
			.select({
				count: sql<number>`COUNT(*)`,
				earliest: sql<string | null>`MIN(${utilityapiIntervalsTable.start})`,
				latest: sql<string | null>`MAX(${utilityapiIntervalsTable.end})`
			})
			.from(utilityapiIntervalsTable)
			.where(
				and(
					eq(utilityapiIntervalsTable.meter_uid, meterUid),
					or(
						eq(utilityapiIntervalsTable.site_id, site.id),
						isNull(utilityapiIntervalsTable.site_id)
					)
				)
			);

		intervalCount = Number(statsRows[0]?.count ?? 0);
		earliestStart = statsRows[0]?.earliest ?? null;
		latestEnd = statsRows[0]?.latest ?? null;

		const cutoffDate = new Date();
		cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 32);
		const recentRows = await db
			.select({
				start: utilityapiIntervalsTable.start,
				fwd_kwh: utilityapiIntervalsTable.fwd_kwh,
				rev_kwh: utilityapiIntervalsTable.rev_kwh,
				net_kwh: utilityapiIntervalsTable.net_kwh
			})
			.from(utilityapiIntervalsTable)
			.where(
				and(
					eq(utilityapiIntervalsTable.meter_uid, meterUid),
					or(
						eq(utilityapiIntervalsTable.site_id, site.id),
						isNull(utilityapiIntervalsTable.site_id)
					),
					gte(utilityapiIntervalsTable.start, cutoffDate.toISOString())
				)
			)
			.orderBy(desc(utilityapiIntervalsTable.start));

		const byDay = new Map<
			string,
			{ fwdKwh: number; revKwh: number; netKwh: number; intervals: number }
		>();
		for (const row of recentRows) {
			const date = toSiteLocalDate(row.start, site.timezone);
			if (!date) continue;
			const agg = byDay.get(date) ?? { fwdKwh: 0, revKwh: 0, netKwh: 0, intervals: 0 };
			const fwd = row.fwd_kwh ?? 0;
			const rev = Math.abs(row.rev_kwh ?? 0);
			const net =
				row.fwd_kwh != null && row.rev_kwh != null ? fwd - rev : (row.net_kwh ?? fwd - rev);
			agg.fwdKwh += fwd;
			agg.revKwh += rev;
			agg.netKwh += net;
			agg.intervals += 1;
			byDay.set(date, agg);
		}

		dailySummary = Array.from(byDay.entries())
			.sort((a, b) => b[0].localeCompare(a[0]))
			.slice(0, 30)
			.map(([date, agg]) => ({
				date,
				fwdKwh: Number(agg.fwdKwh.toFixed(2)),
				revKwh: Number(agg.revKwh.toFixed(2)),
				netKwh: Number(agg.netKwh.toFixed(2)),
				intervals: agg.intervals
			}));
	}

	return {
		authenticated: true as const,
		site,
		meterUid,
		hasSavedToken: Boolean(
			connection?.access_token && connection.access_token !== UTILITYAPI_ENV_TOKEN_SENTINEL
		),
		hasEnvApiKey: Boolean(env.UTILITY_API_KEY),
		lastSyncAt: connection?.last_sync_at ?? null,
		discoveredMeters,
		stats: {
			intervalCount,
			earliestStart,
			latestEnd
		},
		dailySummary
	};
};

function getFormText(formData: FormData, key: string, fallback = ''): string {
	const value = formData.get(key);
	return typeof value === 'string' ? value : fallback;
}

export const actions: Actions = {
	save_config: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const rawToken = getFormText(formData, 'api_token').trim();
		if (rawToken === UTILITYAPI_ENV_TOKEN_SENTINEL) {
			return fail(400, {
				error: 'Enter a user-owned UtilityAPI token, not a server token marker.'
			});
		}
		let meterUid = getFormText(formData, 'meter_uid').trim();
		const utilityName = getFormText(formData, 'utility_name').trim();

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const existing = await getUserProviderConnection(db, locals.user.id, 'utilityapi');

		const storedToken =
			rawToken ||
			(existing?.access_token && existing.access_token !== UTILITYAPI_ENV_TOKEN_SENTINEL
				? existing.access_token
				: '') ||
			(env.UTILITY_API_KEY && canUseSharedUtilityApiKey(locals.user.email)
				? UTILITYAPI_ENV_TOKEN_SENTINEL
				: '');

		if (!storedToken) {
			return fail(400, {
				error:
					'Enter a user-owned UtilityAPI token. Shared UTILITY_API_KEY access requires exactly one allowed email.'
			});
		}

		let discoveredMeters = parseMetersMetadata(existing?.metadata_json);
		const effectiveToken = resolveUtilityApiToken(storedToken, locals.user.email);
		try {
			discoveredMeters = await fetchUtilityApiMeters(effectiveToken);
			if (!meterUid && discoveredMeters[0]?.uid) {
				meterUid = discoveredMeters[0].uid;
			}
		} catch (err) {
			logError('utilityapi_save_config_failed', { userId: locals.user.id }, err);
			return fail(400, {
				error: 'Unable to query meters from UtilityAPI with the provided token.'
			});
		}

		if (!meterUid) {
			return fail(400, {
				error: 'Please enter or select your UtilityAPI Meter UID (e.g. Consumers Energy meter).'
			});
		}
		if (!discoveredMeters.some((meter) => meter.uid === meterUid)) {
			return fail(403, {
				error: 'The selected UtilityAPI meter is not authorized for the configured token.'
			});
		}

		const nowIso = new Date().toISOString();
		await upsertProviderConnection(db, {
			userId: locals.user.id,
			siteId: site.id,
			provider: 'utilityapi',
			externalAccountId: meterUid,
			accessToken: storedToken,
			metadataJson: JSON.stringify({ meters: discoveredMeters })
		});

		await db
			.update(sitesTable)
			.set({
				utilityapi_meter_uid: meterUid,
				utility_name: utilityName || site.utility_name || 'Consumers Energy',
				updated_at: nowIso
			})
			.where(eq(sitesTable.id, site.id));

		return {
			success: true,
			message: `UtilityAPI meter ${meterUid} saved and linked to ${site.name}.`
		};
	},

	discover_meters: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const rawToken = getFormText(formData, 'api_token').trim();
		if (rawToken === UTILITYAPI_ENV_TOKEN_SENTINEL) {
			return fail(400, {
				error: 'Enter a user-owned UtilityAPI token, not a server token marker.'
			});
		}
		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const existing = await getUserProviderConnection(db, locals.user.id, 'utilityapi');
		const storedToken =
			rawToken ||
			(existing?.access_token && existing.access_token !== UTILITYAPI_ENV_TOKEN_SENTINEL
				? existing.access_token
				: '') ||
			(env.UTILITY_API_KEY && canUseSharedUtilityApiKey(locals.user.email)
				? UTILITYAPI_ENV_TOKEN_SENTINEL
				: '');
		const effectiveToken = resolveUtilityApiToken(storedToken, locals.user.email);

		if (!effectiveToken) {
			return fail(400, {
				error:
					'Provide a user-owned UtilityAPI API token first. Shared server tokens require exactly one allowed email.'
			});
		}

		try {
			const meters = await fetchUtilityApiMeters(effectiveToken);
			const previousUid = existing?.external_account_id || site.utilityapi_meter_uid;
			const chosenUid =
				meters.find((meter) => meter.uid === previousUid)?.uid || meters[0]?.uid || null;

			await upsertProviderConnection(db, {
				userId: locals.user.id,
				siteId: site.id,
				provider: 'utilityapi',
				externalAccountId: chosenUid,
				accessToken: storedToken,
				metadataJson: JSON.stringify({ meters })
			});

			if (chosenUid !== site.utilityapi_meter_uid) {
				await db
					.update(sitesTable)
					.set({ utilityapi_meter_uid: chosenUid, updated_at: new Date().toISOString() })
					.where(eq(sitesTable.id, site.id));
			}

			return {
				success: true,
				message: `Discovered ${meters.length} UtilityAPI meter(s).`
			};
		} catch (err) {
			logError('utilityapi_discover_meters_failed', { userId: locals.user.id }, err);
			return fail(400, {
				error: 'Failed to fetch UtilityAPI meters.'
			});
		}
	},

	backfill: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const preset = getFormText(formData, 'preset', '30d');
		const customStart = getFormText(formData, 'start_date').trim();
		const customEnd = getFormText(formData, 'end_date').trim();

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const connection = await getUserProviderConnection(db, locals.user.id, 'utilityapi');
		const meterUid = connection?.external_account_id || site.utilityapi_meter_uid;

		if (!meterUid) {
			return fail(400, { error: 'Save a UtilityAPI Meter UID before running a backfill.' });
		}

		const token = resolveUtilityApiToken(connection?.access_token, locals.user.email);
		if (!token) {
			return fail(400, { error: 'No UtilityAPI token configured.' });
		}

		const endDate =
			preset === 'custom' && customEnd
				? customEnd
				: formatDateInTimeZone(new Date(), site.timezone);

		let startDate = customStart;
		if (preset !== 'custom') {
			const days = preset === '365d' ? 365 : preset === '90d' ? 90 : 30;
			const d = new Date();
			d.setUTCDate(d.getUTCDate() - days);
			startDate = formatDateInTimeZone(d, site.timezone);
		}

		if (
			!startDate ||
			!isValidIsoDate(startDate) ||
			!isValidIsoDate(endDate) ||
			startDate > endDate
		) {
			return fail(400, {
				error: 'Provide valid YYYY-MM-DD start and end dates with start date on or before end date.'
			});
		}

		try {
			const meters = await fetchUtilityApiMeters(token);
			if (!meters.some((meter) => meter.uid === meterUid)) {
				return fail(403, { error: 'This UtilityAPI meter is not authorized for your token.' });
			}
			const result = await fetchAndSyncUtilityApiIntervals(db, {
				meterUid,
				siteId: site.id,
				start: startDate,
				end: endDate,
				token
			});

			const nowIso = new Date().toISOString();
			if (connection) {
				await db
					.update(providerConnectionsTable)
					.set({ last_sync_at: nowIso, updated_at: nowIso })
					.where(eq(providerConnectionsTable.id, connection.id));
			}

			return {
				success: true,
				message: `Synced ${result.syncedCount} UtilityAPI interval(s) across ${result.pagesFetched} page(s) (${startDate} to ${endDate}).`
			};
		} catch (err) {
			logError('utilityapi_backfill_failed', { userId: locals.user.id }, err);
			return fail(500, {
				error: 'UtilityAPI backfill failed.'
			});
		}
	},

	disconnect: async ({ locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);

		await db
			.delete(providerConnectionsTable)
			.where(
				and(
					eq(providerConnectionsTable.user_id, locals.user.id),
					eq(providerConnectionsTable.provider, 'utilityapi')
				)
			);

		await db
			.update(sitesTable)
			.set({ utilityapi_meter_uid: null, updated_at: new Date().toISOString() })
			.where(eq(sitesTable.id, site.id));

		return {
			success: true,
			message: 'UtilityAPI integration disconnected (stored interval history preserved).'
		};
	}
};
