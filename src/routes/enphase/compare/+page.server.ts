import { redirect } from '@sveltejs/kit';
import { and, eq, gte, lt, lte } from 'drizzle-orm';
import { getEnphaseToken } from '../../../db/enphase';
import {
	enphaseEnergyTable,
	enphaseProductionIntervalsTable,
	energyTable,
	sitesTable,
	userEnergySitesTable
} from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import {
	aggregateSolarHours,
	compareSolarMonth,
	compareSolarHalfHours
} from '#lib/server/solarIntervals.ts';
import { formatDateInTimeZone, toSiteLocalDate } from '#lib/server/timezone.ts';
import type { PageServerLoad } from './$types';

export interface DailySolarComparison {
	date: string;
	enphaseKwh: number;
	teslaKwh: number;
	diffKwh: number;
	pctDiff: number;
	hasEnphase: boolean;
	hasTesla: boolean;
}

export const load: PageServerLoad = async ({ url, locals }) => {
	const email = locals.user?.email;
	if (!email) {
		redirect(303, '/login?redirect=/enphase/compare');
	}

	const rawRange = url.searchParams.get('range');
	const VALID_RANGES = new Set(['7d', '30d', '90d', 'year', 'all']);
	const range = rawRange && VALID_RANGES.has(rawRange) ? rawRange : '30d';
	const db = getDb();

	const enphaseToken = await getEnphaseToken(db, email);
	const enphaseSystemId = enphaseToken?.system_id;

	const userSites = await db
		.select()
		.from(userEnergySitesTable)
		.where(eq(userEnergySitesTable.user_email, email));

	const teslaSiteId = userSites.length > 0 ? userSites[0].site_id : null;
	const teslaSiteName = userSites.length > 0 ? userSites[0].site_name : 'Tesla Site';

	if (!enphaseSystemId && !teslaSiteId) {
		return {
			error: 'Neither Enphase nor Tesla solar site is configured yet.',
			enphaseSystemId: null,
			enphaseSystemName: 'Enphase Microinverters',
			teslaSiteId: null,
			teslaSiteName: 'Tesla Site',
			comparisons: [] as DailySolarComparison[],
			intervalDate: null,
			intervals: [],
			hourly: [],
			profile: 'day' as const,
			profileMonth: null,
			timezone: 'America/Detroit',
			summary: null,
			range
		};
	}

	const userId = locals.user?.id;
	const siteRows = userId
		? await db.select().from(sitesTable).where(eq(sitesTable.user_id, userId)).limit(1)
		: [];
	const timezone = siteRows[0]?.timezone || 'America/Detroit';

	const now = new Date();
	const endStr = formatDateInTimeZone(now, timezone);
	const requestedDate = url.searchParams.get('date');
	const parsedDate =
		requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
			? new Date(`${requestedDate}T00:00:00.000Z`)
			: null;
	const intervalDate =
		parsedDate &&
		!Number.isNaN(parsedDate.getTime()) &&
		parsedDate.toISOString().slice(0, 10) === requestedDate
			? requestedDate!
			: endStr;
	const profile = url.searchParams.get('profile') === 'month' ? 'month' : 'day';
	const requestedMonth = url.searchParams.get('month');
	const monthMatch = requestedMonth?.match(/^(\d{4})-(\d{2})$/);
	const monthYear = monthMatch ? Number(monthMatch[1]) : 0;
	const parsedMonth =
		monthMatch && monthYear >= 2000 && monthYear <= 2100
			? new Date(`${requestedMonth}-01T00:00:00.000Z`)
			: null;
	const profileMonth =
		parsedMonth &&
		!Number.isNaN(parsedMonth.getTime()) &&
		parsedMonth.toISOString().slice(0, 7) === requestedMonth
			? requestedMonth!
			: intervalDate.slice(0, 7);
	let startStr: string | null = null;

	const shiftDays = (dateStr: string, delta: number) => {
		const d = new Date(`${dateStr}T12:00:00.000Z`);
		d.setUTCDate(d.getUTCDate() + delta);
		return d.toISOString().slice(0, 10);
	};

	const monthStart = `${profileMonth}-01`;
	const nextMonthDate = new Date(`${monthStart}T12:00:00.000Z`);
	nextMonthDate.setUTCMonth(nextMonthDate.getUTCMonth() + 1);
	const nextMonth = nextMonthDate.toISOString().slice(0, 10);
	const paddedStart = shiftDays(profile === 'month' ? monthStart : intervalDate, -1);
	const paddedEnd = shiftDays(
		profile === 'month' ? nextMonth : intervalDate,
		profile === 'month' ? 1 : 2
	);
	const intervalStart = Date.parse(`${paddedStart}T00:00:00Z`) / 1000;
	const intervalEnd = Date.parse(`${paddedEnd}T00:00:00Z`) / 1000;
	const [enphaseIntervals, teslaIntervals] = await Promise.all([
		enphaseSystemId
			? db
					.select({
						end_at: enphaseProductionIntervalsTable.end_at,
						production_wh: enphaseProductionIntervalsTable.production_wh,
						devices_reporting: enphaseProductionIntervalsTable.devices_reporting
					})
					.from(enphaseProductionIntervalsTable)
					.where(
						and(
							eq(enphaseProductionIntervalsTable.system_id, enphaseSystemId),
							gte(enphaseProductionIntervalsTable.end_at, intervalStart),
							lt(enphaseProductionIntervalsTable.end_at, intervalEnd)
						)
					)
			: [],
		teslaSiteId
			? db
					.select({
						timestamp: energyTable.timestamp,
						solar_energy_exported: energyTable.solar_energy_exported
					})
					.from(energyTable)
					.where(
						and(
							eq(energyTable.site_id, teslaSiteId),
							gte(energyTable.timestamp, paddedStart),
							lt(energyTable.timestamp, paddedEnd)
						)
					)
			: []
	]);
	let intervals: ReturnType<typeof compareSolarHalfHours> = [];
	let hourly: ReturnType<typeof aggregateSolarHours>;
	if (profile === 'month') {
		hourly = compareSolarMonth(enphaseIntervals, teslaIntervals, profileMonth, timezone);
	} else {
		intervals = compareSolarHalfHours(enphaseIntervals, teslaIntervals, intervalDate, timezone);
		hourly = aggregateSolarHours(intervals, intervalDate, timezone);
	}

	if (range === '7d') {
		startStr = shiftDays(endStr, -7);
	} else if (range === '30d') {
		startStr = shiftDays(endStr, -30);
	} else if (range === '90d') {
		startStr = shiftDays(endStr, -90);
	} else if (range === 'year') {
		startStr = `${endStr.slice(0, 4)}-01-01`;
	} else if (range === 'all') {
		// Cap 'all' daily aggregation window to 730 days to keep Worker memory bounded
		startStr = shiftDays(endStr, -730);
	}

	const enphaseByDate = new Map<string, number>();
	if (enphaseSystemId) {
		const enphaseRows = startStr
			? await db
					.select()
					.from(enphaseEnergyTable)
					.where(
						and(
							eq(enphaseEnergyTable.system_id, enphaseSystemId),
							gte(enphaseEnergyTable.date, startStr),
							lte(enphaseEnergyTable.date, endStr)
						)
					)
			: await db
					.select()
					.from(enphaseEnergyTable)
					.where(eq(enphaseEnergyTable.system_id, enphaseSystemId));

		for (const row of enphaseRows) {
			enphaseByDate.set(row.date, row.production_wh / 1000);
		}
	}

	const teslaByDate = new Map<string, number>();
	if (teslaSiteId) {
		const teslaRows = startStr
			? await db
					.select({
						timestamp: energyTable.timestamp,
						solar_energy_exported: energyTable.solar_energy_exported
					})
					.from(energyTable)
					.where(
						and(
							eq(energyTable.site_id, teslaSiteId),
							gte(energyTable.timestamp, shiftDays(startStr, -1)),
							lt(energyTable.timestamp, shiftDays(endStr, 2))
						)
					)
			: await db
					.select({
						timestamp: energyTable.timestamp,
						solar_energy_exported: energyTable.solar_energy_exported
					})
					.from(energyTable)
					.where(eq(energyTable.site_id, teslaSiteId));

		for (const row of teslaRows) {
			const localDate = toSiteLocalDate(row.timestamp, timezone);
			if (!localDate) continue;
			if (startStr && (localDate < startStr || localDate > endStr)) continue;
			teslaByDate.set(
				localDate,
				(teslaByDate.get(localDate) ?? 0) + (row.solar_energy_exported ?? 0) / 1000
			);
		}
	}

	const allDates = Array.from(new Set([...enphaseByDate.keys(), ...teslaByDate.keys()])).sort(
		(a, b) => b.localeCompare(a)
	);

	let totalEnphase = 0;
	let totalTesla = 0;
	let sharedDaysCount = 0;
	let totalSharedEnphase = 0;
	let totalSharedTesla = 0;

	const comparisons: DailySolarComparison[] = allDates.map((date) => {
		const hasEnphase = enphaseByDate.has(date);
		const hasTesla = teslaByDate.has(date);
		const enphaseKwh = enphaseByDate.get(date) ?? 0;
		const teslaKwh = teslaByDate.get(date) ?? 0;

		totalEnphase += enphaseKwh;
		totalTesla += teslaKwh;

		if (hasEnphase && hasTesla && teslaKwh > 0.05) {
			sharedDaysCount++;
			totalSharedEnphase += enphaseKwh;
			totalSharedTesla += teslaKwh;
		}

		const diffKwh = enphaseKwh - teslaKwh;
		const pctDiff = teslaKwh > 0 ? (diffKwh / teslaKwh) * 100 : 0;

		return {
			date,
			enphaseKwh: Number(enphaseKwh.toFixed(2)),
			teslaKwh: Number(teslaKwh.toFixed(2)),
			diffKwh: Number(diffKwh.toFixed(2)),
			pctDiff: Number(pctDiff.toFixed(1)),
			hasEnphase,
			hasTesla
		};
	});

	const sharedNetDiffKwh = totalSharedEnphase - totalSharedTesla;
	const sharedAveragePctDiff =
		totalSharedTesla > 0 ? (sharedNetDiffKwh / totalSharedTesla) * 100 : 0;

	return {
		range,
		intervalDate,
		intervals,
		hourly,
		profile,
		profileMonth,
		timezone,
		enphaseSystemId,
		enphaseSystemName: enphaseToken?.system_name || 'Enphase Microinverters',
		teslaSiteId,
		teslaSiteName,
		comparisons,
		summary: {
			totalEnphaseKwh: Number(totalEnphase.toFixed(1)),
			totalTeslaKwh: Number(totalTesla.toFixed(1)),
			totalDays: allDates.length,
			sharedDaysCount,
			totalSharedEnphase: Number(totalSharedEnphase.toFixed(1)),
			totalSharedTesla: Number(totalSharedTesla.toFixed(1)),
			sharedNetDiffKwh: Number(sharedNetDiffKwh.toFixed(1)),
			sharedAveragePctDiff: Number(sharedAveragePctDiff.toFixed(1)),
			enphaseHigher: sharedNetDiffKwh > 0
		}
	};
};
