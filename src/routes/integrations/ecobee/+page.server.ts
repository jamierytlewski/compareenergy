import { env } from 'cloudflare:workers';
import { fail } from '@sveltejs/kit';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import {
	ecobeeRuntimeIntervalsTable,
	hvacEquipmentProfilesTable,
	providerConnectionsTable,
	sitesTable
} from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import {
	DEFAULT_HVAC_PROFILE,
	exchangeEcobeePin,
	fetchEcobeeRuntimeRange,
	fetchEcobeeThermostats,
	getHvacEquipmentProfile,
	getValidEcobeeAccessToken,
	parseEcobeeCsv,
	recalculateEcobeeEstimatedKwh,
	requestEcobeePin,
	resolveEcobeeApiKey,
	upsertEcobeeIntervals,
	type EcobeeThermostat
} from '#lib/server/ecobee.ts';
import { calibrateHvacWattageFromTesla } from '#lib/server/hvacCalibration.ts';
import {
	getOrCreateDefaultSite,
	getUserProviderConnection,
	upsertProviderConnection
} from '#lib/server/sites.ts';
import { formatDateInTimeZone, toSiteLocalDate } from '#lib/server/timezone.ts';
import type { Actions, PageServerLoad } from './$types';

export interface EcobeeDailySummary {
	date: string;
	estimatedKwh: number;
	coolMinutes: number;
	heatMinutes: number;
	fanMinutes: number;
	avgOutdoorTempF: number | null;
}

const MAX_CSV_BYTES = 10 * 1024 * 1024;
const MAX_CSV_ROWS = 50_000;
const MAX_SYNC_BACKFILL_DAYS = 31;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseValidIsoDateMs(value: string): number | null {
	if (!ISO_DATE_RE.test(value)) return null;
	const d = new Date(`${value}T00:00:00.000Z`);
	if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
		return null;
	}
	return d.getTime();
}

function parseThermostatsMetadata(raw?: string | null): EcobeeThermostat[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as { thermostats?: EcobeeThermostat[] };
		return Array.isArray(parsed.thermostats) ? parsed.thermostats : [];
	} catch {
		return [];
	}
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		return {
			authenticated: false as const,
			site: null,
			connected: false,
			thermostatId: '',
			thermostats: [] as EcobeeThermostat[],
			hasEnvApiKey: Boolean(env.ECOBEE_API_KEY),
			lastSyncAt: null as string | null,
			profile: DEFAULT_HVAC_PROFILE,
			stats: {
				intervalCount: 0,
				earliestTimestamp: null as string | null,
				latestTimestamp: null as string | null,
				totalEstimatedKwh: 0
			},
			dailySummary: [] as EcobeeDailySummary[]
		};
	}

	const db = getDb();
	const site = await getOrCreateDefaultSite(db, locals.user);
	const [connection, profile] = await Promise.all([
		getUserProviderConnection(db, locals.user.id, 'ecobee'),
		getHvacEquipmentProfile(db, site.id)
	]);

	let thermostats = parseThermostatsMetadata(connection?.metadata_json);
	let thermostatId = connection?.external_account_id || site.ecobee_thermostat_id || '';

	// If connected and no thermostats cached yet, try discovering them
	if (connection?.access_token && thermostats.length === 0) {
		try {
			const { accessToken } = await getValidEcobeeAccessToken(db, locals.user.id);
			thermostats = await fetchEcobeeThermostats(accessToken);
			if (!thermostatId && thermostats[0]?.identifier) {
				thermostatId = thermostats[0].identifier;
			}
			let existingMeta: Record<string, unknown> = {};
			if (connection.metadata_json) {
				try {
					const parsed = JSON.parse(connection.metadata_json) as unknown;
					if (parsed && typeof parsed === 'object') {
						existingMeta = parsed as Record<string, unknown>;
					}
				} catch {
					/* ignore malformed metadata_json */
				}
			}

			await upsertProviderConnection(db, {
				userId: locals.user.id,
				siteId: site.id,
				provider: 'ecobee',
				externalAccountId: thermostatId || null,
				accessToken,
				metadataJson: JSON.stringify({ ...existingMeta, thermostats })
			});
		} catch (err) {
			logWarn('ecobee_thermostats_autofetch_failed', { siteId: site.id }, err);
		}
	}

	let intervalCount = 0;
	let earliestTimestamp: string | null = null;
	let latestTimestamp: string | null = null;
	let totalEstimatedKwh = 0;
	let dailySummary: EcobeeDailySummary[] = [];

	const whereClause = thermostatId
		? and(
				eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId),
				eq(ecobeeRuntimeIntervalsTable.site_id, site.id)
			)
		: eq(ecobeeRuntimeIntervalsTable.site_id, site.id);

	const statsRows = await db
		.select({
			count: sql<number>`COUNT(*)`,
			earliest: sql<string | null>`MIN(${ecobeeRuntimeIntervalsTable.timestamp})`,
			latest: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})`,
			totalKwh: sql<number | null>`SUM(${ecobeeRuntimeIntervalsTable.estimated_kwh})`
		})
		.from(ecobeeRuntimeIntervalsTable)
		.where(whereClause);

	intervalCount = Number(statsRows[0]?.count ?? 0);
	earliestTimestamp = statsRows[0]?.earliest ?? null;
	latestTimestamp = statsRows[0]?.latest ?? null;
	totalEstimatedKwh = Number((statsRows[0]?.totalKwh ?? 0).toFixed(1));

	if (intervalCount > 0) {
		const cutoff = new Date();
		cutoff.setUTCDate(cutoff.getUTCDate() - 16);
		const cutoffStr = formatDateInTimeZone(cutoff, site.timezone);

		const recentRows = await db
			.select({
				timestamp: ecobeeRuntimeIntervalsTable.timestamp,
				comp_cool_1_sec: ecobeeRuntimeIntervalsTable.comp_cool_1_sec,
				comp_cool_2_sec: ecobeeRuntimeIntervalsTable.comp_cool_2_sec,
				comp_heat_1_sec: ecobeeRuntimeIntervalsTable.comp_heat_1_sec,
				comp_heat_2_sec: ecobeeRuntimeIntervalsTable.comp_heat_2_sec,
				aux_heat_1_sec: ecobeeRuntimeIntervalsTable.aux_heat_1_sec,
				fan_sec: ecobeeRuntimeIntervalsTable.fan_sec,
				outdoor_temp_f: ecobeeRuntimeIntervalsTable.outdoor_temp_f,
				estimated_kwh: ecobeeRuntimeIntervalsTable.estimated_kwh
			})
			.from(ecobeeRuntimeIntervalsTable)
			.where(and(whereClause, gte(ecobeeRuntimeIntervalsTable.timestamp, `${cutoffStr}T00:00:00`)))
			.orderBy(desc(ecobeeRuntimeIntervalsTable.timestamp));

		const byDay = new Map<
			string,
			{
				estimatedKwh: number;
				coolSec: number;
				heatSec: number;
				fanSec: number;
				tempSum: number;
				tempCount: number;
			}
		>();

		for (const row of recentRows) {
			const date = toSiteLocalDate(row.timestamp, site.timezone);
			if (!date) continue;
			const agg = byDay.get(date) ?? {
				estimatedKwh: 0,
				coolSec: 0,
				heatSec: 0,
				fanSec: 0,
				tempSum: 0,
				tempCount: 0
			};
			agg.estimatedKwh += row.estimated_kwh ?? 0;
			agg.coolSec += row.comp_cool_1_sec + row.comp_cool_2_sec;
			agg.heatSec += row.comp_heat_1_sec + row.comp_heat_2_sec + row.aux_heat_1_sec;
			agg.fanSec += row.fan_sec;
			if (row.outdoor_temp_f !== null && row.outdoor_temp_f !== undefined) {
				agg.tempSum += row.outdoor_temp_f;
				agg.tempCount += 1;
			}
			byDay.set(date, agg);
		}

		dailySummary = Array.from(byDay.entries())
			.sort((a, b) => b[0].localeCompare(a[0]))
			.slice(0, 14)
			.map(([date, agg]) => ({
				date,
				estimatedKwh: Number(agg.estimatedKwh.toFixed(2)),
				coolMinutes: Math.round(agg.coolSec / 60),
				heatMinutes: Math.round(agg.heatSec / 60),
				fanMinutes: Math.round(agg.fanSec / 60),
				avgOutdoorTempF: agg.tempCount > 0 ? Number((agg.tempSum / agg.tempCount).toFixed(1)) : null
			}));
	}

	return {
		authenticated: true as const,
		site,
		connected: Boolean(connection?.access_token),
		thermostatId,
		thermostats,
		hasEnvApiKey: Boolean(env.ECOBEE_API_KEY),
		lastSyncAt: connection?.last_sync_at ?? null,
		profile: {
			cool_stage1_kw: profile.cool_stage1_kw,
			cool_stage2_kw: profile.cool_stage2_kw,
			heat_stage1_kw: profile.heat_stage1_kw,
			heat_stage2_kw: profile.heat_stage2_kw,
			aux_is_gas: profile.aux_is_gas,
			aux_electric_kw: profile.aux_electric_kw,
			fan_kw: profile.fan_kw
		},
		stats: {
			intervalCount,
			earliestTimestamp,
			latestTimestamp,
			totalEstimatedKwh
		},
		dailySummary
	};
};

function getFormText(formData: FormData, key: string, fallback = ''): string {
	const value = formData.get(key);
	return typeof value === 'string' ? value : fallback;
}

export const actions: Actions = {
	request_pin: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const userApiKey = getFormText(formData, 'api_key').trim();
		const apiKey = resolveEcobeeApiKey(userApiKey);

		if (!apiKey) {
			return fail(400, {
				error: 'Enter your Ecobee Developer API Key or configure ECOBEE_API_KEY on the server.'
			});
		}

		try {
			const pin = await requestEcobeePin(apiKey);
			return {
				success: true,
				pinData: {
					ecobeePin: pin.ecobeePin,
					code: pin.code,
					expiresIn: pin.expires_in
				},
				message: `Enter PIN ${pin.ecobeePin} in the Ecobee portal (My Apps -> Add Application), then click Complete Authorization.`
			};
		} catch (err) {
			logError('ecobee_request_pin_failed', { userId: locals.user.id }, err);
			return fail(400, {
				error: 'Failed to request Ecobee PIN. Verify your Ecobee API key and try again.'
			});
		}
	},

	verify_pin: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const authCode = getFormText(formData, 'auth_code').trim();
		const userApiKey = getFormText(formData, 'api_key').trim();
		const apiKey = resolveEcobeeApiKey(userApiKey);

		if (!authCode || !apiKey) {
			return fail(400, { error: 'Missing Ecobee authorization code or API key.' });
		}

		try {
			const tokenData = await exchangeEcobeePin(apiKey, authCode);
			const thermostats = await fetchEcobeeThermostats(tokenData.access_token);
			const primaryId = thermostats[0]?.identifier ?? null;

			const db = getDb();
			const site = await getOrCreateDefaultSite(db, locals.user);
			const expiresAt = Math.floor(Date.now() / 1000) + (tokenData.expires_in || 3600);

			await upsertProviderConnection(db, {
				userId: locals.user.id,
				siteId: site.id,
				provider: 'ecobee',
				externalAccountId: primaryId,
				accessToken: tokenData.access_token,
				refreshToken: tokenData.refresh_token,
				expiresAt,
				metadataJson: JSON.stringify({
					thermostats,
					...(userApiKey ? { apiKey: userApiKey } : {})
				})
			});

			if (primaryId) {
				await db
					.update(sitesTable)
					.set({ ecobee_thermostat_id: primaryId, updated_at: new Date().toISOString() })
					.where(eq(sitesTable.id, site.id));
			}

			return {
				success: true,
				message: primaryId
					? `Ecobee connected! Selected thermostat ${thermostats[0]?.name || primaryId}.`
					: 'Ecobee connected!'
			};
		} catch (err) {
			logError('ecobee_verify_pin_failed', { userId: locals.user.id }, err);
			return fail(400, {
				error:
					'Failed to exchange Ecobee PIN. Make sure you authorized the PIN in the Ecobee portal first.'
			});
		}
	},

	select_thermostat: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const thermostatId = getFormText(formData, 'thermostat_id').trim();
		if (!thermostatId) {
			return fail(400, { error: 'Thermostat ID is required.' });
		}

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const existing = await getUserProviderConnection(db, locals.user.id, 'ecobee');
		const thermostats = parseThermostatsMetadata(existing?.metadata_json);
		if (!existing || !thermostats.some((thermostat) => thermostat.identifier === thermostatId)) {
			return fail(403, {
				error: 'The selected Ecobee thermostat is not authorized for this connection.'
			});
		}

		await db
			.update(providerConnectionsTable)
			.set({ external_account_id: thermostatId, updated_at: new Date().toISOString() })
			.where(
				and(
					eq(providerConnectionsTable.id, existing.id),
					eq(providerConnectionsTable.user_id, locals.user.id)
				)
			);

		await db
			.update(sitesTable)
			.set({ ecobee_thermostat_id: thermostatId, updated_at: new Date().toISOString() })
			.where(and(eq(sitesTable.id, site.id), eq(sitesTable.user_id, locals.user.id)));

		return {
			success: true,
			message: `Active Ecobee thermostat set to ${thermostatId}.`
		};
	},

	backfill: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const daysParam = getFormText(formData, 'days', '30');
		const customStart = getFormText(formData, 'start_date').trim();
		const customEnd = getFormText(formData, 'end_date').trim();

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const connection = await getUserProviderConnection(db, locals.user.id, 'ecobee');
		const thermostatId = connection?.external_account_id || site.ecobee_thermostat_id;

		if (!connection || !thermostatId) {
			return fail(400, { error: 'Connect Ecobee and select a thermostat before backfilling.' });
		}

		const endDate =
			daysParam === 'custom' && customEnd
				? customEnd
				: formatDateInTimeZone(new Date(), site.timezone);

		let startDate = customStart;
		if (daysParam !== 'custom') {
			const days = Math.min(MAX_SYNC_BACKFILL_DAYS, Math.max(1, Number(daysParam) || 30));
			const d = new Date();
			d.setUTCDate(d.getUTCDate() - days);
			startDate = formatDateInTimeZone(d, site.timezone);
		}

		if (!startDate) {
			return fail(400, { error: 'Provide a valid start date for custom backfill.' });
		}

		const startMs = parseValidIsoDateMs(startDate);
		const endMs = parseValidIsoDateMs(endDate);
		if (startMs === null || endMs === null || startDate > endDate) {
			return fail(400, {
				error: 'Provide valid YYYY-MM-DD start and end dates with start date on or before end date.'
			});
		}

		const spanDays = Math.floor((endMs - startMs) / 86_400_000) + 1;
		if (!Number.isFinite(spanDays) || spanDays < 1 || spanDays > MAX_SYNC_BACKFILL_DAYS) {
			return fail(400, {
				error: `Synchronous backfill range cannot exceed ${MAX_SYNC_BACKFILL_DAYS} days. Use chunked backfill for multi-month ranges.`
			});
		}

		try {
			const result = await fetchEcobeeRuntimeRange(db, {
				userId: locals.user.id,
				thermostatId,
				siteId: site.id,
				startDate,
				endDate
			});

			const nowIso = new Date().toISOString();
			await db
				.update(providerConnectionsTable)
				.set({ last_sync_at: nowIso, updated_at: nowIso })
				.where(eq(providerConnectionsTable.id, connection.id));

			return {
				success: true,
				message: `Backfilled ${result.syncedCount} 5-min Ecobee interval(s) across ${result.chunksProcessed} <=31-day chunk(s) (${startDate} to ${endDate}).`
			};
		} catch (err) {
			logError('ecobee_backfill_action_failed', { userId: locals.user.id }, err);
			return fail(500, {
				error: 'Ecobee historical backfill failed.'
			});
		}
	},

	upload_csv: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const csvFile = formData.get('csv_file');
		const customThermostatId = getFormText(formData, 'thermostat_id').trim();

		if (!(csvFile instanceof File) || csvFile.size === 0) {
			return fail(400, { error: 'Please select a non-empty Ecobee portal CSV file.' });
		}
		if (csvFile.size > MAX_CSV_BYTES) {
			return fail(400, { error: 'Ecobee CSV file exceeds 10 MB limit.' });
		}

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const connection = await getUserProviderConnection(db, locals.user.id, 'ecobee');
		const selectedId = customThermostatId || site.ecobee_thermostat_id || '';
		const verifiedThermostats = parseThermostatsMetadata(connection?.metadata_json);
		const csvPrefix = `csv:${site.id}:`;
		const thermostatId =
			connection?.access_token &&
			verifiedThermostats.some((thermostat) => thermostat.identifier === selectedId)
				? selectedId
				: !customThermostatId && selectedId.startsWith(csvPrefix)
					? selectedId
					: `${csvPrefix}${encodeURIComponent(customThermostatId || 'default')}`;
		const profile = await getHvacEquipmentProfile(db, site.id);

		try {
			const csvText = await csvFile.text();
			const rows = parseEcobeeCsv(csvText, thermostatId, profile, site.id);
			if (rows.length === 0) {
				return fail(400, { error: 'No valid runtime rows found in uploaded CSV.' });
			}
			if (rows.length > MAX_CSV_ROWS) {
				return fail(400, {
					error: `Ecobee CSV exceeds maximum of ${MAX_CSV_ROWS.toLocaleString('en-US')} runtime rows.`
				});
			}

			await upsertEcobeeIntervals(db, rows);

			if (!connection?.access_token || !site.ecobee_thermostat_id) {
				await db
					.update(sitesTable)
					.set({ ecobee_thermostat_id: thermostatId, updated_at: new Date().toISOString() })
					.where(eq(sitesTable.id, site.id));
			}

			return {
				success: true,
				message: `Imported ${rows.length} 5-min interval(s) from ${csvFile.name} into thermostat ${thermostatId}.`
			};
		} catch (err) {
			return fail(400, {
				error: err instanceof Error ? err.message : 'Failed to parse Ecobee CSV.'
			});
		}
	},

	save_profile: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const parseKwField = (
			field: string,
			label: string
		): { ok: true; value: number } | { ok: false; error: string } => {
			const raw = formData.get(field);
			const str = typeof raw === 'string' ? raw.trim() : '';
			if (!str) {
				return { ok: false, error: `${label} is required.` };
			}
			const val = Number(str);
			if (!Number.isFinite(val) || val < 0 || val > 50) {
				return { ok: false, error: `${label} must be a valid number between 0 and 50 kW.` };
			}
			return { ok: true, value: Number(val.toFixed(2)) };
		};

		const auxIsGas =
			formData.get('aux_is_gas') === '1' || formData.get('aux_is_gas') === 'on' ? 1 : 0;

		const cool1 = parseKwField('cool_stage1_kw', 'Cool stage 1 kW');
		if (!cool1.ok) return fail(400, { error: cool1.error });
		const cool2 = parseKwField('cool_stage2_kw', 'Cool stage 2 kW');
		if (!cool2.ok) return fail(400, { error: cool2.error });
		const heat1 = parseKwField('heat_stage1_kw', 'Heat stage 1 kW');
		if (!heat1.ok) return fail(400, { error: heat1.error });
		const heat2 = parseKwField('heat_stage2_kw', 'Heat stage 2 kW');
		if (!heat2.ok) return fail(400, { error: heat2.error });
		const fan = parseKwField('fan_kw', 'Fan kW');
		if (!fan.ok) return fail(400, { error: fan.error });

		let auxElectricKw = 0;
		if (auxIsGas !== 1) {
			const aux = parseKwField('aux_electric_kw', 'Aux electric kW');
			if (!aux.ok) return fail(400, { error: aux.error });
			auxElectricKw = aux.value;
		}

		const profile = {
			cool_stage1_kw: cool1.value,
			cool_stage2_kw: cool2.value,
			heat_stage1_kw: heat1.value,
			heat_stage2_kw: heat2.value,
			aux_is_gas: auxIsGas,
			aux_electric_kw: auxElectricKw,
			fan_kw: fan.value
		};

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const nowIso = new Date().toISOString();

		await db
			.insert(hvacEquipmentProfilesTable)
			.values({
				site_id: site.id,
				...profile,
				updated_at: nowIso
			})
			.onConflictDoUpdate({
				target: hvacEquipmentProfilesTable.site_id,
				set: {
					...profile,
					updated_at: nowIso
				}
			});

		await recalculateEcobeeEstimatedKwh(db, site.id, profile, site.ecobee_thermostat_id);

		return {
			success: true,
			message: 'HVAC equipment kW profile saved and historical Ecobee estimated_kwh recalculated.'
		};
	},

	auto_calibrate: async ({ locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });

		const db = getDb();
		const site = await getOrCreateDefaultSite(db, locals.user);
		const teslaSiteId = site.tesla_site_id;
		const thermostatId = site.ecobee_thermostat_id;

		if (!teslaSiteId || !thermostatId) {
			return fail(400, {
				error:
					'Both a Tesla Powerwall site and Ecobee runtime data are required to auto-calibrate kW from 5-min home load.'
			});
		}

		const current = await getHvacEquipmentProfile(db, site.id);
		const calibration = await calibrateHvacWattageFromTesla(
			db,
			site.id,
			teslaSiteId,
			thermostatId,
			site.timezone,
			{ auxIsGas: current.aux_is_gas === 1 }
		);

		if (calibration.matchedIntervals === 0) {
			return fail(400, {
				error:
					'No overlapping 5-minute intervals found between Tesla Powerwall and Ecobee. Sync/backfill both sources first.'
			});
		}

		const updatedProfile = {
			cool_stage1_kw: calibration.cool_stage1_kw ?? current.cool_stage1_kw,
			cool_stage2_kw: calibration.cool_stage2_kw ?? current.cool_stage2_kw,
			heat_stage1_kw: calibration.heat_stage1_kw ?? current.heat_stage1_kw,
			heat_stage2_kw: current.heat_stage2_kw,
			aux_is_gas: current.aux_is_gas,
			aux_electric_kw: current.aux_electric_kw,
			fan_kw: calibration.fan_kw ?? current.fan_kw
		};

		const nowIso = new Date().toISOString();
		await db
			.insert(hvacEquipmentProfilesTable)
			.values({
				site_id: site.id,
				...updatedProfile,
				updated_at: nowIso
			})
			.onConflictDoUpdate({
				target: hvacEquipmentProfilesTable.site_id,
				set: {
					...updatedProfile,
					updated_at: nowIso
				}
			});

		await recalculateEcobeeEstimatedKwh(db, site.id, updatedProfile, thermostatId);

		const lagSuffix =
			calibration.detectedLagMinutes && calibration.detectedLagMinutes !== 0
				? `, detected lag: ${calibration.detectedLagMinutes > 0 ? '+' : ''}${calibration.detectedLagMinutes} min`
				: '';

		return {
			success: true,
			calibration,
			message: `Auto-calibrated HVAC profile across ${calibration.matchedIntervals} matched 5-min intervals (overall confidence: ${calibration.overallConfidence}${lagSuffix}).`
		};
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
					eq(providerConnectionsTable.provider, 'ecobee')
				)
			);

		await db
			.update(sitesTable)
			.set({ ecobee_thermostat_id: null, updated_at: new Date().toISOString() })
			.where(eq(sitesTable.id, site.id));

		return {
			success: true,
			message: 'Ecobee cloud connection disconnected (stored runtime intervals preserved).'
		};
	}
};
