import { fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import {
	batchUpsertEnphaseDailyProduction,
	getEnphaseCoverageStats,
	getEnphaseToken,
	saveEnphaseToken,
	updateEnphaseSystem,
	type EnphaseCoverageStats
} from '../../db/enphase';
import { enphaseTokensTable, providerConnectionsTable, sitesTable } from '../../db/schema';
import {
	ENPHASE_ISO_DATE_RE,
	ENPHASE_MAX_DAYS_PER_CHUNK,
	EnphaseApiError,
	buildEnphaseDateChunks,
	exchangeEnphaseCode,
	getEnphaseAuthUrl,
	getEnphaseEnergyLifetime,
	getEnphaseSummary,
	getEnphaseSystems,
	getValidEnphaseToken,
	parseEnphaseLifetimeRecords,
	resolveEnphaseOperationalDate,
	resolveRedirectUri,
	shiftIsoDate,
	syncEnphaseHourly,
	type EnphaseSystem
} from '#lib/enphase.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import { formatDateInTimeZone } from '#lib/server/timezone.ts';
import type { Actions, PageServerLoad } from './$types';

const MAX_CUSTOM_BACKFILL_DAYS = 730;

function parseValidIsoDateMs(value: string): number | null {
	if (!ENPHASE_ISO_DATE_RE.test(value)) return null;
	const d = new Date(`${value}T00:00:00.000Z`);
	if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
		return null;
	}
	return d.getTime();
}

function getFormString(formData: FormData, key: string): string {
	const value = formData.get(key);
	return typeof value === 'string' ? value.trim() : '';
}

export const load: PageServerLoad = async ({ url, request, locals }) => {
	const email = locals.user?.email;
	if (!email) {
		redirect(303, '/login?redirect=/enphase');
	}

	const error = url.searchParams.get('error');
	const connectedParam = url.searchParams.get('connected') === 'true';

	const redirectUri = resolveRedirectUri(url, request);
	const authUrl = getEnphaseAuthUrl(redirectUri);

	const db = getDb();
	const tokenRecord = await getEnphaseToken(db, email);

	let availableSystems: EnphaseSystem[] = [];
	let isConnected = false;

	if (tokenRecord?.access_token) {
		isConnected = true;
		try {
			const { accessToken } = await getValidEnphaseToken(db, email);
			const systemsRes = await getEnphaseSystems(accessToken);
			availableSystems = systemsRes.systems || [];

			if (!tokenRecord.system_id && availableSystems.length > 0) {
				const first = availableSystems[0];
				await updateEnphaseSystem(
					db,
					tokenRecord.id,
					String(first.system_id),
					first.name || first.public_name
				);
				tokenRecord.system_id = String(first.system_id);
				tokenRecord.system_name = first.name || first.public_name || null;
			}
		} catch (e) {
			logError('enphase_systems_load_failed', undefined, e);
		}
	}

	const activeSystem =
		availableSystems.find((s) => String(s.system_id) === tokenRecord?.system_id) ??
		availableSystems[0] ??
		null;

	let siteTimeZone = activeSystem?.timezone?.trim() || '';
	if (!siteTimeZone && locals.user?.id) {
		const siteRows = await db
			.select({ timezone: sitesTable.timezone })
			.from(sitesTable)
			.where(eq(sitesTable.user_id, locals.user.id))
			.limit(1);
		siteTimeZone = siteRows[0]?.timezone?.trim() || '';
	}
	if (!siteTimeZone) {
		siteTimeZone = 'America/Detroit';
	}

	const operationalDate = resolveEnphaseOperationalDate(activeSystem?.operational_at, siteTimeZone);
	const todayDate = formatDateInTimeZone(new Date(), siteTimeZone);
	const yesterdayDate = shiftIsoDate(todayDate, -1);

	let coverage: EnphaseCoverageStats | null = null;
	if (tokenRecord?.system_id) {
		coverage = await getEnphaseCoverageStats(db, tokenRecord.system_id);
	}

	return {
		isConnected,
		tokenRecord: tokenRecord
			? {
					id: tokenRecord.id,
					system_id: tokenRecord.system_id,
					system_name: tokenRecord.system_name,
					last_sync_at: tokenRecord.last_sync_at,
					updated_at: tokenRecord.updated_at
				}
			: null,
		availableSystems,
		coverage,
		operationalDate,
		siteTimeZone,
		todayDate,
		yesterdayDate,
		authUrl,
		redirectUri,
		defaultEnphaseRedirectUri: 'https://api.enphaseenergy.com/oauth/redirect_uri',
		error,
		connected: connectedParam
	};
};

export const actions: Actions = {
	select_system: async ({ request, url, cookies, locals }) => {
		const email = locals.user?.email;
		if (!email) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const systemId = getFormString(formData, 'system_id');
		let systemName: string;

		if (!systemId) return fail(400, { error: 'Missing system_id' });

		const db = getDb();
		const tokenRecord = await getEnphaseToken(db, email);

		if (!tokenRecord) return fail(404, { error: 'No Enphase account connected' });

		try {
			const { accessToken } = await getValidEnphaseToken(db, email);
			const systemsRes = await getEnphaseSystems(accessToken);
			const match = systemsRes.systems?.find((s) => String(s.system_id) === systemId);
			if (!match) {
				return fail(403, {
					error: 'The selected Enphase system is not authorized for your account.'
				});
			}
			systemName = match.name || match.public_name || '';
		} catch (err) {
			logWarn('enphase_system_verification_failed', { userId: locals.user?.id }, err);
			return fail(502, { error: 'Could not verify Enphase system ownership. Please try again.' });
		}

		await updateEnphaseSystem(db, tokenRecord.id, systemId, systemName || undefined);
		cookies.set('enphase_system_id', systemId, {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: url.protocol === 'https:'
		});

		return { success: true, message: `Active system updated to ${systemName || systemId}` };
	},

	manual_code: async ({ request, url, cookies, locals }) => {
		const email = locals.user?.email;
		if (!email) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		let code = getFormString(formData, 'code');
		let customRedirect = getFormString(formData, 'redirect_uri');

		if (!code) {
			return fail(400, { error: 'Please enter the authorization code or paste the redirect URL' });
		}

		if (code.includes('code=')) {
			try {
				const parsedUrl = new URL(code.startsWith('http') ? code : `https://${code}`);
				const extractedCode = parsedUrl.searchParams.get('code');
				if (extractedCode) {
					code = extractedCode;
					if (!customRedirect) {
						customRedirect = `${parsedUrl.origin}${parsedUrl.pathname}`;
					}
				}
			} catch {
				const match = code.match(/[?&]code=([^&]+)/);
				if (match) {
					try {
						code = decodeURIComponent(match[1]);
					} catch {
						return fail(400, { error: 'Malformed authorization code URL.' });
					}
				}
			}
		}

		if (!customRedirect) {
			customRedirect = 'https://api.enphaseenergy.com/oauth/redirect_uri';
		}

		try {
			const tokenData = await exchangeEnphaseCode(code.trim(), customRedirect.trim());
			const expiresAt = Math.floor(Date.now() / 1000) + (tokenData.expires_in || 86400);

			let primarySystemId: string | null = null;
			let primarySystemName: string | null = null;

			try {
				const systemsResponse = await getEnphaseSystems(tokenData.access_token);
				if (systemsResponse.systems && systemsResponse.systems.length > 0) {
					primarySystemId = String(systemsResponse.systems[0].system_id);
					primarySystemName =
						systemsResponse.systems[0].name ||
						systemsResponse.systems[0].public_name ||
						`System ${primarySystemId}`;
				}
			} catch (sysErr) {
				logWarn('enphase_systems_autofetch_failed', { source: 'manual_code' }, sysErr);
			}

			const db = getDb();
			await saveEnphaseToken(db, {
				user_email: email,
				system_id: primarySystemId,
				system_name: primarySystemName,
				access_token: tokenData.access_token,
				refresh_token: tokenData.refresh_token,
				expires_at: expiresAt
			});

			if (primarySystemId) {
				cookies.set('enphase_system_id', primarySystemId, {
					path: '/',
					httpOnly: true,
					sameSite: 'lax',
					secure: url.protocol === 'https:'
				});
			}

			return { success: true, message: 'Enphase account successfully connected!' };
		} catch (err: any) {
			logError('enphase_manual_code_exchange_failed', undefined, err);
			return fail(400, { error: err.message || 'Failed to exchange authorization code' });
		}
	},

	manual_tokens: async ({ request, locals }) => {
		const email = locals.user?.email;
		if (!email) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const accessToken = getFormString(formData, 'access_token');
		const refreshToken = getFormString(formData, 'refresh_token');

		if (!accessToken || !refreshToken) {
			return fail(400, { error: 'Both access token and refresh token are required' });
		}

		try {
			const systemsResponse = await getEnphaseSystems(accessToken.trim());
			let primarySystemId: string | null = null;
			let primarySystemName: string | null = null;

			if (systemsResponse.systems && systemsResponse.systems.length > 0) {
				primarySystemId = String(systemsResponse.systems[0].system_id);
				primarySystemName =
					systemsResponse.systems[0].name ||
					systemsResponse.systems[0].public_name ||
					`System ${primarySystemId}`;
			}

			const db = getDb();
			await saveEnphaseToken(db, {
				user_email: email,
				system_id: primarySystemId,
				system_name: primarySystemName,
				access_token: accessToken.trim(),
				refresh_token: refreshToken.trim(),
				expires_at: Math.floor(Date.now() / 1000) + 86400
			});

			return { success: true, message: 'Enphase tokens saved and verified!' };
		} catch (err: any) {
			return fail(400, { error: `Verification failed: ${err.message}` });
		}
	},

	sync_today: async ({ locals }) => {
		const email = locals.user?.email;
		if (!email) return fail(401, { error: 'Authentication required' });

		const db = getDb();
		const res = await syncEnphaseHourly(db, email, true);
		if (!res.synced) {
			return fail(400, { error: res.error || 'Failed to sync today from Enphase' });
		}

		const kwh = res.energyTodayWh !== undefined ? (res.energyTodayWh / 1000).toFixed(2) : '0';
		return {
			success: true,
			message: `Successfully synced today's solar production from Enphase: ${kwh} kWh (Power: ${res.currentPowerW ?? 0} W)`
		};
	},

	backfill: async ({ request, locals }) => {
		const email = locals.user?.email;
		if (!email) return fail(401, { error: 'Authentication required' });

		const formData = await request.formData();
		const rawDays = getFormString(formData, 'days') || 'all';
		const customStart = getFormString(formData, 'start_date');
		const customEnd = getFormString(formData, 'end_date');

		const db = getDb();

		let siteTimeZone = 'America/Detroit';
		if (locals.user?.id) {
			const siteRows = await db
				.select({ timezone: sitesTable.timezone })
				.from(sitesTable)
				.where(eq(sitesTable.user_id, locals.user.id))
				.limit(1);
			if (siteRows[0]?.timezone) {
				siteTimeZone = siteRows[0].timezone;
			}
		}

		try {
			const { accessToken, systemId } = await getValidEnphaseToken(db, email);
			if (!systemId) return fail(400, { error: 'No Enphase system configured' });

			const todayStr = formatDateInTimeZone(new Date(), siteTimeZone);
			const yesterdayStr = shiftIsoDate(todayStr, -1);
			let totalDays = 0;
			let apiCalls = 0;
			const span: { minStart: string | null; maxEnd: string | null } = {
				minStart: null,
				maxEnd: null
			};

			const recordSpan = (startDate: string | null, endDate: string | null) => {
				if (startDate && (!span.minStart || startDate < span.minStart)) span.minStart = startDate;
				if (endDate && (!span.maxEnd || endDate > span.maxEnd)) span.maxEnd = endDate;
			};

			const syncChunk = async (chunkStart: string, chunkEnd: string) => {
				const effectiveEnd = chunkEnd > todayStr ? todayStr : chunkEnd;
				if (chunkStart > effectiveEnd) return;
				apiCalls += 1;
				let payload;
				try {
					payload = await getEnphaseEnergyLifetime(systemId, accessToken, chunkStart, effectiveEnd);
				} catch (err) {
					if (
						err instanceof EnphaseApiError &&
						err.status === 422 &&
						effectiveEnd === todayStr &&
						chunkStart <= yesterdayStr
					) {
						apiCalls += 1;
						payload = await getEnphaseEnergyLifetime(
							systemId,
							accessToken,
							chunkStart,
							yesterdayStr
						);
					} else {
						throw err;
					}
				}
				const parsed = parseEnphaseLifetimeRecords(payload);
				if (parsed.records.length > 0) {
					const res = await batchUpsertEnphaseDailyProduction(db, String(systemId), parsed.records);
					totalDays += res.count;
					recordSpan(parsed.startDate, parsed.endDate);
				}
			};

			if (rawDays === 'all') {
				apiCalls += 1;
				const summary = await getEnphaseSummary(systemId, accessToken);
				const summaryFirstDate = resolveEnphaseOperationalDate(
					summary.operational_at,
					siteTimeZone
				);

				if (summaryFirstDate) {
					const chunks = buildEnphaseDateChunks(
						summaryFirstDate,
						todayStr,
						ENPHASE_MAX_DAYS_PER_CHUNK
					);
					for (const chunk of chunks) {
						await syncChunk(chunk.startDate, chunk.endDate);
					}
				} else {
					apiCalls += 1;
					const lifetimeData = await getEnphaseEnergyLifetime(systemId, accessToken);
					const parsed = parseEnphaseLifetimeRecords(lifetimeData);
					if (parsed.records.length > 0) {
						const res = await batchUpsertEnphaseDailyProduction(
							db,
							String(systemId),
							parsed.records
						);
						totalDays += res.count;
						recordSpan(parsed.startDate, parsed.endDate);
					}

					const operationalDate = resolveEnphaseOperationalDate(
						lifetimeData.meta?.operational_at,
						siteTimeZone
					);
					if (operationalDate && parsed.startDate && parsed.startDate > operationalDate) {
						const remainingEnd = shiftIsoDate(parsed.startDate, -1);
						const remainingChunks = buildEnphaseDateChunks(
							operationalDate,
							remainingEnd,
							ENPHASE_MAX_DAYS_PER_CHUNK
						);
						for (const chunk of remainingChunks) {
							await syncChunk(chunk.startDate, chunk.endDate);
						}
					}
				}
			} else {
				let startDateStr: string;
				let endDateStr: string;

				if (rawDays === 'latest') {
					const coverage = await getEnphaseCoverageStats(db, String(systemId));
					startDateStr = coverage.latestDate ?? shiftIsoDate(todayStr, -30);
					endDateStr = todayStr;
				} else if (rawDays === 'custom') {
					const startMs = parseValidIsoDateMs(customStart);
					const endMs = parseValidIsoDateMs(customEnd);
					if (startMs === null || endMs === null || customStart > customEnd) {
						return fail(400, { error: 'Please provide a valid custom start and end date.' });
					}
					const spanDays = Math.floor((endMs - startMs) / 86_400_000) + 1;
					if (spanDays > MAX_CUSTOM_BACKFILL_DAYS) {
						return fail(400, {
							error: `Custom backfill range cannot exceed ${MAX_CUSTOM_BACKFILL_DAYS} days.`
						});
					}
					startDateStr = customStart;
					endDateStr = customEnd > todayStr ? todayStr : customEnd;
				} else {
					const days = parseInt(rawDays, 10);
					if (!Number.isFinite(days) || days < 1 || days > 3650) {
						return fail(400, { error: 'Days must be an integer between 1 and 3650' });
					}
					endDateStr = todayStr;
					startDateStr = shiftIsoDate(endDateStr, -(days - 1));
				}

				const chunks = buildEnphaseDateChunks(startDateStr, endDateStr, ENPHASE_MAX_DAYS_PER_CHUNK);
				for (const chunk of chunks) {
					await syncChunk(chunk.startDate, chunk.endDate);
				}
			}

			if (totalDays === 0) {
				return { success: true, message: 'No historical production data returned.' };
			}

			const spanText = span.minStart && span.maxEnd ? ` (${span.minStart} → ${span.maxEnd})` : '';
			return {
				success: true,
				message: `Backfilled ${totalDays} days of daily solar production${spanText} in ${apiCalls} API ${apiCalls === 1 ? 'call' : 'calls'}.`
			};
		} catch (err: any) {
			logError('enphase_backfill_failed', undefined, err);
			return fail(500, { error: err.message || 'Failed to backfill historical data' });
		}
	},

	disconnect: async ({ cookies, locals }) => {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email || !userId) return fail(401, { error: 'Authentication required' });

		const db = getDb();
		await db.delete(enphaseTokensTable).where(eq(enphaseTokensTable.user_email, email));
		await db
			.delete(providerConnectionsTable)
			.where(
				and(
					eq(providerConnectionsTable.user_id, userId),
					eq(providerConnectionsTable.provider, 'enphase')
				)
			);
		await db
			.update(sitesTable)
			.set({ enphase_system_id: null, updated_at: new Date().toISOString() })
			.where(eq(sitesTable.user_id, userId));

		cookies.delete('enphase_access_token', { path: '/' });
		cookies.delete('enphase_refresh_token', { path: '/' });
		cookies.delete('enphase_system_id', { path: '/' });

		return { success: true, message: 'Enphase account disconnected.' };
	}
};
