import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { upsertEnergyData } from '../../../../db/energy';
import {
	enphaseTokensTable,
	providerConnectionsTable,
	sitesTable,
	trmnlDevicesTable,
	userEnergySitesTable,
	user,
	usersTable
} from '../../../../db/schema';
import { syncEnphaseHourly, syncEnphaseIntervals } from '#lib/enphase.ts';
import { getJwtExpiry } from '#lib/jwt.ts';
import { decryptSecret, verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb, type AppDb } from '#lib/server/db.ts';
import { fetchEcobeeRuntimeRange } from '#lib/server/ecobee.ts';
import { formatDateInTimeZone } from '#lib/server/timezone.ts';
import { isValidTeslaSiteId } from '#lib/server/validation.ts';
import {
	resolveUtilityApiToken,
	syncUtilityApiMeterIncremental,
	UTILITYAPI_ENV_TOKEN_SENTINEL
} from '#lib/server/utilityapi.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import type { EnergyHistory } from '../../../../models/EnergyHistory';
import type { TeslaResponse } from '../../../../models/TeslaResponse';

interface SyncSummary {
	teslaSyncedSites: number;
	teslaErrors: number;
	enphaseSynced: number;
	enphaseSkipped: number;
	enphaseErrors: number;
	enphaseIntervalsSynced: number;
	enphaseIntervalErrors: number;
	utilityapiSynced: number;
	utilityapiErrors: number;
	ecobeeSynced: number;
	ecobeeErrors: number;
}

async function resolveTeslaSiteTimezone(
	db: AppDb,
	teslaSiteId: string,
	siteRecordId?: string | null
): Promise<string> {
	if (siteRecordId) {
		const byId = await db
			.select({ timezone: sitesTable.timezone })
			.from(sitesTable)
			.where(eq(sitesTable.id, siteRecordId))
			.limit(1);
		if (byId[0]?.timezone) return byId[0].timezone;
	}
	const byTeslaId = await db
		.select({ timezone: sitesTable.timezone })
		.from(sitesTable)
		.where(eq(sitesTable.tesla_site_id, teslaSiteId))
		.limit(1);
	return byTeslaId[0]?.timezone || 'America/Detroit';
}

export const POST: RequestHandler = async ({ request }) => {
	const providedSecret = request.headers.get('x-cron-secret');
	const isAuthorized = await verifySecretConstantTime(providedSecret, env.CRON_SECRET);

	if (!isAuthorized) {
		console.warn(
			JSON.stringify({
				event: 'cron_sync_unauthorized',
				hasProvidedSecret: Boolean(providedSecret),
				hasExpectedSecret: Boolean(env.CRON_SECRET)
			})
		);
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const db = getDb();
	const audience = env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com';
	const summary: SyncSummary = {
		teslaSyncedSites: 0,
		teslaErrors: 0,
		enphaseSynced: 0,
		enphaseSkipped: 0,
		enphaseErrors: 0,
		enphaseIntervalsSynced: 0,
		enphaseIntervalErrors: 0,
		utilityapiSynced: 0,
		utilityapiErrors: 0,
		ecobeeSynced: 0,
		ecobeeErrors: 0
	};

	const syncedSiteIds = new Set<string>();

	// 1. Sync Tesla connections from unified provider_connections table
	try {
		const teslaConnections = await db
			.select()
			.from(providerConnectionsTable)
			.where(eq(providerConnectionsTable.provider, 'tesla'));

		for (const conn of teslaConnections) {
			if (
				!conn.external_account_id ||
				!isValidTeslaSiteId(conn.external_account_id) ||
				syncedSiteIds.has(conn.external_account_id)
			) {
				continue;
			}
			try {
				let accessToken = (await decryptSecret(conn.access_token)) ?? '';
				const refreshToken = await decryptSecret(conn.refresh_token);
				const expiry = getJwtExpiry(accessToken);
				const isExpired = expiry ? Date.now() > expiry - 5 * 60 * 1000 : true;

				if (isExpired && refreshToken) {
					const refreshed = await refreshTeslaToken(refreshToken, { userId: conn.user_id });
					accessToken = refreshed.access_token;
				}

				const timeZone = await resolveTeslaSiteTimezone(db, conn.external_account_id, conn.site_id);
				const res = await fetch(
					`${audience}/api/1/energy_sites/${encodeURIComponent(conn.external_account_id)}/calendar_history?kind=energy&period=day&time_zone=${encodeURIComponent(timeZone)}`,
					{
						headers: { Authorization: `Bearer ${accessToken}` },
						signal: AbortSignal.timeout(10_000)
					}
				);

				if (res.ok) {
					const payload = (await res.json()) as TeslaResponse<EnergyHistory>;
					if (payload?.response?.time_series?.length) {
						await upsertEnergyData(db, conn.external_account_id, payload.response.time_series);
					}
					await db
						.update(providerConnectionsTable)
						.set({ last_sync_at: new Date().toISOString(), updated_at: new Date().toISOString() })
						.where(eq(providerConnectionsTable.id, conn.id));
					syncedSiteIds.add(conn.external_account_id);
					summary.teslaSyncedSites++;
				} else {
					summary.teslaErrors++;
				}
			} catch (err) {
				summary.teslaErrors++;
				console.error(
					JSON.stringify({
						event: 'cron_tesla_connection_error',
						connectionId: conn.id,
						error: err instanceof Error ? err.message : String(err)
					})
				);
			}
		}
	} catch (err) {
		summary.teslaErrors++;
		console.error(
			JSON.stringify({
				event: 'cron_tesla_query_error',
				error: err instanceof Error ? err.message : String(err)
			})
		);
	}

	// 2. Sync legacy Tesla users_table + user_energy_sites & trmnl_devices if not already synced
	try {
		const legacyUsers = await db.select().from(usersTable);
		for (const legacyUser of legacyUsers) {
			const sites = await db
				.select()
				.from(userEnergySitesTable)
				.where(eq(userEnergySitesTable.user_email, legacyUser.email));

			if (sites.length === 0) continue;

			let accessToken = (await decryptSecret(legacyUser.access_token)) ?? '';
			const refreshToken = await decryptSecret(legacyUser.refresh_token);
			const expiry = getJwtExpiry(accessToken);
			if ((!expiry || Date.now() > expiry - 5 * 60 * 1000) && refreshToken) {
				try {
					const refreshed = await refreshTeslaToken(refreshToken, { email: legacyUser.email });
					accessToken = refreshed.access_token;
				} catch (err) {
					summary.teslaErrors++;
					console.error(
						JSON.stringify({
							event: 'cron_tesla_legacy_refresh_error',
							siteCount: sites.length,
							error: err instanceof Error ? err.message : String(err)
						})
					);
					continue;
				}
			}

			for (const site of sites) {
				if (!isValidTeslaSiteId(site.site_id) || syncedSiteIds.has(site.site_id)) continue;
				try {
					const timeZone = await resolveTeslaSiteTimezone(db, site.site_id);
					const res = await fetch(
						`${audience}/api/1/energy_sites/${encodeURIComponent(site.site_id)}/calendar_history?kind=energy&period=day&time_zone=${encodeURIComponent(timeZone)}`,
						{
							headers: { Authorization: `Bearer ${accessToken}` },
							signal: AbortSignal.timeout(10_000)
						}
					);
					if (res.ok) {
						const payload = (await res.json()) as TeslaResponse<EnergyHistory>;
						if (payload?.response?.time_series?.length) {
							await upsertEnergyData(db, site.site_id, payload.response.time_series);
						}
						syncedSiteIds.add(site.site_id);
						summary.teslaSyncedSites++;
					} else {
						summary.teslaErrors++;
					}
				} catch {
					summary.teslaErrors++;
				}
			}
		}

		const trmnlDevices = await db.select().from(trmnlDevicesTable);
		for (const device of trmnlDevices) {
			if (
				!device.energy_site_id ||
				!isValidTeslaSiteId(device.energy_site_id) ||
				!device.access_token ||
				syncedSiteIds.has(device.energy_site_id)
			) {
				continue;
			}
			try {
				let accessToken = (await decryptSecret(device.access_token)) ?? '';
				const refreshToken = await decryptSecret(device.refresh_token);
				const expiry = getJwtExpiry(accessToken);
				if ((!expiry || Date.now() > expiry - 5 * 60 * 1000) && refreshToken) {
					const refreshed = await refreshTeslaToken(refreshToken, {
						uuid: device.uuid ?? undefined,
						userId: device.user_id ?? undefined,
						email: device.user_email ?? undefined
					});
					accessToken = refreshed.access_token;
				}
				const timeZone = await resolveTeslaSiteTimezone(db, device.energy_site_id, device.site_id);
				const res = await fetch(
					`${audience}/api/1/energy_sites/${encodeURIComponent(device.energy_site_id)}/calendar_history?kind=energy&period=day&time_zone=${encodeURIComponent(timeZone)}`,
					{
						headers: { Authorization: `Bearer ${accessToken}` },
						signal: AbortSignal.timeout(10_000)
					}
				);
				if (res.ok) {
					const payload = (await res.json()) as TeslaResponse<EnergyHistory>;
					if (payload?.response?.time_series?.length) {
						await upsertEnergyData(db, device.energy_site_id, payload.response.time_series);
					}
					syncedSiteIds.add(device.energy_site_id);
					summary.teslaSyncedSites++;
				} else {
					summary.teslaErrors++;
				}
			} catch {
				summary.teslaErrors++;
			}
		}
	} catch (err) {
		summary.teslaErrors++;
		console.error(
			JSON.stringify({
				event: 'cron_tesla_legacy_error',
				error: err instanceof Error ? err.message : String(err)
			})
		);
	}

	// 3. Sync active Enphase tokens (respects built-in 45-min throttle)
	try {
		const enphaseRecords = await db.select().from(enphaseTokensTable);
		const seenEmails = new Set<string>();
		for (const record of enphaseRecords) {
			const email = record.user_email ?? '';
			if (!email || seenEmails.has(email)) continue;
			seenEmails.add(email);

			let timeZone = 'America/Detroit';
			if (record.system_id) {
				const siteRows = await db
					.select({ timezone: sitesTable.timezone })
					.from(sitesTable)
					.where(eq(sitesTable.enphase_system_id, record.system_id))
					.limit(1);
				if (siteRows[0]?.timezone) {
					timeZone = siteRows[0].timezone;
				}
			}

			const res = await syncEnphaseHourly(db, email, false, timeZone);
			if (res.synced) {
				summary.enphaseSynced++;
			} else if (res.skippedThrottled) {
				summary.enphaseSkipped++;
			} else {
				summary.enphaseErrors++;
			}
			try {
				const intervalResult = await syncEnphaseIntervals(db, email);
				if (intervalResult.synced) summary.enphaseIntervalsSynced++;
			} catch (err) {
				summary.enphaseIntervalErrors++;
				console.error(
					JSON.stringify({
						event: 'cron_enphase_interval_error',
						error: err instanceof Error ? err.message : String(err)
					})
				);
			}
		}
	} catch (err) {
		summary.enphaseErrors++;
		console.error(
			JSON.stringify({
				event: 'cron_enphase_error',
				error: err instanceof Error ? err.message : String(err)
			})
		);
	}

	// 4. Sync connected UtilityAPI meters incrementally
	try {
		const utilityConnections = await db
			.select()
			.from(providerConnectionsTable)
			.where(eq(providerConnectionsTable.provider, 'utilityapi'));

		const syncedMeters = new Set<string>();
		for (const conn of utilityConnections) {
			const meterUid = conn.external_account_id;
			if (!meterUid || syncedMeters.has(meterUid)) continue;
			const decryptedConnToken = await decryptSecret(conn.access_token);
			const owner =
				decryptedConnToken === UTILITYAPI_ENV_TOKEN_SENTINEL
					? await db
							.select({ email: user.email })
							.from(user)
							.where(eq(user.id, conn.user_id))
							.limit(1)
					: [];
			const token = resolveUtilityApiToken(decryptedConnToken, owner[0]?.email);
			if (!token) {
				summary.utilityapiErrors++;
				console.warn(
					JSON.stringify({
						event: 'cron_utilityapi_token_unavailable',
						connectionId: conn.id
					})
				);
				continue;
			}

			try {
				await syncUtilityApiMeterIncremental(db, {
					meterUid,
					siteId: conn.site_id,
					token
				});
				const nowIso = new Date().toISOString();
				await db
					.update(providerConnectionsTable)
					.set({ last_sync_at: nowIso, updated_at: nowIso })
					.where(eq(providerConnectionsTable.id, conn.id));
				syncedMeters.add(meterUid);
				summary.utilityapiSynced++;
			} catch (err) {
				summary.utilityapiErrors++;
				console.error(
					JSON.stringify({
						event: 'cron_utilityapi_connection_error',
						meterUid,
						error: err instanceof Error ? err.message : String(err)
					})
				);
			}
		}
	} catch (err) {
		summary.utilityapiErrors++;
		console.error(
			JSON.stringify({
				event: 'cron_utilityapi_query_error',
				error: err instanceof Error ? err.message : String(err)
			})
		);
	}

	// 5. Sync connected Ecobee thermostats incrementally (yesterday..today in site timezone)
	try {
		const ecobeeConnections = await db
			.select()
			.from(providerConnectionsTable)
			.where(eq(providerConnectionsTable.provider, 'ecobee'));

		const seenThermostats = new Set<string>();
		for (const conn of ecobeeConnections) {
			const thermostatId = conn.external_account_id;
			if (!thermostatId || seenThermostats.has(thermostatId)) continue;

			try {
				let timeZone = 'America/Detroit';
				if (conn.site_id) {
					const siteRows = await db
						.select({ timezone: sitesTable.timezone })
						.from(sitesTable)
						.where(and(eq(sitesTable.id, conn.site_id), eq(sitesTable.user_id, conn.user_id)))
						.limit(1);
					if (siteRows[0]?.timezone) {
						timeZone = siteRows[0].timezone;
					}
				}

				const now = new Date();
				const yesterday = new Date(now);
				yesterday.setUTCDate(yesterday.getUTCDate() - 1);

				await fetchEcobeeRuntimeRange(db, {
					userId: conn.user_id,
					thermostatId,
					siteId: conn.site_id,
					startDate: formatDateInTimeZone(yesterday, timeZone),
					endDate: formatDateInTimeZone(now, timeZone)
				});

				const nowIso = new Date().toISOString();
				await db
					.update(providerConnectionsTable)
					.set({ last_sync_at: nowIso, updated_at: nowIso })
					.where(eq(providerConnectionsTable.id, conn.id));
				seenThermostats.add(thermostatId);
				summary.ecobeeSynced++;
			} catch (err) {
				summary.ecobeeErrors++;
				console.error(
					JSON.stringify({
						event: 'cron_ecobee_connection_error',
						thermostatId,
						error: err instanceof Error ? err.message : String(err)
					})
				);
			}
		}
	} catch (err) {
		summary.ecobeeErrors++;
		console.error(
			JSON.stringify({
				event: 'cron_ecobee_query_error',
				error: err instanceof Error ? err.message : String(err)
			})
		);
	}

	console.log(JSON.stringify({ event: 'cron_sync_complete', ...summary }));
	return json({ ok: true, summary });
};
