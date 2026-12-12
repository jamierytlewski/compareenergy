import { env } from 'cloudflare:workers';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { utilityapiIntervalsTable } from '../../db/schema';
import type { IntervalList } from '../../models/UtilityApi/IntervalList';
import type { Reading } from '../../models/UtilityApi/Reading';
import type { AppDb } from './db';

export const DEFAULT_UTILITYAPI_BASE_URL = 'https://utilityapi.com/api/v2';
export const UTILITYAPI_ENV_TOKEN_SENTINEL = '__ENV__';

export interface UtilityApiMeter {
	uid: string;
	utility?: string;
	status?: string;
	created?: string;
	updated?: string;
	authorization_uid?: string;
	meter_numbers?: string[];
	service_identifier?: string;
	service_tariff?: string;
	interval_count?: number;
	interval_earliest?: string | null;
	interval_latest?: string | null;
	base?: {
		meter_numbers?: string[];
		service_identifier?: string;
		service_tariff?: string;
		service_address?: string;
	};
}

export interface UtilityApiMetersResponse {
	meters: UtilityApiMeter[];
	next: string | null;
}

export interface UtilityApiSyncResult {
	syncedCount: number;
	pagesFetched: number;
	earliestStart: string | null;
	latestEnd: string | null;
}

/**
 * Resolves the UtilityAPI base URL from explicit override or Worker env.
 */
export function getUtilityApiBaseUrl(override?: string | null): string {
	const raw = override?.trim() || env.UTILITY_API_BASE_URL?.trim() || DEFAULT_UTILITYAPI_BASE_URL;
	return raw.replace(/\/+$/, '');
}

function resolveSameOriginNextUrl(next: string | null | undefined, baseUrl: string): string | null {
	if (!next) return null;
	try {
		const baseOrigin = new URL(baseUrl).origin;
		const resolved = new URL(next, baseUrl);
		return resolved.origin === baseOrigin ? resolved.toString() : null;
	} catch {
		return null;
	}
}

/**
 * Shared server credentials are available only to the sole configured household email.
 */
export function canUseSharedUtilityApiKey(email?: string | null): boolean {
	const allowed = env.ALLOWED_EMAILS?.split(',')
		.map((value) => value.trim().toLowerCase())
		.filter(Boolean);
	return allowed?.length === 1 && allowed[0] === email?.trim().toLowerCase();
}

export function resolveUtilityApiToken(
	explicitToken?: string | null,
	email?: string | null
): string {
	const trimmed = explicitToken?.trim();
	if (trimmed === UTILITYAPI_ENV_TOKEN_SENTINEL) {
		return canUseSharedUtilityApiKey(email) ? env.UTILITY_API_KEY?.trim() || '' : '';
	}
	return trimmed || '';
}

/**
 * Lists authorized UtilityAPI meters (`GET /meters`) with pagination support.
 */
export async function fetchUtilityApiMeters(
	token?: string | null,
	baseUrlOverride?: string | null
): Promise<UtilityApiMeter[]> {
	const resolvedToken = resolveUtilityApiToken(token);
	if (!resolvedToken) {
		throw new Error('UtilityAPI API token is not configured.');
	}

	const baseUrl = getUtilityApiBaseUrl(baseUrlOverride);
	const meters: UtilityApiMeter[] = [];
	let nextUrl: string | null = `${baseUrl}/meters`;
	let pageCount = 0;

	while (nextUrl && pageCount < 20) {
		pageCount++;
		const res = await fetch(nextUrl, {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${resolvedToken}`
			}
		});

		if (!res.ok) {
			const errText = await res.text();
			throw new Error(`UtilityAPI meters fetch failed (${res.status}): ${errText}`);
		}

		const data = (await res.json()) as UtilityApiMetersResponse;
		if (Array.isArray(data.meters)) {
			meters.push(...data.meters);
		}
		nextUrl = resolveSameOriginNextUrl(data.next, baseUrl);
	}

	return meters;
}

/**
 * Normalizes a UtilityAPI timestamp to canonical UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 */
export function normalizeUtilityApiTimestamp(raw: string): string {
	const trimmed = raw.trim();
	const parsed = new Date(trimmed);
	if (!Number.isNaN(parsed.getTime())) {
		return parsed.toISOString();
	}
	return trimmed;
}

/**
 * Normalizes UtilityAPI reading datapoints so `rev` is a non-negative export magnitude
 * and `net` equals `fwd - rev` when both are present.
 */
export function normalizeUtilityApiReadingValues(reading: Reading): {
	fwd: number | null;
	rev: number | null;
	net: number | null;
} {
	const findValue = (type: 'fwd' | 'rev' | 'net'): number | null => {
		const dp = reading.datapoints?.find((item) => item.type === type);
		return dp && typeof dp.value === 'number' && Number.isFinite(dp.value) ? dp.value : null;
	};

	const rawFwd = findValue('fwd');
	const rawRev = findValue('rev');
	const rawNet = findValue('net');

	const fwd = rawFwd;
	const rev = rawRev !== null ? Math.abs(rawRev) : null;

	let net: number | null;
	if (fwd !== null && rev !== null) {
		net = Number((fwd - rev).toFixed(6));
	} else if (fwd !== null && rev === null) {
		net = rawNet ?? fwd;
	} else if (fwd === null && rev !== null) {
		net = rawNet ?? -rev;
	} else {
		net = rawNet;
	}

	return { fwd, rev, net };
}

/**
 * Batch-upserts UtilityAPI readings into D1 `utilityapi_intervals`, packing 12 rows per INSERT statement.
 */
export async function upsertUtilityApiIntervals(
	db: AppDb,
	meterUid: string,
	readings: Reading[],
	siteId?: string | null
): Promise<{ count: number; earliestStart: string | null; latestEnd: string | null }> {
	if (!readings || readings.length === 0) {
		return { count: 0, earliestStart: null, latestEnd: null };
	}

	const nowIso = new Date().toISOString();
	let earliestStart: string | null = null;
	let latestEnd: string | null = null;

	const dedupedByStart = new Map<
		string,
		{
			meter_uid: string;
			site_id: string | null;
			start: string;
			end: string;
			fwd_kwh: number | null;
			rev_kwh: number | null;
			net_kwh: number | null;
			created_at: string;
		}
	>();

	for (const reading of readings) {
		const start = normalizeUtilityApiTimestamp(reading.start);
		const end = normalizeUtilityApiTimestamp(reading.end);

		if (!earliestStart || start < earliestStart) {
			earliestStart = start;
		}
		if (!latestEnd || end > latestEnd) {
			latestEnd = end;
		}

		const { fwd, rev, net } = normalizeUtilityApiReadingValues(reading);

		dedupedByStart.set(start, {
			meter_uid: meterUid,
			site_id: siteId ?? null,
			start,
			end,
			fwd_kwh: fwd,
			rev_kwh: rev,
			net_kwh: net,
			created_at: nowIso
		});
	}

	const rows = Array.from(dedupedByStart.values());

	// 8 columns * 12 rows = 96 bound params per statement (under D1's 100-variable limit)
	const rowsPerInsert = 12;
	const statements = [];
	for (let i = 0; i < rows.length; i += rowsPerInsert) {
		const chunk = rows.slice(i, i + rowsPerInsert);
		statements.push(
			db
				.insert(utilityapiIntervalsTable)
				.values(chunk)
				.onConflictDoUpdate({
					target: [utilityapiIntervalsTable.meter_uid, utilityapiIntervalsTable.start],
					set: {
						site_id: sql`coalesce(excluded.site_id, utilityapi_intervals.site_id)`,
						end: sql`excluded.end`,
						fwd_kwh: sql`excluded.fwd_kwh`,
						rev_kwh: sql`excluded.rev_kwh`,
						net_kwh: sql`excluded.net_kwh`
					},
					setWhere: sql`${utilityapiIntervalsTable.site_id} IS NULL OR ${utilityapiIntervalsTable.site_id} = excluded.site_id`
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

	return { count: rows.length, earliestStart, latestEnd };
}

/**
 * Fetches paginated UtilityAPI intervals (`GET /intervals`) and batch-upserts them into D1.
 */
export async function fetchAndSyncUtilityApiIntervals(
	db: AppDb,
	options: {
		meterUid: string;
		siteId?: string | null;
		start?: string;
		end?: string;
		token?: string | null;
		baseUrl?: string | null;
		limit?: number;
		maxPages?: number;
	}
): Promise<UtilityApiSyncResult> {
	const resolvedToken = resolveUtilityApiToken(options.token);
	if (!resolvedToken) {
		throw new Error('UtilityAPI API token is not configured.');
	}

	const meterUid = options.meterUid.trim();
	if (!meterUid) {
		throw new Error('UtilityAPI meter_uid is required.');
	}

	const baseUrl = getUtilityApiBaseUrl(options.baseUrl);
	const params = new URLSearchParams({
		meters: meterUid,
		order: 'earliest_first'
	});
	if (options.start) params.set('start', options.start);
	if (options.end) params.set('end', options.end);
	if (options.limit && options.limit > 0) params.set('limit', String(options.limit));

	let nextUrl: string | null = `${baseUrl}/intervals?${params.toString()}`;
	const maxPages = options.maxPages ?? 15;
	let pagesFetched = 0;
	let syncedCount = 0;
	let earliestStart: string | null = null;
	let latestEnd: string | null = null;

	while (nextUrl && pagesFetched < maxPages) {
		pagesFetched++;
		const res = await fetch(nextUrl, {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${resolvedToken}`
			}
		});

		if (!res.ok) {
			const errText = await res.text();
			throw new Error(`UtilityAPI intervals fetch failed (${res.status}): ${errText}`);
		}

		const intervalData = (await res.json()) as IntervalList;
		for (const block of intervalData.intervals || []) {
			const readings = block.readings || [];
			if (readings.length === 0) continue;

			const batchResult = await upsertUtilityApiIntervals(db, meterUid, readings, options.siteId);
			syncedCount += batchResult.count;
			if (
				batchResult.earliestStart &&
				(!earliestStart || batchResult.earliestStart < earliestStart)
			) {
				earliestStart = batchResult.earliestStart;
			}
			if (batchResult.latestEnd && (!latestEnd || batchResult.latestEnd > latestEnd)) {
				latestEnd = batchResult.latestEnd;
			}
		}

		nextUrl = resolveSameOriginNextUrl(intervalData.next, baseUrl);
	}

	return { syncedCount, pagesFetched, earliestStart, latestEnd };
}

/**
 * Performs an incremental sync from the latest stored interval in D1 (or last 30 days if empty).
 */
export async function syncUtilityApiMeterIncremental(
	db: AppDb,
	options: {
		meterUid: string;
		siteId?: string | null;
		token?: string | null;
		baseUrl?: string | null;
		fullIfEmpty?: boolean;
	}
): Promise<UtilityApiSyncResult> {
	const latestRows = await db
		.select({ start: utilityapiIntervalsTable.start })
		.from(utilityapiIntervalsTable)
		.where(
			and(
				eq(utilityapiIntervalsTable.meter_uid, options.meterUid),
				options.siteId
					? or(
							eq(utilityapiIntervalsTable.site_id, options.siteId),
							isNull(utilityapiIntervalsTable.site_id)
						)
					: isNull(utilityapiIntervalsTable.site_id)
			)
		)
		.orderBy(desc(utilityapiIntervalsTable.start))
		.limit(1);

	let start: string | undefined;
	if (latestRows[0]?.start) {
		const latestDate = new Date(latestRows[0].start);
		if (!Number.isNaN(latestDate.getTime())) {
			latestDate.setUTCDate(latestDate.getUTCDate() - 1);
			start = latestDate.toISOString().slice(0, 10);
		} else {
			start = latestRows[0].start.slice(0, 10);
		}
	} else if (!options.fullIfEmpty) {
		const d = new Date();
		d.setUTCDate(d.getUTCDate() - 30);
		start = d.toISOString().slice(0, 10);
	}

	return fetchAndSyncUtilityApiIntervals(db, {
		meterUid: options.meterUid,
		siteId: options.siteId,
		start,
		token: options.token,
		baseUrl: options.baseUrl
	});
}
