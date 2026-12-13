import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { batchUpsertEnphaseDailyProduction } from '../../../../db/enphase';
import { sitesTable } from '../../../../db/schema';
import {
	ENPHASE_ISO_DATE_RE,
	ENPHASE_MAX_DAYS_PER_CHUNK,
	EnphaseApiError,
	countInclusiveDays,
	getEnphaseEnergyLifetime,
	getEnphaseSummary,
	getValidEnphaseToken,
	parseEnphaseLifetimeRecords,
	resolveEnphaseOperationalDate,
	shiftIsoDate
} from '#lib/enphase.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { formatDateInTimeZone } from '#lib/server/timezone.ts';
import { isValidIsoDate } from '#lib/server/validation.ts';
import type { RequestHandler } from './$types';

interface BackfillRequestBody {
	mode?: 'discover' | 'lifetime' | 'chunk';
	startDate?: string;
	endDate?: string;
	operationalDate?: string | null;
	timeZone?: string | null;
}

export const POST: RequestHandler = async ({ request, locals }) => {
	const email = locals.user?.email;
	if (!email) {
		return json({ error: 'Authentication required' }, { status: 401 });
	}

	const body = (await request.json().catch(() => null)) as BackfillRequestBody | null;
	const mode =
		body?.mode === 'chunk' ? 'chunk' : body?.mode === 'discover' ? 'discover' : 'lifetime';

	const db = getDb();

	let timeZone = body?.timeZone?.trim() || '';
	if (!timeZone && locals.user?.id) {
		const siteRows = await db
			.select({ timezone: sitesTable.timezone })
			.from(sitesTable)
			.where(eq(sitesTable.user_id, locals.user.id))
			.limit(1);
		timeZone = siteRows[0]?.timezone || '';
	}
	if (!timeZone) {
		timeZone = 'America/Detroit';
	}

	const todayStr = formatDateInTimeZone(new Date(), timeZone);
	const yesterdayStr = shiftIsoDate(todayStr, -1);

	try {
		const { accessToken, systemId } = await getValidEnphaseToken(db, email);
		if (!systemId) {
			return json({ error: 'No Enphase system configured.' }, { status: 400 });
		}

		const fallbackOperationalDate =
			body?.operationalDate && ENPHASE_ISO_DATE_RE.test(body.operationalDate)
				? body.operationalDate
				: null;

		if (mode === 'discover') {
			const summary = await getEnphaseSummary(systemId, accessToken);
			const summaryFirstDate = resolveEnphaseOperationalDate(summary.operational_at, timeZone);
			if (summaryFirstDate) {
				return json({
					firstDate: summaryFirstDate,
					source: 'summary',
					syncedCount: 0,
					startDate: null,
					endDate: null
				});
			}

			const lifetimeData = await getEnphaseEnergyLifetime(systemId, accessToken);
			const parsed = parseEnphaseLifetimeRecords(lifetimeData);
			const upsertResult =
				parsed.records.length > 0
					? await batchUpsertEnphaseDailyProduction(db, String(systemId), parsed.records)
					: { count: 0 };

			const firstDate =
				resolveEnphaseOperationalDate(lifetimeData.meta?.operational_at, timeZone) ??
				parsed.startDate ??
				fallbackOperationalDate;

			return json({
				firstDate,
				source: 'lifetime',
				syncedCount: upsertResult.count,
				startDate: parsed.startDate,
				endDate: parsed.endDate
			});
		}

		if (mode === 'lifetime') {
			const lifetimeData = await getEnphaseEnergyLifetime(systemId, accessToken);
			const parsed = parseEnphaseLifetimeRecords(lifetimeData);
			const upsertResult =
				parsed.records.length > 0
					? await batchUpsertEnphaseDailyProduction(db, String(systemId), parsed.records)
					: { count: 0 };

			const resolvedOperationalDate =
				resolveEnphaseOperationalDate(lifetimeData.meta?.operational_at, timeZone) ??
				fallbackOperationalDate;

			let nextEndDate: string | null = null;
			let hasMore = false;
			if (
				resolvedOperationalDate &&
				parsed.startDate &&
				parsed.startDate > resolvedOperationalDate
			) {
				nextEndDate = shiftIsoDate(parsed.startDate, -1);
				hasMore = nextEndDate >= resolvedOperationalDate;
			}

			return json({
				syncedCount: upsertResult.count,
				startDate: parsed.startDate,
				endDate: parsed.endDate,
				operationalDate: resolvedOperationalDate,
				hasMore,
				nextEndDate
			});
		}

		const startDate = body?.startDate?.trim() ?? '';
		const endDate = body?.endDate?.trim() ?? '';
		if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
			return json({ error: 'Invalid date range.' }, { status: 400 });
		}

		const spanDays = countInclusiveDays(startDate, endDate);
		if (!Number.isFinite(spanDays) || spanDays < 1 || spanDays > ENPHASE_MAX_DAYS_PER_CHUNK) {
			return json({ error: `Chunk exceeds ${ENPHASE_MAX_DAYS_PER_CHUNK} days.` }, { status: 400 });
		}

		const effectiveEnd = endDate > todayStr ? todayStr : endDate;
		if (startDate > effectiveEnd) {
			return json({ error: 'Start date cannot be in the future.' }, { status: 400 });
		}

		let lifetimeData;
		try {
			lifetimeData = await getEnphaseEnergyLifetime(systemId, accessToken, startDate, effectiveEnd);
		} catch (err) {
			if (
				err instanceof EnphaseApiError &&
				err.status === 422 &&
				effectiveEnd === todayStr &&
				startDate <= yesterdayStr
			) {
				lifetimeData = await getEnphaseEnergyLifetime(
					systemId,
					accessToken,
					startDate,
					yesterdayStr
				);
			} else {
				throw err;
			}
		}

		const parsed = parseEnphaseLifetimeRecords(lifetimeData);
		const upsertResult =
			parsed.records.length > 0
				? await batchUpsertEnphaseDailyProduction(db, String(systemId), parsed.records)
				: { count: 0 };

		const resolvedOperationalDate =
			resolveEnphaseOperationalDate(lifetimeData.meta?.operational_at, timeZone) ??
			fallbackOperationalDate;

		return json({
			syncedCount: upsertResult.count,
			startDate: parsed.startDate,
			endDate: parsed.endDate,
			operationalDate: resolvedOperationalDate
		});
	} catch (err) {
		if (err instanceof EnphaseApiError) {
			logError('enphase_backfill_api_error', { status: err.status }, err);
			const status = err.status === 429 ? 429 : err.status === 422 ? 422 : 502;
			return json(
				{
					error: `Enphase API error (${err.status}).`,
					status: err.status,
					retryAfterSeconds: err.retryAfterSeconds
				},
				{ status }
			);
		}
		logError('enphase_backfill_failed', undefined, err);
		return json({ error: 'Enphase backfill failed.' }, { status: 500 });
	}
};
