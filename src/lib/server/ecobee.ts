import { env } from 'cloudflare:workers';
import { and, eq, sql } from 'drizzle-orm';
import {
	ecobeeRuntimeIntervalsTable,
	hvacEquipmentProfilesTable,
	type HvacEquipmentProfile
} from '../../db/schema';
import type { AppDb } from './db';
import { logError } from './log';
import { getUserProviderConnection, upsertProviderConnection } from './sites';

export const ECOBEE_API_BASE_URL = 'https://api.ecobee.com';
export const ECOBEE_MAX_DAYS_PER_REPORT = 31;

export interface HvacEquipmentProfileValues {
	cool_stage1_kw: number;
	cool_stage2_kw: number;
	heat_stage1_kw: number;
	heat_stage2_kw: number;
	aux_is_gas: number;
	aux_electric_kw: number;
	fan_kw: number;
}

export const DEFAULT_HVAC_PROFILE: HvacEquipmentProfileValues = {
	cool_stage1_kw: 3.5,
	cool_stage2_kw: 4.5,
	heat_stage1_kw: 3.0,
	heat_stage2_kw: 4.0,
	aux_is_gas: 1,
	aux_electric_kw: 0,
	fan_kw: 0.4
};

export interface EcobeePinResponse {
	ecobeePin: string;
	code: string;
	scope: string;
	expires_in: number;
	interval: number;
}

export interface EcobeeTokenResponse {
	access_token: string;
	token_type: string;
	expires_in: number;
	refresh_token: string;
	scope?: string;
}

export interface EcobeeThermostat {
	identifier: string;
	name: string;
	thermostatRev?: string;
	utcTime?: string;
}

export interface EcobeeRuntimeReport {
	thermostatIdentifier?: string;
	rowCount?: number;
	columns?: string;
	rowList?: string[];
}

export interface EcobeeRuntimeIntervalInput {
	thermostat_id: string;
	site_id: string | null;
	timestamp: string;
	comp_cool_1_sec: number;
	comp_cool_2_sec: number;
	comp_heat_1_sec: number;
	comp_heat_2_sec: number;
	aux_heat_1_sec: number;
	fan_sec: number;
	outdoor_temp_f: number | null;
	indoor_temp_f: number | null;
	estimated_kwh: number;
}

/**
 * Resolves the Ecobee developer API key from explicit override or `env.ECOBEE_API_KEY`.
 */
export function resolveEcobeeApiKey(explicitApiKey?: string | null): string {
	return explicitApiKey?.trim() || env.ECOBEE_API_KEY?.trim() || '';
}

/**
 * Initiates Ecobee PIN authorization (`response_type=ecobeePin`).
 */
export async function requestEcobeePin(apiKey?: string | null): Promise<EcobeePinResponse> {
	const key = resolveEcobeeApiKey(apiKey);
	if (!key) {
		throw new Error('Ecobee API key is required to request an authorization PIN.');
	}

	const params = new URLSearchParams({
		response_type: 'ecobeePin',
		client_id: key,
		scope: 'smartRead'
	});

	const res = await fetch(`${ECOBEE_API_BASE_URL}/authorize?${params.toString()}`, {
		method: 'GET'
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('ecobee_pin_request_failed', { status: res.status, body: errText.slice(0, 500) });
		throw new Error(`Ecobee PIN request failed (${res.status})`);
	}

	return (await res.json()) as EcobeePinResponse;
}

/**
 * Exchanges an authorized Ecobee PIN code for access and refresh tokens.
 */
export async function exchangeEcobeePin(
	apiKey: string | null | undefined,
	authCode: string
): Promise<EcobeeTokenResponse> {
	const key = resolveEcobeeApiKey(apiKey);
	if (!key) {
		throw new Error('Ecobee API key is required.');
	}

	const res = await fetch(`${ECOBEE_API_BASE_URL}/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'ecobeePin',
			code: authCode.trim(),
			client_id: key
		})
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('ecobee_token_exchange_failed', { status: res.status, body: errText.slice(0, 500) });
		throw new Error(`Ecobee token exchange failed (${res.status})`);
	}

	return (await res.json()) as EcobeeTokenResponse;
}

/**
 * Refreshes an Ecobee OAuth access token using its refresh token.
 */
export async function refreshEcobeeToken(
	apiKey: string | null | undefined,
	refreshToken: string
): Promise<EcobeeTokenResponse> {
	const key = resolveEcobeeApiKey(apiKey);
	if (!key) {
		throw new Error('Ecobee API key is required to refresh token.');
	}

	const res = await fetch(`${ECOBEE_API_BASE_URL}/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: refreshToken.trim(),
			client_id: key
		})
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('ecobee_token_refresh_failed', { status: res.status, body: errText.slice(0, 500) });
		throw new Error(`Ecobee token refresh failed (${res.status})`);
	}

	return (await res.json()) as EcobeeTokenResponse;
}

/**
 * Lists thermostats registered to the authenticated Ecobee account.
 */
export async function fetchEcobeeThermostats(accessToken: string): Promise<EcobeeThermostat[]> {
	const selection = JSON.stringify({
		selection: {
			selectionType: 'registered',
			selectionMatch: ''
		}
	});

	const res = await fetch(
		`${ECOBEE_API_BASE_URL}/1/thermostat?json=${encodeURIComponent(selection)}`,
		{
			method: 'GET',
			headers: {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json;charset=UTF-8'
			}
		}
	);

	if (!res.ok) {
		const errText = await res.text();
		logError('ecobee_thermostat_discovery_failed', {
			status: res.status,
			body: errText.slice(0, 500)
		});
		throw new Error(`Ecobee thermostat discovery failed (${res.status})`);
	}

	const payload = (await res.json()) as { thermostatList?: EcobeeThermostat[] };
	return payload.thermostatList ?? [];
}

/**
 * Normalizes Ecobee temperature readings to °F.
 *
 * Ecobee's thermostat/runtime API often returns integer tenths of °F (e.g. `725` -> `72.5`,
 * `-50` -> `-5.0`), whereas formatted `runtimeReport` responses and Web Portal CSV exports
 * return decimal °F strings (`"72.5"`).
 * - In `'csv'` mode, values are always treated as already formatted °F.
 * - In `'api'` mode, values containing a decimal point are treated as °F; integer values with
 *   `Math.abs(val) > 140` or `forceTenths = true` are divided by 10.
 */
export function normalizeEcobeeTempF(
	raw: string | number | null | undefined,
	options?: { source?: 'api' | 'csv'; forceTenths?: boolean }
): number | null {
	if (raw === null || raw === undefined) return null;
	const str = String(raw).trim();
	if (!str || str.toLowerCase() === 'null' || str.toLowerCase() === 'na') return null;

	const num = Number(str);
	if (!Number.isFinite(num)) return null;

	if (options?.source === 'csv') {
		return Number(num.toFixed(1));
	}

	if (str.includes('.')) {
		return Number(num.toFixed(1));
	}

	if (options?.forceTenths || Math.abs(num) > 140) {
		return Number((num / 10).toFixed(1));
	}

	return Number(num.toFixed(1));
}

/**
 * Estimates kWh consumed by HVAC equipment for one 5-minute runtime interval.
 */
export function computeEstimatedHvacKwh(
	interval: {
		comp_cool_1_sec: number;
		comp_cool_2_sec: number;
		comp_heat_1_sec: number;
		comp_heat_2_sec: number;
		aux_heat_1_sec: number;
		fan_sec: number;
	},
	profile: HvacEquipmentProfileValues
): number {
	const effectiveCool1Sec = Math.min(
		interval.comp_cool_1_sec,
		Math.max(0, 300 - interval.comp_cool_2_sec)
	);
	const effectiveHeat1Sec = Math.min(
		interval.comp_heat_1_sec,
		Math.max(0, 300 - interval.comp_heat_2_sec)
	);
	const cool1Kwh = (effectiveCool1Sec / 3600) * profile.cool_stage1_kw;
	const cool2Kwh = (interval.comp_cool_2_sec / 3600) * profile.cool_stage2_kw;
	const heat1Kwh = (effectiveHeat1Sec / 3600) * profile.heat_stage1_kw;
	const heat2Kwh = (interval.comp_heat_2_sec / 3600) * profile.heat_stage2_kw;
	const auxKwh =
		profile.aux_is_gas === 1 ? 0 : (interval.aux_heat_1_sec / 3600) * profile.aux_electric_kw;
	const fanKwh = (interval.fan_sec / 3600) * profile.fan_kw;

	return Number((cool1Kwh + cool2Kwh + heat1Kwh + heat2Kwh + auxKwh + fanKwh).toFixed(5));
}

/**
 * Splits an inclusive `YYYY-MM-DD` date range into contiguous chunks of at most `maxDays` days (Ecobee max 31).
 */
export function buildEcobeeDateChunks(
	startDate: string,
	endDate: string,
	maxDays = ECOBEE_MAX_DAYS_PER_REPORT
): Array<{ startDate: string; endDate: string }> {
	const start = new Date(`${startDate.slice(0, 10)}T00:00:00Z`);
	const end = new Date(`${endDate.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
		return [];
	}

	const spanDays = Math.max(1, Math.min(maxDays, ECOBEE_MAX_DAYS_PER_REPORT));
	const chunks: Array<{ startDate: string; endDate: string }> = [];
	const cursor = new Date(start);

	while (cursor <= end) {
		const chunkStart = cursor.toISOString().slice(0, 10);
		const chunkEndDate = new Date(cursor);
		chunkEndDate.setUTCDate(chunkEndDate.getUTCDate() + spanDays - 1);
		if (chunkEndDate > end) {
			chunkEndDate.setTime(end.getTime());
		}
		const chunkEnd = chunkEndDate.toISOString().slice(0, 10);
		chunks.push({ startDate: chunkStart, endDate: chunkEnd });

		cursor.setTime(chunkEndDate.getTime());
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}

	return chunks;
}

function parseSeconds(raw: string | undefined): number {
	if (!raw) return 0;
	const num = Number(raw.trim());
	if (!Number.isFinite(num) || num < 0) return 0;
	return Math.round(num);
}

function normalizeEcobeeTimestamp(dateStr: string, timeStr: string): string | null {
	const dateTrim = dateStr.trim();
	const timeTrim = timeStr.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dateTrim)) return null;

	const timeMatch = timeTrim.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
	if (!timeMatch) return null;

	const hh = timeMatch[1].padStart(2, '0');
	const mm = timeMatch[2].padStart(2, '0');
	const ss = (timeMatch[3] ?? '00').padStart(2, '0');
	return `${dateTrim}T${hh}:${mm}:${ss}`;
}

/**
 * Parses Ecobee `runtimeReport` API response rows into normalized D1 interval records.
 */
export function parseEcobeeRuntimeReportRows(
	report: EcobeeRuntimeReport,
	thermostatId: string,
	profile: HvacEquipmentProfileValues,
	siteId?: string | null
): EcobeeRuntimeIntervalInput[] {
	const rowList = report.rowList ?? [];
	if (rowList.length === 0) return [];

	const hasExplicitColumns = Boolean(report.columns && report.columns.trim().length > 0);
	const rawColumns = (
		hasExplicitColumns
			? report.columns!
			: 'date,time,compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp'
	)
		.split(',')
		.map((c) => c.trim())
		.filter(Boolean);

	const columns =
		rawColumns[0] === 'date' && rawColumns[1] === 'time'
			? rawColumns
			: ['date', 'time', ...rawColumns.filter((c) => c !== 'date' && c !== 'time')];

	const idx = (name: string, fallback: number) => {
		const found = columns.indexOf(name);
		if (found >= 0) return found;
		return hasExplicitColumns ? -1 : fallback;
	};

	const dateIdx = idx('date', 0);
	const timeIdx = idx('time', 1);
	const cool1Idx = idx('compCool1', 2);
	const cool2Idx = idx('compCool2', 3);
	const heat1Idx = idx('compHeat1', 4);
	const heat2Idx = idx('compHeat2', 5);
	const aux1Idx = idx('auxHeat1', 6);
	const fanIdx = idx('fan', 7);
	const outTempIdx = idx('outdoorTemp', 8);
	const inTempIdx = idx('zoneAveTemp', 9);

	const splitRows = rowList.map((line) => line.split(','));
	// Detect if any integer temperature in the batch exceeds 140 (indicating tenths of °F across the report).
	const reportUsesTenths = splitRows.some((cols) => {
		for (const ti of [outTempIdx, inTempIdx]) {
			if (ti < 0) continue;
			const val = cols[ti]?.trim();
			if (!val || val.includes('.')) continue;
			const num = Number(val);
			if (Number.isFinite(num) && Math.abs(num) > 140) {
				return true;
			}
		}
		return false;
	});

	const parsed: EcobeeRuntimeIntervalInput[] = [];
	for (const cols of splitRows) {
		const timestamp = normalizeEcobeeTimestamp(
			dateIdx >= 0 ? (cols[dateIdx] ?? '') : '',
			timeIdx >= 0 ? (cols[timeIdx] ?? '') : ''
		);
		if (!timestamp) continue;

		const comp_cool_1_sec = parseSeconds(cool1Idx >= 0 ? cols[cool1Idx] : '');
		const comp_cool_2_sec = parseSeconds(cool2Idx >= 0 ? cols[cool2Idx] : '');
		const comp_heat_1_sec = parseSeconds(heat1Idx >= 0 ? cols[heat1Idx] : '');
		const comp_heat_2_sec = parseSeconds(heat2Idx >= 0 ? cols[heat2Idx] : '');
		const aux_heat_1_sec = parseSeconds(aux1Idx >= 0 ? cols[aux1Idx] : '');
		const fan_sec = parseSeconds(fanIdx >= 0 ? cols[fanIdx] : '');

		const outdoor_temp_f = normalizeEcobeeTempF(outTempIdx >= 0 ? cols[outTempIdx] : '', {
			source: 'api',
			forceTenths: reportUsesTenths
		});
		const indoor_temp_f = normalizeEcobeeTempF(inTempIdx >= 0 ? cols[inTempIdx] : '', {
			source: 'api',
			forceTenths: reportUsesTenths
		});

		const estimated_kwh = computeEstimatedHvacKwh(
			{
				comp_cool_1_sec,
				comp_cool_2_sec,
				comp_heat_1_sec,
				comp_heat_2_sec,
				aux_heat_1_sec,
				fan_sec
			},
			profile
		);

		parsed.push({
			thermostat_id: thermostatId,
			site_id: siteId ?? null,
			timestamp,
			comp_cool_1_sec,
			comp_cool_2_sec,
			comp_heat_1_sec,
			comp_heat_2_sec,
			aux_heat_1_sec,
			fan_sec,
			outdoor_temp_f,
			indoor_temp_f,
			estimated_kwh
		});
	}

	return parsed;
}

function splitCsvLine(line: string): string[] {
	const result: string[] = [];
	let current = '';
	let inQuotes = false;

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') {
			if (inQuotes && line[i + 1] === '"') {
				current += '"';
				i++;
			} else {
				inQuotes = !inQuotes;
			}
		} else if (ch === ',' && !inQuotes) {
			result.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	result.push(current.trim());
	return result;
}

/**
 * Parses an Ecobee Web Portal CSV export (skipping `#` metadata preamble lines)
 * into normalized 5-minute interval records as a zero-API-key fallback.
 */
export function parseEcobeeCsv(
	csvText: string,
	thermostatId: string,
	profile: HvacEquipmentProfileValues,
	siteId?: string | null
): EcobeeRuntimeIntervalInput[] {
	const lines = csvText
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !l.startsWith('#'));

	const headerIndex = lines.findIndex((line) => {
		const lower = line.toLowerCase();
		return lower.includes('date') && lower.includes('time');
	});

	if (headerIndex === -1) {
		throw new Error('Could not locate CSV header row containing Date and Time columns.');
	}

	const headers = splitCsvLine(lines[headerIndex]).map((h) => h.toLowerCase());
	const findCol = (candidates: string[]) => {
		for (const candidate of candidates) {
			const exactIdx = headers.findIndex((h) => h === candidate);
			if (exactIdx >= 0) return exactIdx;
		}
		for (const candidate of candidates) {
			const partialIdx = headers.findIndex((h) => h.includes(candidate));
			if (partialIdx >= 0) return partialIdx;
		}
		return -1;
	};

	const dateIdx = findCol(['date']);
	const timeIdx = findCol(['time']);
	const cool1Idx = findCol(['cool stage 1 (sec)', 'cool stage 1', 'compcool1']);
	const cool2Idx = findCol(['cool stage 2 (sec)', 'cool stage 2', 'compcool2']);
	const heat1Idx = findCol(['heat stage 1 (sec)', 'heat stage 1', 'compheat1']);
	const heat2Idx = findCol(['heat stage 2 (sec)', 'heat stage 2', 'compheat2']);
	const aux1Idx = findCol(['aux heat 1 (sec)', 'aux heat 1', 'auxheat1']);
	const fanIdx = findCol(['fan (sec)', 'fan']);
	const outTempIdx = findCol(['outdoor temp (f)', 'outdoor temp', 'outdoortemp']);
	const inTempIdx = findCol([
		'thermostat temperature (f)',
		'zone ave temp (f)',
		'current temp (f)',
		'zoneavetemp'
	]);

	if (dateIdx < 0 || timeIdx < 0) {
		throw new Error('CSV is missing required Date or Time columns.');
	}

	const rows: EcobeeRuntimeIntervalInput[] = [];
	for (let i = headerIndex + 1; i < lines.length; i++) {
		const cols = splitCsvLine(lines[i]);
		const timestamp = normalizeEcobeeTimestamp(cols[dateIdx] ?? '', cols[timeIdx] ?? '');
		if (!timestamp) continue;

		const comp_cool_1_sec = cool1Idx >= 0 ? parseSeconds(cols[cool1Idx]) : 0;
		const comp_cool_2_sec = cool2Idx >= 0 ? parseSeconds(cols[cool2Idx]) : 0;
		const comp_heat_1_sec = heat1Idx >= 0 ? parseSeconds(cols[heat1Idx]) : 0;
		const comp_heat_2_sec = heat2Idx >= 0 ? parseSeconds(cols[heat2Idx]) : 0;
		const aux_heat_1_sec = aux1Idx >= 0 ? parseSeconds(cols[aux1Idx]) : 0;
		const fan_sec = fanIdx >= 0 ? parseSeconds(cols[fanIdx]) : 0;

		const outdoor_temp_f =
			outTempIdx >= 0 ? normalizeEcobeeTempF(cols[outTempIdx], { source: 'csv' }) : null;
		const indoor_temp_f =
			inTempIdx >= 0 ? normalizeEcobeeTempF(cols[inTempIdx], { source: 'csv' }) : null;

		const estimated_kwh = computeEstimatedHvacKwh(
			{
				comp_cool_1_sec,
				comp_cool_2_sec,
				comp_heat_1_sec,
				comp_heat_2_sec,
				aux_heat_1_sec,
				fan_sec
			},
			profile
		);

		rows.push({
			thermostat_id: thermostatId,
			site_id: siteId ?? null,
			timestamp,
			comp_cool_1_sec,
			comp_cool_2_sec,
			comp_heat_1_sec,
			comp_heat_2_sec,
			aux_heat_1_sec,
			fan_sec,
			outdoor_temp_f,
			indoor_temp_f,
			estimated_kwh
		});
	}

	return rows;
}

/**
 * Batch-upserts Ecobee 5-minute runtime intervals into D1, packing 8 rows per INSERT statement.
 */
export async function upsertEcobeeIntervals(
	db: AppDb,
	intervals: EcobeeRuntimeIntervalInput[]
): Promise<{ count: number }> {
	if (!intervals || intervals.length === 0) return { count: 0 };

	// 12 columns * 8 rows = 96 bound params per statement (under D1's 100-variable limit)
	const rowsPerInsert = 8;
	const statements = [];
	for (let i = 0; i < intervals.length; i += rowsPerInsert) {
		const chunk = intervals.slice(i, i + rowsPerInsert);
		statements.push(
			db
				.insert(ecobeeRuntimeIntervalsTable)
				.values(chunk)
				.onConflictDoUpdate({
					target: [
						ecobeeRuntimeIntervalsTable.thermostat_id,
						ecobeeRuntimeIntervalsTable.timestamp
					],
					set: {
						site_id: sql`coalesce(excluded.site_id, ecobee_runtime_intervals.site_id)`,
						comp_cool_1_sec: sql`excluded.comp_cool_1_sec`,
						comp_cool_2_sec: sql`excluded.comp_cool_2_sec`,
						comp_heat_1_sec: sql`excluded.comp_heat_1_sec`,
						comp_heat_2_sec: sql`excluded.comp_heat_2_sec`,
						aux_heat_1_sec: sql`excluded.aux_heat_1_sec`,
						fan_sec: sql`excluded.fan_sec`,
						outdoor_temp_f: sql`excluded.outdoor_temp_f`,
						indoor_temp_f: sql`excluded.indoor_temp_f`,
						estimated_kwh: sql`excluded.estimated_kwh`
					},
					setWhere: sql`${ecobeeRuntimeIntervalsTable.site_id} IS NULL OR ${ecobeeRuntimeIntervalsTable.site_id} = excluded.site_id`
				})
		);
	}

	const maxBatchStatements = 25;
	for (let i = 0; i < statements.length; i += maxBatchStatements) {
		const batchChunk = statements.slice(i, i + maxBatchStatements);
		if (batchChunk.length > 0) {
			await db.batch(batchChunk as unknown as Parameters<typeof db.batch>[0]);
		}
	}

	return { count: intervals.length };
}

/**
 * Loads the site's HVAC equipment profile or returns defaults.
 */
export async function getHvacEquipmentProfile(
	db: AppDb,
	siteId: string
): Promise<HvacEquipmentProfile | HvacEquipmentProfileValues> {
	const rows = await db
		.select()
		.from(hvacEquipmentProfilesTable)
		.where(eq(hvacEquipmentProfilesTable.site_id, siteId))
		.limit(1);

	return rows[0] ?? DEFAULT_HVAC_PROFILE;
}

/**
 * Recalculates only intervals already owned by the site, optionally narrowing to a thermostat.
 */
export async function recalculateEcobeeEstimatedKwh(
	db: AppDb,
	siteId: string,
	profile: HvacEquipmentProfileValues,
	thermostatId?: string | null
): Promise<void> {
	const estimatedExpr = sql`ROUND(
		(MIN(${ecobeeRuntimeIntervalsTable.comp_cool_1_sec}, MAX(0, 300 - ${ecobeeRuntimeIntervalsTable.comp_cool_2_sec})) / 3600.0) * ${profile.cool_stage1_kw} +
		(${ecobeeRuntimeIntervalsTable.comp_cool_2_sec} / 3600.0) * ${profile.cool_stage2_kw} +
		(MIN(${ecobeeRuntimeIntervalsTable.comp_heat_1_sec}, MAX(0, 300 - ${ecobeeRuntimeIntervalsTable.comp_heat_2_sec})) / 3600.0) * ${profile.heat_stage1_kw} +
		(${ecobeeRuntimeIntervalsTable.comp_heat_2_sec} / 3600.0) * ${profile.heat_stage2_kw} +
		(CASE WHEN ${profile.aux_is_gas} = 1 THEN 0.0 ELSE (${ecobeeRuntimeIntervalsTable.aux_heat_1_sec} / 3600.0) * ${profile.aux_electric_kw} END) +
		(${ecobeeRuntimeIntervalsTable.fan_sec} / 3600.0) * ${profile.fan_kw},
		5
	)`;

	if (thermostatId) {
		await db
			.update(ecobeeRuntimeIntervalsTable)
			.set({
				estimated_kwh: estimatedExpr
			})
			.where(
				and(
					eq(ecobeeRuntimeIntervalsTable.site_id, siteId),
					eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId)
				)
			);
	} else {
		await db
			.update(ecobeeRuntimeIntervalsTable)
			.set({ estimated_kwh: estimatedExpr })
			.where(eq(ecobeeRuntimeIntervalsTable.site_id, siteId));
	}
}

/**
 * Retrieves a valid Ecobee access token for the user, auto-refreshing if expired or expiring within 5 minutes.
 */
export async function getValidEcobeeAccessToken(
	db: AppDb,
	userId: string,
	apiKeyOverride?: string | null
): Promise<{ accessToken: string; thermostatId: string | null; apiKey: string }> {
	const conn = await getUserProviderConnection(db, userId, 'ecobee');
	if (!conn || !conn.access_token) {
		throw new Error('Ecobee is not connected. Authorize via PIN or upload a portal CSV first.');
	}

	let metadataApiKey: string | undefined;
	if (conn.metadata_json) {
		try {
			const meta = JSON.parse(conn.metadata_json) as { apiKey?: string };
			metadataApiKey = meta.apiKey;
		} catch {
			// ignore malformed metadata
		}
	}
	const apiKey = resolveEcobeeApiKey(apiKeyOverride || metadataApiKey);
	const nowEpoch = Math.floor(Date.now() / 1000);
	const needsRefresh = !conn.expires_at || conn.expires_at <= nowEpoch + 300;

	if (needsRefresh && conn.refresh_token && apiKey) {
		const refreshed = await refreshEcobeeToken(apiKey, conn.refresh_token);
		const newExpiresAt = nowEpoch + (refreshed.expires_in || 3600);
		await upsertProviderConnection(db, {
			userId,
			siteId: conn.site_id,
			provider: 'ecobee',
			externalAccountId: conn.external_account_id,
			accessToken: refreshed.access_token,
			refreshToken: refreshed.refresh_token || conn.refresh_token,
			expiresAt: newExpiresAt
		});
		return {
			accessToken: refreshed.access_token,
			thermostatId: conn.external_account_id ?? null,
			apiKey
		};
	}

	return {
		accessToken: conn.access_token,
		thermostatId: conn.external_account_id ?? null,
		apiKey
	};
}

/**
 * Fetches Ecobee 5-minute `runtimeReport` history across arbitrary date ranges in <= 31-day chunks
 * (app allows up to 1460 days; Ecobee may have purged older data) and stores intervals permanently in D1.
 */
export async function fetchEcobeeRuntimeRange(
	db: AppDb,
	options: {
		userId: string;
		thermostatId: string;
		siteId?: string | null;
		startDate: string;
		endDate: string;
		apiKey?: string | null;
		profile?: HvacEquipmentProfileValues;
	}
): Promise<{ syncedCount: number; chunksProcessed: number }> {
	const { accessToken } = await getValidEcobeeAccessToken(db, options.userId, options.apiKey);
	const profile =
		options.profile ??
		(options.siteId ? await getHvacEquipmentProfile(db, options.siteId) : DEFAULT_HVAC_PROFILE);

	const chunks = buildEcobeeDateChunks(
		options.startDate,
		options.endDate,
		ECOBEE_MAX_DAYS_PER_REPORT
	);
	let syncedCount = 0;

	for (const chunk of chunks) {
		const payload = {
			startDate: chunk.startDate,
			endDate: chunk.endDate,
			columns: 'compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
			selection: {
				selectionType: 'thermostats',
				selectionMatch: options.thermostatId
			},
			includeSensors: false
		};

		const res = await fetch(
			`${ECOBEE_API_BASE_URL}/1/runtimeReport?json=${encodeURIComponent(JSON.stringify(payload))}`,
			{
				method: 'GET',
				headers: {
					Authorization: `Bearer ${accessToken}`,
					'Content-Type': 'application/json;charset=UTF-8'
				}
			}
		);

		if (!res.ok) {
			const errText = await res.text();
			logError('ecobee_runtime_report_failed', {
				status: res.status,
				startDate: chunk.startDate,
				endDate: chunk.endDate,
				body: errText.slice(0, 500)
			});
			throw new Error(`Ecobee runtimeReport failed (${res.status})`);
		}

		const data = (await res.json()) as {
			columns?: string;
			reportList?: EcobeeRuntimeReport[];
		};

		for (const report of data.reportList ?? []) {
			const rows = parseEcobeeRuntimeReportRows(
				{ ...report, columns: report.columns ?? data.columns },
				options.thermostatId,
				profile,
				options.siteId
			);
			const result = await upsertEcobeeIntervals(db, rows);
			syncedCount += result.count;
		}
	}

	return { syncedCount, chunksProcessed: chunks.length };
}
