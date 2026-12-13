import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { enphaseTokensTable } from '../db/schema';
import {
	getEnphaseIntervalSyncTime,
	getEnphaseToken,
	saveEnphaseProductionIntervals,
	saveEnphaseToken,
	setEnphaseIntervalSyncTime,
	upsertEnphaseDailyProduction
} from '../db/enphase';
import {
	ENPHASE_ISO_DATE_RE,
	ENPHASE_MAX_DAYS_PER_CHUNK,
	buildEnphaseDateChunks,
	countInclusiveDays,
	shiftIsoDate,
	splitEnphaseChunk,
	type EnphaseDateChunk
} from './enphaseChunks';
import { logError, logInfo } from './server/log';
import { parseOriginList, resolveRequestOrigin } from './server/origin';
import { formatDateInTimeZone } from './server/timezone';

export {
	ENPHASE_ISO_DATE_RE,
	ENPHASE_MAX_DAYS_PER_CHUNK,
	buildEnphaseDateChunks,
	countInclusiveDays,
	shiftIsoDate,
	splitEnphaseChunk,
	type EnphaseDateChunk
};

export class EnphaseApiError extends Error {
	readonly status: number;
	readonly responseBody: string;
	readonly retryAfterSeconds: number | null;

	constructor(
		message: string,
		status: number,
		responseBody: string,
		retryAfterSeconds: number | null = null
	) {
		super(message);
		this.name = 'EnphaseApiError';
		this.status = status;
		this.responseBody = responseBody;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

const DEFAULT_TRUSTED_HOSTS = new Set(['localhost', '127.0.0.1']);

function getEnphaseConfig() {
	return {
		baseUrl: env.ENPHASE_BASE_URL || 'https://api.enphaseenergy.com',
		apiKey: env.ENPHASE_API_KEY || '',
		clientId: env.ENPHASE_CLIENT_ID || '',
		clientSecret: env.ENPHASE_CLIENT_SECRET || ''
	};
}

export interface EnphaseTokenResponse {
	access_token: string;
	token_type: string;
	refresh_token: string;
	expires_in: number;
	scope?: string;
	enl_uid?: string;
	enl_cid?: string;
}

export interface EnphaseSystemAddress {
	city?: string;
	state?: string;
	country?: string;
	postal_code?: string;
}

export interface EnphaseSystem {
	system_id: number;
	name: string;
	public_name?: string;
	timezone?: string;
	connection_type?: string;
	status?: string;
	last_report_at?: number;
	last_energy_at?: number;
	operational_at?: number;
	address?: EnphaseSystemAddress;
}

export interface EnphaseSystemsResponse {
	total: number;
	current_page: number;
	size: number;
	count: number;
	items: string;
	systems: EnphaseSystem[];
}

export interface EnphaseSummaryResponse {
	system_id: number;
	current_power: number; // Watts
	energy_lifetime: number; // Wh
	energy_today: number; // Wh
	last_interval_end_at?: number;
	last_report_at?: number;
	modules?: number;
	operational_at?: number;
	size_w?: number;
	source?: string;
	status?: string;
	summary_date?: string; // YYYY-MM-DD
}

export interface EnphaseEnergyLifetimeResponse {
	system_id: number;
	start_date: string; // YYYY-MM-DD
	meter_start_date?: string;
	production: number[]; // Wh per day
	micro_production?: number[];
	meter_production?: number[];
	meta?: {
		status: string;
		last_report_at?: number;
		last_energy_at?: number;
		operational_at?: number;
	};
}

export interface EnphaseProductionTelemetry {
	total_devices: number;
	intervals: Array<{ end_at: number; devices_reporting: number; wh_del: number }>;
}

export async function getEnphaseProductionTelemetry(
	systemId: string | number,
	accessToken: string,
	startAt: number
): Promise<EnphaseProductionTelemetry> {
	const { baseUrl, apiKey } = getEnphaseConfig();
	const params = new URLSearchParams({ granularity: 'week', start_at: String(startAt) });
	const res = await fetch(
		`${baseUrl}/api/v4/systems/${systemId}/telemetry/production_meter?${params}`,
		{ headers: { Authorization: `Bearer ${accessToken}`, key: apiKey } }
	);
	if (!res.ok) {
		const body = await res.text();
		const retryAfter = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
		logError('enphase_production_telemetry_failed', {
			status: res.status,
			body: body.slice(0, 500)
		});
		throw new EnphaseApiError(
			`Enphase production telemetry failed (${res.status})`,
			res.status,
			body,
			Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
		);
	}
	const data: unknown = await res.json();
	if (
		!data ||
		typeof data !== 'object' ||
		!('intervals' in data) ||
		!Array.isArray(data.intervals) ||
		!('total_devices' in data) ||
		typeof data.total_devices !== 'number' ||
		data.total_devices < 1
	) {
		throw new Error('Enphase returned invalid production telemetry or no production meter.');
	}
	for (const interval of data.intervals) {
		if (
			!interval ||
			!Number.isSafeInteger(interval.end_at) ||
			interval.end_at <= 0 ||
			typeof interval.wh_del !== 'number' ||
			!Number.isFinite(interval.wh_del) ||
			interval.wh_del < 0 ||
			!Number.isSafeInteger(interval.devices_reporting) ||
			interval.devices_reporting < 0
		) {
			throw new Error('Enphase returned an invalid production interval.');
		}
	}
	return data as EnphaseProductionTelemetry;
}

/**
 * Collects 15-minute production-meter readings every six hours, with overlap for late reports.
 * If sync is behind by more than a week, successive runs advance one week at a time.
 */
export async function syncEnphaseIntervals(
	db: DrizzleD1Database<any>,
	userEmail?: string | null,
	now: Date = new Date()
): Promise<{ synced: boolean; count: number }> {
	const { accessToken, systemId } = await getValidEnphaseToken(db, userEmail);
	if (!systemId) throw new Error('No Enphase system selected yet.');
	const lastSync = await getEnphaseIntervalSyncTime(db, String(systemId));
	const lastMs = lastSync ? Date.parse(lastSync) : NaN;
	if (Number.isFinite(lastMs) && now.getTime() - lastMs < 6 * 60 * 60 * 1000) {
		return { synced: false, count: 0 };
	}
	const startMs = Number.isFinite(lastMs)
		? lastMs - 2 * 60 * 60 * 1000
		: now.getTime() - 24 * 60 * 60 * 1000;
	const startAt = Math.floor(startMs / 900_000) * 900;
	const telemetry = await getEnphaseProductionTelemetry(systemId, accessToken, startAt);
	await saveEnphaseProductionIntervals(
		db,
		String(systemId),
		telemetry.intervals.map((interval) => ({
			end_at: interval.end_at,
			production_wh: interval.wh_del,
			devices_reporting: interval.devices_reporting
		}))
	);
	const progressMs = Math.min(now.getTime(), (startAt + 7 * 86400) * 1000);
	await setEnphaseIntervalSyncTime(db, String(systemId), new Date(progressMs).toISOString());
	return { synced: true, count: telemetry.intervals.length };
}

/**
 * Returns basic auth header string: "Basic <base64(client_id:client_secret)>"
 */
function getBasicAuthHeader(): string {
	const { clientId, clientSecret } = getEnphaseConfig();
	const credentials = `${clientId}:${clientSecret}`;
	const base64 = Buffer.from(credentials).toString('base64');
	return `Basic ${base64}`;
}

/**
 * Resolves redirect URI from an explicit trusted-origin allowlist without
 * trusting arbitrary X-Forwarded-Host headers.
 */
export function resolveRedirectUri(
	url: URL,
	request?: Request,
	path: string = '/enphase/callback'
): string {
	const trustedOrigins = parseOriginList([env.TRUSTED_ORIGINS, env.ORIGIN, env.BETTER_AUTH_URL]);
	const trustedHosts = new Set(DEFAULT_TRUSTED_HOSTS);
	const rawExtra = [env.TRUSTED_ORIGINS || '', env.ORIGIN || '', env.BETTER_AUTH_URL || '']
		.filter(Boolean)
		.join(',');

	for (const entry of rawExtra.split(',')) {
		const trimmed = entry.trim();
		if (!trimmed) continue;
		try {
			trustedHosts.add(new URL(trimmed).hostname);
		} catch {
			trustedHosts.add(trimmed.replace(/:\d+$/, ''));
		}
	}

	const resolvedOrigin = resolveRequestOrigin(url, request, trustedOrigins);
	const resolvedUrl = new URL(resolvedOrigin);
	if (
		trustedHosts.has(resolvedUrl.hostname) &&
		(resolvedUrl.protocol === 'https:' || resolvedUrl.protocol === 'http:')
	) {
		return `${resolvedOrigin}${path}`;
	}

	const fallbackOrigin = env.ORIGIN || env.BETTER_AUTH_URL || 'http://localhost:5173';
	return `${fallbackOrigin.replace(/\/$/, '')}${path}`;
}

/**
 * Generates the Enphase OAuth2 authorization URL for the homeowner
 */
export function getEnphaseAuthUrl(redirectUri: string, state?: string): string {
	const { baseUrl, clientId } = getEnphaseConfig();
	const params = new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: redirectUri
	});
	if (state) {
		params.set('state', state);
	}
	return `${baseUrl}/oauth/authorize?${params.toString()}`;
}

/**
 * Exchanges authorization code for access_token and refresh_token
 */
export async function exchangeEnphaseCode(
	code: string,
	redirectUri: string
): Promise<EnphaseTokenResponse> {
	const { baseUrl } = getEnphaseConfig();
	const res = await fetch(`${baseUrl}/oauth/token`, {
		method: 'POST',
		headers: {
			Authorization: getBasicAuthHeader(),
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			redirect_uri: redirectUri,
			code: code.trim()
		})
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('enphase_auth_code_exchange_failed', {
			status: res.status,
			body: errText.slice(0, 500)
		});
		throw new Error(`Enphase auth code exchange failed (${res.status})`);
	}

	return (await res.json()) as EnphaseTokenResponse;
}

/**
 * Refreshes Enphase access token using refresh_token
 */
export async function refreshEnphaseToken(refreshToken: string): Promise<EnphaseTokenResponse> {
	const { baseUrl } = getEnphaseConfig();
	const res = await fetch(`${baseUrl}/oauth/token`, {
		method: 'POST',
		headers: {
			Authorization: getBasicAuthHeader(),
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: refreshToken.trim()
		})
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('enphase_token_refresh_failed', {
			status: res.status,
			body: errText.slice(0, 500)
		});
		throw new Error(`Enphase token refresh failed (${res.status})`);
	}

	return (await res.json()) as EnphaseTokenResponse;
}

/**
 * Retrieves valid access token from database, auto-refreshing if expiring soon
 */
export async function getValidEnphaseToken(
	db: DrizzleD1Database<any>,
	userEmail?: string | null
): Promise<{ accessToken: string; systemId?: string | null; tokenRecord: any }> {
	const tokenRecord = await getEnphaseToken(db, userEmail);
	if (!tokenRecord) {
		throw new Error('No Enphase token found. Please connect your Enphase account first.');
	}

	const nowEpoch = Math.floor(Date.now() / 1000);
	// Refresh if expired or expiring within 10 minutes (600s)
	const isExpiring = !tokenRecord.expires_at || tokenRecord.expires_at <= nowEpoch + 600;

	if (isExpiring) {
		logInfo('enphase_token_refreshing', { systemId: tokenRecord.system_id ?? null });
		try {
			const refreshed = await refreshEnphaseToken(tokenRecord.refresh_token);
			const newExpiresAt = nowEpoch + (refreshed.expires_in || 86400);

			const updated = await saveEnphaseToken(db, {
				user_email: tokenRecord.user_email,
				system_id: tokenRecord.system_id,
				system_name: tokenRecord.system_name,
				access_token: refreshed.access_token,
				refresh_token: refreshed.refresh_token || tokenRecord.refresh_token,
				expires_at: newExpiresAt
			});

			return {
				accessToken: updated.access_token,
				systemId: updated.system_id,
				tokenRecord: updated
			};
		} catch (err) {
			logError(
				'enphase_token_auto_refresh_failed',
				{ systemId: tokenRecord.system_id ?? null },
				err
			);
			if (tokenRecord.expires_at && tokenRecord.expires_at > nowEpoch) {
				return {
					accessToken: tokenRecord.access_token,
					systemId: tokenRecord.system_id,
					tokenRecord
				};
			}
			throw err;
		}
	}

	return {
		accessToken: tokenRecord.access_token,
		systemId: tokenRecord.system_id,
		tokenRecord
	};
}

/**
 * Fetches systems list for authenticated user
 */
export async function getEnphaseSystems(accessToken: string): Promise<EnphaseSystemsResponse> {
	const { baseUrl, apiKey } = getEnphaseConfig();
	const url = `${baseUrl}/api/v4/systems`;
	const res = await fetch(url, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			key: apiKey
		}
	});

	if (!res.ok) {
		const err = await res.text();
		logError('enphase_get_systems_failed', { status: res.status, body: err.slice(0, 500) });
		throw new Error(`Enphase get systems failed (${res.status})`);
	}

	return (await res.json()) as EnphaseSystemsResponse;
}

/**
 * Retrieves system summary (current power, today's energy in Wh, lifetime energy in Wh)
 * Counts as 1 API hit against monthly quota.
 */
export async function getEnphaseSummary(
	systemId: string | number,
	accessToken: string,
	summaryDate?: string
): Promise<EnphaseSummaryResponse> {
	const { baseUrl, apiKey } = getEnphaseConfig();
	const params = new URLSearchParams();
	if (summaryDate) {
		params.set('summary_date', summaryDate);
	}
	const qs = params.toString();
	const url = `${baseUrl}/api/v4/systems/${systemId}/summary${qs ? `?${qs}` : ''}`;

	const res = await fetch(url, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			key: apiKey
		}
	});

	if (!res.ok) {
		const err = await res.text();
		logError('enphase_get_summary_failed', { status: res.status, body: err.slice(0, 500) });
		throw new Error(`Enphase get summary failed (${res.status})`);
	}

	return (await res.json()) as EnphaseSummaryResponse;
}

/**
 * Retrieves daily time series of energy produced over lifetime or a specified date range.
 * All measurements are in Watt-hours.
 * Counts as only 1 API hit, even for an entire year of daily numbers!
 */
export async function getEnphaseEnergyLifetime(
	systemId: string | number,
	accessToken: string,
	startDate?: string,
	endDate?: string
): Promise<EnphaseEnergyLifetimeResponse> {
	const { baseUrl, apiKey } = getEnphaseConfig();
	const params = new URLSearchParams({ production: 'all' });
	if (startDate) params.set('start_date', startDate);
	if (endDate) params.set('end_date', endDate);
	const url = `${baseUrl}/api/v4/systems/${systemId}/energy_lifetime?${params.toString()}`;

	const res = await fetch(url, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			key: apiKey
		}
	});

	if (!res.ok) {
		const err = await res.text();
		const retryAfterRaw = res.headers?.get('retry-after');
		const parsedRetryAfter = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : Number.NaN;
		const retryAfterSeconds =
			Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0 ? parsedRetryAfter : null;
		logError('enphase_energy_lifetime_failed', { status: res.status, body: err.slice(0, 500) });
		throw new EnphaseApiError(
			`Enphase get energy_lifetime failed (${res.status})`,
			res.status,
			err,
			retryAfterSeconds
		);
	}

	return (await res.json()) as EnphaseEnergyLifetimeResponse;
}

export interface ParsedEnphaseDailyRecord {
	date: string;
	production_wh: number;
	micro_production_wh: number | null;
	meter_production_wh: number | null;
}

/**
 * Resolves a system's `operational_at` epoch seconds into a `YYYY-MM-DD` date
 * in the site's timezone.
 */
export function resolveEnphaseOperationalDate(
	operationalAt?: number | null,
	timeZone: string = 'America/Detroit'
): string | null {
	if (typeof operationalAt !== 'number' || !Number.isFinite(operationalAt) || operationalAt <= 0) {
		return null;
	}
	return formatDateInTimeZone(new Date(operationalAt * 1000), timeZone);
}

/**
 * Converts an Enphase `energy_lifetime` payload into daily records aligned by date,
 * accounting for `meter_start_date` when `meter_production` starts later than `start_date`.
 */
export function parseEnphaseLifetimeRecords(lifetimeData: EnphaseEnergyLifetimeResponse): {
	records: ParsedEnphaseDailyRecord[];
	startDate: string | null;
	endDate: string | null;
} {
	if (
		!lifetimeData.start_date ||
		!ENPHASE_ISO_DATE_RE.test(lifetimeData.start_date) ||
		!Array.isArray(lifetimeData.production) ||
		lifetimeData.production.length === 0
	) {
		return { records: [], startDate: null, endDate: null };
	}

	let meterOffsetDays = 0;
	if (lifetimeData.meter_start_date && ENPHASE_ISO_DATE_RE.test(lifetimeData.meter_start_date)) {
		const startMs = Date.parse(`${lifetimeData.start_date}T12:00:00.000Z`);
		const meterStartMs = Date.parse(`${lifetimeData.meter_start_date}T12:00:00.000Z`);
		if (!Number.isNaN(startMs) && !Number.isNaN(meterStartMs)) {
			meterOffsetDays = Math.round((meterStartMs - startMs) / 86_400_000);
		}
	}

	const records: ParsedEnphaseDailyRecord[] = lifetimeData.production.map((prodWh, index) => {
		const date = shiftIsoDate(lifetimeData.start_date, index);
		const meterIdx = index - meterOffsetDays;
		const meterWh =
			meterIdx >= 0 && Array.isArray(lifetimeData.meter_production)
				? (lifetimeData.meter_production[meterIdx] ?? null)
				: null;

		return {
			date,
			production_wh: Number.isFinite(prodWh) ? prodWh : 0,
			micro_production_wh: lifetimeData.micro_production?.[index] ?? null,
			meter_production_wh: meterWh
		};
	});

	return {
		records,
		startDate: records[0]?.date ?? null,
		endDate: records[records.length - 1]?.date ?? null
	};
}

/**
 * Syncs today's Enphase production safely once per hour.
 * Throttles so that calls occurring less than 45 minutes apart reuse cached data,
 * strictly guaranteeing that hourly automated jobs stay comfortably under
 * the 1,000 requests/month free limit (24 calls/day * 30 days = ~720 calls/month).
 */
export async function syncEnphaseHourly(
	db: DrizzleD1Database<any>,
	userEmail?: string | null,
	force: boolean = false,
	timeZone: string = 'America/Detroit'
): Promise<{
	synced: boolean;
	skippedThrottled?: boolean;
	energyTodayWh?: number;
	currentPowerW?: number;
	systemId?: string;
	error?: string;
}> {
	try {
		const { accessToken, systemId, tokenRecord } = await getValidEnphaseToken(db, userEmail);

		if (!systemId) {
			return { synced: false, error: 'No Enphase system selected yet.' };
		}

		const now = new Date();
		const todayDateStr = formatDateInTimeZone(now, timeZone); // YYYY-MM-DD

		// Check throttling: If synced within last 45 minutes and not forced, skip
		if (!force && tokenRecord.last_sync_at) {
			const lastSyncTime = new Date(tokenRecord.last_sync_at).getTime();
			const diffMinutes = (now.getTime() - lastSyncTime) / (1000 * 60);
			if (diffMinutes < 45) {
				return {
					synced: false,
					skippedThrottled: true,
					systemId
				};
			}
		}

		// Fetch summary (1 API call)
		const summary = await getEnphaseSummary(systemId, accessToken, todayDateStr);

		// Upsert today's production into D1
		await upsertEnphaseDailyProduction(db, {
			system_id: String(systemId),
			date: todayDateStr,
			production_wh: summary.energy_today,
			last_report_at: summary.last_report_at
				? new Date(summary.last_report_at * 1000).toISOString()
				: null
		});

		// Update only sync timestamps on the existing token row so concurrent refreshes aren't clobbered
		await db
			.update(enphaseTokensTable)
			.set({
				last_sync_at: now.toISOString(),
				updated_at: now.toISOString()
			})
			.where(eq(enphaseTokensTable.id, tokenRecord.id));

		return {
			synced: true,
			energyTodayWh: summary.energy_today,
			currentPowerW: summary.current_power,
			systemId: String(systemId)
		};
	} catch (err: any) {
		logError('enphase_hourly_sync_failed', { userEmail: userEmail ?? null }, err);
		return { synced: false, error: err.message || 'Enphase sync error' };
	}
}
