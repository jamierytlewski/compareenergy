import { formatDateInTimeZone, toSiteLocalDate } from './timezone';

export interface SolarHalfHour {
	start: string;
	enphaseKwh: number | null;
	teslaKwh: number | null;
}

export interface SolarHour {
	start: string;
	enphaseKwh: number | null;
	teslaKwh: number | null;
	enphaseSamples?: number;
	teslaSamples?: number;
}

/**
 * Average complete observed hours by local time of day. A repeated DST hour is
 * counted twice because it represents two distinct hours of measurements.
 */
export function aggregateSolarMonth(
	intervals: SolarHalfHour[],
	month: string,
	timeZone: string
): SolarHour[] {
	const byStart = new Map(intervals.map((interval) => [Date.parse(interval.start), interval]));
	const clock = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
	const totals = Array.from({ length: 24 }, () => ({
		enphase: 0,
		tesla: 0,
		enphaseSamples: 0,
		teslaSamples: 0
	}));
	for (const [timestamp, first] of byStart) {
		const date = new Date(timestamp);
		if (!Number.isFinite(timestamp) || !formatDateInTimeZone(date, timeZone).startsWith(month))
			continue;
		const parts = clock.formatToParts(date);
		if (parts.find((part) => part.type === 'minute')?.value !== '00') continue;
		const hour = Number(parts.find((part) => part.type === 'hour')?.value);
		if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
		const second = byStart.get(timestamp + 1_800_000);
		if (!second) continue;
		const secondDate = new Date(timestamp + 1_800_000);
		if (formatDateInTimeZone(secondDate, timeZone) !== formatDateInTimeZone(date, timeZone))
			continue;
		const secondHour = Number(
			clock.formatToParts(secondDate).find((part) => part.type === 'hour')?.value
		);
		if (secondHour !== hour) continue;
		if (first.enphaseKwh !== null && second.enphaseKwh !== null) {
			totals[hour].enphase += first.enphaseKwh + second.enphaseKwh;
			totals[hour].enphaseSamples++;
		}
		if (first.teslaKwh !== null && second.teslaKwh !== null) {
			totals[hour].tesla += first.teslaKwh + second.teslaKwh;
			totals[hour].teslaSamples++;
		}
	}
	return totals.map((total, hour) => ({
		start: new Date(Date.UTC(2000, 0, 1, hour)).toISOString(),
		enphaseKwh: total.enphaseSamples ? total.enphase / total.enphaseSamples : null,
		teslaKwh: total.teslaSamples ? total.tesla / total.teslaSamples : null,
		enphaseSamples: total.enphaseSamples,
		teslaSamples: total.teslaSamples
	}));
}

/**
 * Build actual local-hour slots, including both repeated hours at the end of DST.
 * Never present an incomplete hour as a full hourly total.
 */
export function aggregateSolarHours(
	intervals: SolarHalfHour[],
	date: string,
	timeZone: string
): SolarHour[] {
	const byStart = new Map(intervals.map((interval) => [Date.parse(interval.start), interval]));
	const day = Date.parse(`${date}T00:00:00Z`);
	if (!Number.isFinite(day)) return [];
	const clock = new Intl.DateTimeFormat('en-US', {
		timeZone,
		minute: '2-digit',
		hour: '2-digit',
		hourCycle: 'h23'
	});
	const result: SolarHour[] = [];
	for (let start = day - 36 * 3_600_000; start < day + 48 * 3_600_000; start += 900_000) {
		if (formatDateInTimeZone(new Date(start), timeZone) !== date) continue;
		if (clock.formatToParts(new Date(start)).find((part) => part.type === 'minute')?.value !== '00')
			continue;
		const first = byStart.get(start);
		const second = byStart.get(start + 1_800_000);
		result.push({
			start: new Date(start).toISOString(),
			enphaseKwh:
				first?.enphaseKwh != null && second?.enphaseKwh != null
					? first.enphaseKwh + second.enphaseKwh
					: null,
			teslaKwh:
				first?.teslaKwh != null && second?.teslaKwh != null
					? first.teslaKwh + second.teslaKwh
					: null
		});
	}
	return result;
}

/**
 * Meter intervals end at end_at; Tesla timestamps identify interval starts.
 * A value is shown only when every expected reading is present.
 */
export function compareSolarHalfHours(
	enphase: Array<{ end_at: number; production_wh: number; devices_reporting: number }>,
	tesla: Array<{ timestamp: string; solar_energy_exported: number | null }>,
	date: string,
	timeZone: string
): SolarHalfHour[] {
	const buckets = new Map<
		number,
		{
			enphase: Map<number, number>;
			tesla: Map<number, number>;
		}
	>();
	function bucket(startMs: number) {
		let value = buckets.get(startMs);
		if (!value) {
			value = { enphase: new Map(), tesla: new Map() };
			buckets.set(startMs, value);
		}
		return value;
	}

	for (const interval of enphase) {
		const endMs = interval.end_at * 1000;
		const startMs = Math.floor((endMs - 1) / 1_800_000) * 1_800_000;
		const offset = endMs - startMs;
		if (
			(offset !== 900_000 && offset !== 1_800_000) ||
			interval.devices_reporting < 1 ||
			!Number.isFinite(interval.production_wh)
		)
			continue;
		if (formatDateInTimeZone(new Date(startMs), timeZone) !== date) continue;
		bucket(startMs).enphase.set(offset, interval.production_wh);
	}
	for (const interval of tesla) {
		if (
			!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(interval.timestamp) ||
			interval.solar_energy_exported === null ||
			!Number.isFinite(interval.solar_energy_exported)
		)
			continue;
		const timestampMs = Date.parse(interval.timestamp);
		if (!Number.isFinite(timestampMs)) continue;
		const startMs = Math.floor(timestampMs / 1_800_000) * 1_800_000;
		const offset = timestampMs - startMs;
		if (offset % 300_000 !== 0 || formatDateInTimeZone(new Date(startMs), timeZone) !== date)
			continue;
		bucket(startMs).tesla.set(offset, interval.solar_energy_exported);
	}
	const ordered = [...buckets.entries()].sort(([a], [b]) => a - b);
	const teslaTimes = ordered
		.flatMap(([startMs, readings]) => [...readings.tesla.keys()].map((offset) => startMs + offset))
		.sort((a, b) => a - b);
	const halfHourCadence =
		teslaTimes.length >= 4 &&
		teslaTimes.every((time) => time % 1_800_000 === 0) &&
		teslaTimes.slice(1).filter((time, index) => time - teslaTimes[index] === 1_800_000).length >= 3;
	return ordered.map(([startMs, readings]) => ({
		start: new Date(startMs).toISOString(),
		enphaseKwh:
			readings.enphase.size === 2
				? [...readings.enphase.values()].reduce((sum, wh) => sum + wh, 0) / 1000
				: null,
		teslaKwh:
			readings.tesla.size === 6
				? [...readings.tesla.values()].reduce((sum, wh) => sum + wh, 0) / 1000
				: halfHourCadence && readings.tesla.size === 1 && readings.tesla.has(0)
					? readings.tesla.get(0)! / 1000
					: null
	}));
}

export function compareSolarMonth(
	enphase: Parameters<typeof compareSolarHalfHours>[0],
	tesla: Parameters<typeof compareSolarHalfHours>[1],
	month: string,
	timeZone: string
): SolarHour[] {
	const days = new Map<string, { enphase: typeof enphase; tesla: typeof tesla }>();
	function rowsForDate(date: string) {
		let rows = days.get(date);
		if (!rows) {
			rows = { enphase: [], tesla: [] };
			days.set(date, rows);
		}
		return rows;
	}
	for (const interval of enphase) {
		const date = toSiteLocalDate(new Date(interval.end_at * 1000 - 1).toISOString(), timeZone);
		if (date?.startsWith(month)) rowsForDate(date).enphase.push(interval);
	}
	for (const interval of tesla) {
		const date = toSiteLocalDate(interval.timestamp, timeZone);
		if (date?.startsWith(month)) rowsForDate(date).tesla.push(interval);
	}
	const intervals = [...days.entries()].flatMap(([date, rows]) =>
		compareSolarHalfHours(rows.enphase, rows.tesla, date, timeZone)
	);
	return aggregateSolarMonth(intervals, month, timeZone);
}
