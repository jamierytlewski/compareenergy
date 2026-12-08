import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import { upsertEnergyData } from '../../../../db/energy';
import {
	energyTable,
	providerConnectionsTable,
	sitesTable,
	userEnergySitesTable,
	usersTable
} from '../../../../db/schema';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { getDb, type AppDb } from '#lib/server/db.ts';
import { formatDateInTimeZone } from '#lib/server/timezone.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import type { EnergyHistory } from '../../../../models/EnergyHistory';
import type { TeslaResponse } from '../../../../models/TeslaResponse';

type UserEnergySite = typeof userEnergySitesTable.$inferSelect;

const MAX_DAYS_PER_INVOCATION = 30;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(dateStr: unknown): dateStr is string {
	if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr)) return false;
	const d = new Date(`${dateStr}T00:00:00.000Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

function shiftIsoDate(dateStr: string, deltaDays: number): string {
	const d = new Date(`${dateStr}T12:00:00.000Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

function enumerateDaysInclusive(
	startDay: string,
	endDay: string,
	maxDays = MAX_DAYS_PER_INVOCATION + 1
): string[] {
	const days: string[] = [];
	let cur = startDay;
	while (cur <= endDay && days.length < maxDays) {
		days.push(cur);
		cur = shiftIsoDate(cur, 1);
	}
	return days;
}

async function resolveSiteTimezone(db: AppDb, userId: string): Promise<string> {
	const rows = await db
		.select({ timezone: sitesTable.timezone })
		.from(sitesTable)
		.where(eq(sitesTable.user_id, userId))
		.limit(1);
	return rows[0]?.timezone || 'America/Detroit';
}

async function resolveValidTeslaAccessToken(
	db: AppDb,
	userId: string,
	email: string,
	cookieAccessToken?: string
): Promise<string | null> {
	const connRows = await db
		.select()
		.from(providerConnectionsTable)
		.where(eq(providerConnectionsTable.user_id, userId));
	const teslaConn = connRows.find((c) => c.provider === 'tesla');

	if (teslaConn) {
		let accessToken = teslaConn.access_token;
		if (isJwtExpiringSoon(accessToken, 5 * 60 * 1000) && teslaConn.refresh_token) {
			const refreshed = await refreshTeslaToken(teslaConn.refresh_token);
			accessToken = refreshed.access_token;
			const nowIso = new Date().toISOString();
			await db
				.update(providerConnectionsTable)
				.set({
					access_token: refreshed.access_token,
					refresh_token: refreshed.refresh_token || teslaConn.refresh_token,
					updated_at: nowIso
				})
				.where(eq(providerConnectionsTable.id, teslaConn.id));
		}
		return accessToken;
	}

	const userRows = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
	if (userRows[0]) {
		let accessToken = userRows[0].access_token;
		if (isJwtExpiringSoon(accessToken, 5 * 60 * 1000) && userRows[0].refresh_token) {
			const refreshed = await refreshTeslaToken(userRows[0].refresh_token);
			accessToken = refreshed.access_token;
			await db
				.update(usersTable)
				.set({
					access_token: refreshed.access_token,
					refresh_token: refreshed.refresh_token || userRows[0].refresh_token
				})
				.where(eq(usersTable.email, email));
		}
		return accessToken;
	}

	return cookieAccessToken && !isJwtExpiringSoon(cookieAccessToken, 60 * 1000)
		? cookieAccessToken
		: null;
}

async function fetchAndUpsertTeslaDay(
	db: AppDb,
	audience: string,
	access_token: string,
	site: UserEnergySite,
	dayStr: string,
	timeZone: string,
	onProgress: (msg: string) => void,
	signal?: AbortSignal
) {
	const startDate = `${dayStr}T00:00:00Z`;
	const endDate = `${dayStr}T23:59:59Z`;
	const params = new URLSearchParams({
		kind: 'energy',
		period: 'day',
		start_date: startDate,
		end_date: endDate,
		time_zone: timeZone
	});

	const res = await fetch(
		`${audience}/api/1/energy_sites/${site.site_id}/calendar_history?${params.toString()}`,
		{ headers: { Authorization: `Bearer ${access_token}` }, signal }
	);

	if (!res.ok) {
		onProgress(
			`Failed to fetch ${dayStr} from Tesla for site ${site.site_name || site.site_id} (${res.status})`
		);
		return { success: false, count: 0 };
	}

	const item = (await res.json()) as TeslaResponse<EnergyHistory>;
	const series = item.response?.time_series ?? [];
	if (series.length > 0) {
		await upsertEnergyData(db, site.site_id, series, onProgress);
		onProgress(`Synced ${dayStr}: ${series.length} 5-minute intervals`);
		return { success: true, count: series.length };
	}

	return { success: true, count: 0 };
}

export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		return json({ error: 'Unauthorized: sign in required' }, { status: 401 });
	}

	let body: {
		type?: 'latest' | 'range' | 'all';
		start?: string;
		end?: string;
		cursor?: string;
	};
	try {
		body = (await request.json()) as typeof body;
	} catch {
		return json({ error: 'Invalid JSON request body' }, { status: 400 });
	}

	const { type = 'latest', start, end, cursor } = body;

	if (start !== undefined && start !== null && !isValidIsoDate(start)) {
		return json({ error: 'Invalid start date; expected YYYY-MM-DD' }, { status: 400 });
	}
	if (end !== undefined && end !== null && !isValidIsoDate(end)) {
		return json({ error: 'Invalid end date; expected YYYY-MM-DD' }, { status: 400 });
	}
	if (cursor !== undefined && cursor !== null && !isValidIsoDate(cursor)) {
		return json({ error: 'Invalid cursor date; expected YYYY-MM-DD' }, { status: 400 });
	}
	if (type === 'range' && (!isValidIsoDate(start) || !isValidIsoDate(end) || start > end)) {
		return json({ error: 'Invalid start or end dates for range sync.' }, { status: 400 });
	}

	const cookieAccessToken = cookies.get('access_token');
	const audience = env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com';
	const encoder = new TextEncoder();

	let streamClosed = false;
	const abortController = new AbortController();

	const stream = new ReadableStream({
		async start(controller) {
			const sendEvent = (msg: string, extra?: Record<string, unknown>) => {
				if (streamClosed) return;
				try {
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify({ message: msg, ...extra })}\n\n`)
					);
				} catch {
					streamClosed = true;
				}
			};

			try {
				const db = getDb();
				const accessToken = await resolveValidTeslaAccessToken(
					db,
					userId,
					email,
					cookieAccessToken
				);

				if (!accessToken) {
					sendEvent('No valid Tesla access token found. Connect your Tesla account first.');
					return;
				}

				const userSites = await db
					.select()
					.from(userEnergySitesTable)
					.where(eq(userEnergySitesTable.user_email, email));

				if (userSites.length === 0) {
					sendEvent('No configured energy sites found for this user.');
					return;
				}

				const timeZone = await resolveSiteTimezone(db, userId);
				const todayStr = formatDateInTimeZone(new Date(), timeZone);
				let totalCount = 0;

				for (const site of userSites) {
					if (streamClosed) break;
					const siteName = site.site_name || site.site_id;
					sendEvent(`Beginning period=day sync for ${siteName} (${timeZone})...`);

					let daysToSync: string[] = [];
					let nextCursor: string | null = null;

					if (type === 'range') {
						const startDay = isValidIsoDate(start) ? start : null;
						const endDay = isValidIsoDate(end) ? end : null;
						if (!startDay || !endDay || startDay > endDay) {
							sendEvent('Invalid start or end dates for range sync.');
							continue;
						}
						const resumeStart = isValidIsoDate(cursor) && cursor >= startDay ? cursor : startDay;
						const allDays = enumerateDaysInclusive(resumeStart, endDay);
						if (allDays.length > MAX_DAYS_PER_INVOCATION) {
							daysToSync = allDays.slice(0, MAX_DAYS_PER_INVOCATION);
							nextCursor = allDays[MAX_DAYS_PER_INVOCATION];
						} else {
							daysToSync = allDays;
						}
					} else if (type === 'all') {
						const startCursor = isValidIsoDate(cursor) ? cursor : todayStr;
						for (let i = 0; i < MAX_DAYS_PER_INVOCATION; i++) {
							daysToSync.push(shiftIsoDate(startCursor, -i));
						}
						nextCursor = shiftIsoDate(startCursor, -MAX_DAYS_PER_INVOCATION);
					} else {
						const result = await db
							.select({ max_timestamp: sql<string | null>`MAX(${energyTable.timestamp})` })
							.from(energyTable)
							.where(eq(energyTable.site_id, site.site_id));

						const maxTs = result[0]?.max_timestamp;
						const inferredStart = maxTs
							? formatDateInTimeZone(new Date(maxTs), timeZone)
							: shiftIsoDate(todayStr, -7);
						const earliestAllowed = shiftIsoDate(todayStr, -(MAX_DAYS_PER_INVOCATION - 1));
						const boundedStart = inferredStart < earliestAllowed ? earliestAllowed : inferredStart;
						daysToSync = enumerateDaysInclusive(boundedStart, todayStr);
					}

					let emptyStreak = 0;
					for (const dayStr of daysToSync) {
						if (streamClosed) break;
						const res = await fetchAndUpsertTeslaDay(
							db,
							audience,
							accessToken,
							site,
							dayStr,
							timeZone,
							sendEvent,
							abortController.signal
						);
						if (res.success && res.count > 0) {
							totalCount += res.count;
							emptyStreak = 0;
						} else if (type === 'all') {
							emptyStreak++;
							if (emptyStreak >= 30) {
								nextCursor = null;
								break;
							}
						}
					}

					if (nextCursor) {
						sendEvent(
							`Batch limit reached (${MAX_DAYS_PER_INVOCATION} days). Resume from cursor: ${nextCursor}`,
							{ nextCursor }
						);
					}
				}

				sendEvent(`FINISHED: Sync complete. Total 5-min records updated: ${totalCount}`);
			} catch (err: unknown) {
				sendEvent(`CRITICAL ERROR: ${err instanceof Error ? err.message : String(err)}`);
			} finally {
				if (!streamClosed) {
					streamClosed = true;
					try {
						controller.close();
					} catch {
						/* ignore already closed stream */
					}
				}
			}
		},
		cancel() {
			streamClosed = true;
			abortController.abort();
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive'
		}
	});
};
