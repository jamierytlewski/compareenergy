import {
	getUnifiedComparison,
	type ComparisonSiteConfig,
	type UnifiedDailyComparison
} from './comparisonEngine';
import type { AppDb } from './db';
import { formatDateInTimeZone } from './timezone';

export function isCalendarDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T12:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function defaultYearOverYearWindow(timezone: string, now = new Date()) {
	const today = formatDateInTimeZone(now, timezone);
	const yesterday = new Date(`${today}T12:00:00Z`);
	yesterday.setUTCDate(yesterday.getUTCDate() - 1);
	const end = yesterday.toISOString().slice(0, 10);
	return { start: `${end.slice(0, 7)}-01`, end };
}

export function isYearOverYearWindow(start: string, end: string): boolean {
	return (
		isCalendarDate(start) &&
		isCalendarDate(end) &&
		start <= end &&
		Number(end.slice(0, 4)) - Number(start.slice(0, 4)) <= 1 &&
		end < shiftYear(start, 1) &&
		(Date.parse(end) - Date.parse(start)) / 86_400_000 < 366
	);
}

function shiftYear(date: string, offset: number): string {
	const year = Number(date.slice(0, 4)) + offset;
	const candidate = `${year}${date.slice(4)}`;
	// February 29 maps to February 28 in non-leap years, never to March 1.
	return isCalendarDate(candidate) ? candidate : `${year}-02-28`;
}

export const yearOverYearMetrics = [
	{ key: 'enphase', label: 'Solar · Enphase', unit: 'kWh' },
	{ key: 'teslaSolar', label: 'Solar · Tesla', unit: 'kWh' },
	{ key: 'home', label: 'Home usage', unit: 'kWh' },
	{ key: 'utilityImport', label: 'Grid import · UtilityAPI', unit: 'kWh' },
	{ key: 'utilityExport', label: 'Grid export · UtilityAPI', unit: 'kWh' },
	{ key: 'teslaImport', label: 'Grid import · Tesla', unit: 'kWh' },
	{ key: 'teslaExport', label: 'Grid export · Tesla', unit: 'kWh' },
	{ key: 'hvac', label: 'HVAC · Ecobee (estimated)', unit: 'kWh' },
	{ key: 'runtime', label: 'HVAC runtime · Ecobee', unit: 'hours' },
	{ key: 'temperature', label: 'Outdoor temperature · Ecobee', unit: '°F' },
	{ key: 'hdd', label: 'Heating degree days · base 65°F', unit: '°F-days' },
	{ key: 'cdd', label: 'Cooling degree days · base 65°F', unit: '°F-days' }
] as const;

export type YearOverYearMetric = (typeof yearOverYearMetrics)[number]['key'];

export function alignYearOverYearDays(start: string, end: string, daily: UnifiedDailyComparison[]) {
	const byDate = new Map(daily.map((day) => [day.date.slice(4), day]));
	const days = [];
	const cursor = new Date(`${start}T12:00:00Z`);
	while (cursor.toISOString().slice(0, 10) <= end) {
		const date = cursor.toISOString().slice(0, 10);
		const day = byDate.get(date.slice(4));
		days.push({
			date,
			actualDate: day?.date ?? null,
			values: yearOverYearMetrics.map((metric) => (day ? metricValue(day, metric.key) : null))
		});
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}
	return days;
}

function metricValue(day: UnifiedDailyComparison, key: YearOverYearMetric): number | null {
	switch (key) {
		case 'enphase':
			return day.hasEnphase ? day.enphaseSolarKwh : null;
		case 'teslaSolar':
			return day.hasTesla ? day.teslaSolarKwh : null;
		case 'home':
			return day.homeLoadSource !== 'none' ? day.homeLoadKwh : null;
		case 'utilityImport':
			return day.hasUtilityApi ? day.utilityFwdKwh : null;
		case 'utilityExport':
			return day.hasUtilityApi ? day.utilityRevKwh : null;
		case 'teslaImport':
			return day.hasTesla ? day.teslaGridImportKwh : null;
		case 'teslaExport':
			return day.hasTesla ? day.teslaGridExportKwh : null;
		case 'hvac':
			return day.hasEcobeeEnergy ? day.ecobeeHvacKwh : null;
		case 'runtime':
			return day.hasEcobee ? day.hvacRuntimeMinutes / 60 : null;
		case 'temperature':
			return day.avgOutdoorTempF;
		case 'hdd':
			return day.avgOutdoorTempF === null ? null : Math.max(0, 65 - day.avgOutdoorTempF);
		case 'cdd':
			return day.avgOutdoorTempF === null ? null : Math.max(0, day.avgOutdoorTempF - 65);
	}
}

function aggregate(values: number[], key: YearOverYearMetric): number | null {
	if (!values.length) return null;
	const total = values.reduce((sum, value) => sum + value, 0);
	return total / (key === 'temperature' ? values.length : 1);
}

export function summarizeYearOverYear(
	daily: UnifiedDailyComparison[],
	reference: UnifiedDailyComparison[]
) {
	const referenceByDate = new Map(reference.map((day) => [day.date.slice(4), day]));
	return yearOverYearMetrics.map((metric) => {
		const values: number[] = [];
		const shared: number[] = [];
		const sharedReference: number[] = [];
		for (const day of daily) {
			const value = metricValue(day, metric.key);
			if (value === null) continue;
			values.push(value);
			const referenceDay = referenceByDate.get(day.date.slice(4));
			const referenceValue = referenceDay ? metricValue(referenceDay, metric.key) : null;
			// Keep measured and inferred home load separate in like-for-like comparisons.
			if (
				referenceValue !== null &&
				(metric.key !== 'home' || referenceDay?.homeLoadSource === day.homeLoadSource)
			) {
				shared.push(value);
				sharedReference.push(referenceValue);
			}
		}
		const sharedValue = aggregate(shared, metric.key);
		const referenceValue = aggregate(sharedReference, metric.key);
		const delta =
			sharedValue === null || referenceValue === null ? null : referenceValue - sharedValue;
		return {
			...metric,
			value: aggregate(values, metric.key),
			days: values.length,
			sharedDays: shared.length,
			delta,
			// Temperature differences use degrees, not percentages on the Fahrenheit scale.
			changePct:
				metric.key !== 'temperature' && delta !== null && sharedValue !== null && sharedValue !== 0
					? (delta / sharedValue) * 100
					: null
		};
	});
}

export async function getYearOverYear(
	db: AppDb,
	site: ComparisonSiteConfig,
	start: string,
	end: string,
	years: number
) {
	if (
		!isYearOverYearWindow(start, end) ||
		!Number.isInteger(years) ||
		years < 2 ||
		years > 10 ||
		Number(start.slice(0, 4)) < years
	) {
		throw new Error('Invalid year-over-year comparison window');
	}
	const windows = [];
	const calendarDays = alignYearOverYearDays(start, end, []).map((day) => day.date);
	const calendarKeys = new Set(calendarDays.map((date) => date.slice(4)));
	// Bound interval reads to each selected window rather than loading all historical intervals.
	for (let offset = 0; offset < years; offset++) {
		const startDate = shiftYear(start, -offset);
		const endDate = shiftYear(end, -offset);
		const comparison = await getUnifiedComparison(db, {
			site,
			range: 'custom',
			startDate,
			endDate
		});
		windows.push({
			year: Number(endDate.slice(0, 4)),
			startDate,
			endDate,
			expectedDays: calendarDays.filter((date) =>
				isCalendarDate(`${Number(date.slice(0, 4)) - offset}${date.slice(4)}`)
			).length,
			daily: comparison.daily.filter((day) => calendarKeys.has(day.date.slice(4)))
		});
	}
	const reference = windows[0].daily;
	return windows.map((window) => ({
		...window,
		daily: alignYearOverYearDays(start, end, window.daily),
		metrics: summarizeYearOverYear(window.daily, reference)
	}));
}
