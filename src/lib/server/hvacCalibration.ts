import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { ecobeeRuntimeIntervalsTable, energyTable } from '../../db/schema';
import type { AppDb } from './db';
import { toSiteLocalBucket5Min } from './timezone';

export type CalibrationConfidence = 'high' | 'medium' | 'low';

export interface HvacCalibrationOptions {
	auxIsGas?: boolean;
}

export interface HvacCalibrationStageResult {
	kw: number | null;
	samples: number;
	confidence: CalibrationConfidence;
}

export interface HvacCalibrationResult {
	siteId: string;
	teslaSiteId: string;
	thermostatId: string;
	matchedIntervals: number;
	idleBaselineIntervals: number;
	detectedLagMinutes?: number;
	cool_stage1_kw: number | null;
	cool_stage2_kw: number | null;
	heat_stage1_kw: number | null;
	fan_kw: number | null;
	stages: {
		cool_stage1: HvacCalibrationStageResult;
		cool_stage2: HvacCalibrationStageResult;
		heat_stage1: HvacCalibrationStageResult;
		fan: HvacCalibrationStageResult;
	};
	overallConfidence: CalibrationConfidence;
}

interface AlignedInterval {
	bucketKey: string;
	epochMs: number;
	localHour: number;
	totalLoadKw: number;
	compCool1Sec: number;
	compCool2Sec: number;
	compHeat1Sec: number;
	compHeat2Sec: number;
	auxHeat1Sec: number;
	fanSec: number;
}

function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeConfidence(samples: number, spreadKw?: number | null): CalibrationConfidence {
	if (samples >= 20 && (spreadKw === null || spreadKw === undefined || spreadKw <= 1.2)) {
		return 'high';
	}
	if (samples >= 5) {
		return 'medium';
	}
	return 'low';
}

function isOvernightHour(hour: number): boolean {
	return hour >= 22 || hour <= 6;
}

function isIdleInterval(row: AlignedInterval): boolean {
	return (
		row.compCool1Sec === 0 &&
		row.compCool2Sec === 0 &&
		row.compHeat1Sec === 0 &&
		row.compHeat2Sec === 0 &&
		row.auxHeat1Sec === 0 &&
		row.fanSec === 0
	);
}

/**
 * Estimates baseline non-HVAC load (kW) from nearby idle intervals within +/- 60 minutes,
 * preferring low-variance overnight/baseload intervals when available.
 */
function findNearbyBaselineKw(
	target: AlignedInterval,
	idleIntervals: AlignedInterval[]
): { baselineKw: number; isLowVariance: boolean; isOvernight: boolean } | null {
	if (idleIntervals.length === 0) return null;
	const windowMs = 60 * 60 * 1000;
	const minMs = target.epochMs - windowMs;
	const maxMs = target.epochMs + windowMs;

	let lo = 0;
	let hi = idleIntervals.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (idleIntervals[mid].epochMs < minMs) {
			lo = mid + 1;
		} else {
			hi = mid;
		}
	}

	const nearby: AlignedInterval[] = [];
	for (let i = lo; i < idleIntervals.length && idleIntervals[i].epochMs <= maxMs; i++) {
		nearby.push(idleIntervals[i]);
	}
	if (nearby.length === 0) return null;

	const overnightNearby = nearby.filter((idle) => isOvernightHour(idle.localHour));
	const pool = overnightNearby.length >= 2 ? overnightNearby : nearby;
	const loads = pool.map((p) => p.totalLoadKw);
	const baseline = median(loads);
	if (baseline === null) return null;

	const deviations = loads.map((v) => Math.abs(v - baseline));
	const mad = median(deviations) ?? 0;

	return {
		baselineKw: baseline,
		isLowVariance: mad <= 0.6,
		isOvernight: overnightNearby.length >= 2
	};
}

function estimateStageFromDeltas(
	candidates: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }>
): HvacCalibrationStageResult {
	if (candidates.length === 0) {
		return { kw: null, samples: 0, confidence: 'low' };
	}

	const overnightLowVar = candidates.filter((c) => c.isOvernight && c.isLowVariance);
	const lowVar = candidates.filter((c) => c.isLowVariance);
	const preferred =
		overnightLowVar.length >= 5 ? overnightLowVar : lowVar.length >= 5 ? lowVar : candidates;

	const values = preferred.map((c) => c.deltaKw);
	const est = median(values);
	if (est === null) {
		return { kw: null, samples: 0, confidence: 'low' };
	}

	const deviations = values.map((v) => Math.abs(v - est));
	const mad = median(deviations) ?? 0;
	const rounded = Number(Math.max(0.05, est).toFixed(2));

	return {
		kw: rounded,
		samples: preferred.length,
		confidence: computeConfidence(preferred.length, mad)
	};
}

interface DateRange {
	start: string; // YYYY-MM-DD
	end: string; // YYYY-MM-DD
}

interface ParsedEcobeeRow {
	bucketKey: string;
	compCool1Sec: number;
	compCool2Sec: number;
	compHeat1Sec: number;
	compHeat2Sec: number;
	auxHeat1Sec: number;
	fanSec: number;
}

interface TeslaBucketEntry {
	totalLoadKw: number;
	epochMs: number;
	localHour: number;
	intervalSec: number;
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
	const d = new Date(`${dateStr}T12:00:00.000Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

function mergeDateRanges(ranges: DateRange[]): DateRange[] {
	if (ranges.length === 0) return [];
	const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start));
	const merged: DateRange[] = [{ ...sorted[0] }];
	for (let i = 1; i < sorted.length; i++) {
		const curr = sorted[i];
		const prev = merged[merged.length - 1];
		// Merge if overlapping or adjacent (<= 1 day gap)
		if (curr.start <= shiftDateStr(prev.end, 1)) {
			if (curr.end > prev.end) {
				prev.end = curr.end;
			}
		} else {
			merged.push({ ...curr });
		}
	}
	return merged;
}

function shiftWallClockBucketKey(bucketKey: string, offsetBuckets: number): string {
	const m = bucketKey.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
	if (!m) return bucketKey;
	const utcMs =
		Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) +
		offsetBuckets * 300_000;
	const shifted = new Date(utcMs);
	const yyyy = shifted.getUTCFullYear();
	const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
	const dd = String(shifted.getUTCDate()).padStart(2, '0');
	const hh = String(shifted.getUTCHours()).padStart(2, '0');
	const min = String(shifted.getUTCMinutes()).padStart(2, '0');
	return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
	const n = xs.length;
	if (n < 10) return null;
	let sumX = 0;
	let sumY = 0;
	for (let i = 0; i < n; i++) {
		sumX += xs[i];
		sumY += ys[i];
	}
	const meanX = sumX / n;
	const meanY = sumY / n;
	let num = 0;
	let varX = 0;
	let varY = 0;
	for (let i = 0; i < n; i++) {
		const dx = xs[i] - meanX;
		const dy = ys[i] - meanY;
		num += dx * dy;
		varX += dx * dx;
		varY += dy * dy;
	}
	if (varX <= 0 || varY <= 0) return null;
	return num / Math.sqrt(varX * varY);
}

function detectOptimalLagBuckets(
	parsedEcobee: ParsedEcobeeRow[],
	lookupTesla: (bucketKey: string, offsetBuckets: number) => TeslaBucketEntry | undefined,
	auxIsGas: boolean
): number {
	const compressorActiveCount = parsedEcobee.filter(
		(r) => r.compCool1Sec + r.compCool2Sec + r.compHeat1Sec + r.compHeat2Sec > 0
	).length;
	const hasFanOnly = parsedEcobee.some(
		(r) =>
			r.fanSec > 0 &&
			r.compCool1Sec === 0 &&
			r.compCool2Sec === 0 &&
			r.compHeat1Sec === 0 &&
			r.compHeat2Sec === 0 &&
			r.auxHeat1Sec === 0
	);

	let dutyMode: 'compressor' | 'fan' | null = null;
	if (compressorActiveCount >= 5) {
		dutyMode = 'compressor';
	} else if (auxIsGas || hasFanOnly) {
		dutyMode = 'fan';
	}
	if (!dutyMode) return 0;

	const getDuty = (r: ParsedEcobeeRow): number =>
		dutyMode === 'compressor'
			? Math.min(1, (r.compCool1Sec + r.compCool2Sec + r.compHeat1Sec + r.compHeat2Sec) / 300)
			: Math.min(1, r.fanSec / 300);

	const offsets = [-2, -1, 0, 1, 2];
	let baseActivePairs = 0;
	const scores: Array<{ offset: number; r: number }> = [];

	// Evaluate offset 0 first to record baseline active pair count
	const evaluateOffset = (offset: number) => {
		const xs: number[] = [];
		const ys: number[] = [];
		let activeCount = 0;
		for (const row of parsedEcobee) {
			const tesla = lookupTesla(row.bucketKey, offset);
			if (!tesla) continue;
			const duty = getDuty(row);
			xs.push(duty);
			ys.push(tesla.totalLoadKw);
			if (duty > 0) activeCount++;
		}
		return { xs, ys, activeCount };
	};

	const zeroEval = evaluateOffset(0);
	baseActivePairs = zeroEval.activeCount;
	const zeroR = pearsonCorrelation(zeroEval.xs, zeroEval.ys);
	if (zeroR !== null) {
		scores.push({ offset: 0, r: zeroR });
	}

	for (const offset of offsets) {
		if (offset === 0) continue;
		const ev = evaluateOffset(offset);
		if (ev.activeCount < baseActivePairs * 0.5) continue;
		const r = pearsonCorrelation(ev.xs, ev.ys);
		if (r !== null) {
			scores.push({ offset, r });
		}
	}

	const valid = scores.filter((s) => s.r > 0.15);
	if (valid.length === 0) return 0;

	let maxR = -Infinity;
	for (const s of valid) {
		if (s.r > maxR) maxR = s.r;
	}

	// Tie-break within 0.015 in favor of smaller |offset|
	const tied = valid.filter((s) => maxR - s.r <= 0.015);
	tied.sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset) || b.r - a.r);
	return tied[0].offset;
}

/**
 * Calibrates real-world HVAC equipment power draw (`cool_stage1_kw`, `cool_stage2_kw`,
 * `heat_stage1_kw`, and `fan_kw`) by aligning 5-minute Ecobee runtime intervals with
 * Tesla Powerwall 5-minute total home load (`consumer_energy_imported_*`).
 */
export async function calibrateHvacWattageFromTesla(
	db: AppDb,
	siteId: string,
	teslaSiteId: string,
	thermostatId: string,
	timeZone = 'America/Detroit',
	options: HvacCalibrationOptions = {}
): Promise<HvacCalibrationResult> {
	const emptyResult: HvacCalibrationResult = {
		siteId,
		teslaSiteId,
		thermostatId,
		matchedIntervals: 0,
		idleBaselineIntervals: 0,
		detectedLagMinutes: 0,
		cool_stage1_kw: null,
		cool_stage2_kw: null,
		heat_stage1_kw: null,
		fan_kw: null,
		stages: {
			cool_stage1: { kw: null, samples: 0, confidence: 'low' },
			cool_stage2: { kw: null, samples: 0, confidence: 'low' },
			heat_stage1: { kw: null, samples: 0, confidence: 'low' },
			fan: { kw: null, samples: 0, confidence: 'low' }
		},
		overallConfidence: 'low'
	};

	const ecobeeScope = and(
		eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId),
		or(eq(ecobeeRuntimeIntervalsTable.site_id, siteId), isNull(ecobeeRuntimeIntervalsTable.site_id))
	);

	// Bound scan to season-aware windows (latest 120 days + latest cooling/heating seasons if outside)
	const [latestOverall, latestCool, latestHeat] = await Promise.all([
		db
			.select({ maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})` })
			.from(ecobeeRuntimeIntervalsTable)
			.where(ecobeeScope),
		db
			.select({ maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})` })
			.from(ecobeeRuntimeIntervalsTable)
			.where(
				and(
					ecobeeScope,
					or(
						eq(ecobeeRuntimeIntervalsTable.comp_cool_1_sec, 300),
						eq(ecobeeRuntimeIntervalsTable.comp_cool_2_sec, 300)
					)
				)
			),
		db
			.select({ maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})` })
			.from(ecobeeRuntimeIntervalsTable)
			.where(
				and(
					ecobeeScope,
					or(
						eq(ecobeeRuntimeIntervalsTable.comp_heat_1_sec, 300),
						eq(ecobeeRuntimeIntervalsTable.aux_heat_1_sec, 300)
					)
				)
			)
	]);

	const maxOverallTs = latestOverall[0]?.maxTs;
	if (!maxOverallTs || !/^\d{4}-\d{2}-\d{2}/.test(maxOverallTs)) {
		return emptyResult;
	}

	const maxOverallDate = maxOverallTs.slice(0, 10);
	const primaryStart = shiftDateStr(maxOverallDate, -120);
	const rawRanges: DateRange[] = [{ start: primaryStart, end: maxOverallDate }];

	const maxCoolTs = latestCool[0]?.maxTs;
	if (maxCoolTs && /^\d{4}-\d{2}-\d{2}/.test(maxCoolTs)) {
		const maxCoolDate = maxCoolTs.slice(0, 10);
		if (maxCoolDate < primaryStart) {
			rawRanges.push({ start: shiftDateStr(maxCoolDate, -60), end: maxCoolDate });
		}
	}

	const maxHeatTs = latestHeat[0]?.maxTs;
	if (maxHeatTs && /^\d{4}-\d{2}-\d{2}/.test(maxHeatTs)) {
		const maxHeatDate = maxHeatTs.slice(0, 10);
		if (maxHeatDate < primaryStart) {
			rawRanges.push({ start: shiftDateStr(maxHeatDate, -60), end: maxHeatDate });
		}
	}

	const ecobeeRanges = mergeDateRanges(rawRanges);
	const teslaRanges = mergeDateRanges(
		ecobeeRanges.map((r) => ({
			start: shiftDateStr(r.start, -1),
			end: shiftDateStr(r.end, 1)
		}))
	);

	const ecobeeRangeWhere =
		ecobeeRanges.length === 1
			? and(
					gte(ecobeeRuntimeIntervalsTable.timestamp, ecobeeRanges[0].start),
					lte(ecobeeRuntimeIntervalsTable.timestamp, `${ecobeeRanges[0].end}T23:59:59`)
				)
			: or(
					...ecobeeRanges.map((r) =>
						and(
							gte(ecobeeRuntimeIntervalsTable.timestamp, r.start),
							lte(ecobeeRuntimeIntervalsTable.timestamp, `${r.end}T23:59:59`)
						)
					)
				);

	const teslaRangeWhere =
		teslaRanges.length === 1
			? and(
					gte(energyTable.timestamp, teslaRanges[0].start),
					lte(energyTable.timestamp, `${teslaRanges[0].end}T23:59:59`)
				)
			: or(
					...teslaRanges.map((r) =>
						and(
							gte(energyTable.timestamp, r.start),
							lte(energyTable.timestamp, `${r.end}T23:59:59`)
						)
					)
				);

	const [ecobeeRows, teslaRows] = await Promise.all([
		db
			.select({
				timestamp: ecobeeRuntimeIntervalsTable.timestamp,
				comp_cool_1_sec: ecobeeRuntimeIntervalsTable.comp_cool_1_sec,
				comp_cool_2_sec: ecobeeRuntimeIntervalsTable.comp_cool_2_sec,
				comp_heat_1_sec: ecobeeRuntimeIntervalsTable.comp_heat_1_sec,
				comp_heat_2_sec: ecobeeRuntimeIntervalsTable.comp_heat_2_sec,
				aux_heat_1_sec: ecobeeRuntimeIntervalsTable.aux_heat_1_sec,
				fan_sec: ecobeeRuntimeIntervalsTable.fan_sec
			})
			.from(ecobeeRuntimeIntervalsTable)
			.where(and(ecobeeScope, ecobeeRangeWhere)),
		db
			.select({
				timestamp: energyTable.timestamp,
				consumer_energy_imported_from_grid: energyTable.consumer_energy_imported_from_grid,
				consumer_energy_imported_from_solar: energyTable.consumer_energy_imported_from_solar,
				consumer_energy_imported_from_battery: energyTable.consumer_energy_imported_from_battery,
				consumer_energy_imported_from_generator: energyTable.consumer_energy_imported_from_generator
			})
			.from(energyTable)
			.where(and(eq(energyTable.site_id, teslaSiteId), teslaRangeWhere))
	]);

	const parsedTesla: Array<{
		bucketKey: string;
		epochMs: number;
		localHour: number;
		totalWh: number;
	}> = [];

	for (const row of teslaRows) {
		const bucket = toSiteLocalBucket5Min(row.timestamp, timeZone);
		if (!bucket) continue;

		const totalWh =
			(row.consumer_energy_imported_from_grid ?? 0) +
			(row.consumer_energy_imported_from_solar ?? 0) +
			(row.consumer_energy_imported_from_battery ?? 0) +
			(row.consumer_energy_imported_from_generator ?? 0);

		parsedTesla.push({
			bucketKey: bucket.bucketKey,
			epochMs: bucket.epochMs,
			localHour: bucket.localHour,
			totalWh
		});
	}

	parsedTesla.sort((a, b) => a.epochMs - b.epochMs);

	const teslaByBucket = new Map<string, TeslaBucketEntry>();
	const teslaByEpoch5Min = new Map<number, TeslaBucketEntry>();

	for (let i = 0; i < parsedTesla.length; i++) {
		const curr = parsedTesla[i];
		const prevDeltaSec = i > 0 ? Math.round((curr.epochMs - parsedTesla[i - 1].epochMs) / 1000) : 0;
		const nextDeltaSec =
			i + 1 < parsedTesla.length
				? Math.round((parsedTesla[i + 1].epochMs - curr.epochMs) / 1000)
				: 0;

		let spacingSec = 0;
		if (prevDeltaSec > 0 && nextDeltaSec > 0) {
			spacingSec = Math.min(prevDeltaSec, nextDeltaSec);
		} else if (prevDeltaSec > 0) {
			spacingSec = prevDeltaSec;
		} else if (nextDeltaSec > 0) {
			spacingSec = nextDeltaSec;
		}

		if (spacingSec > 1800) continue;
		const intervalSec = spacingSec > 600 ? spacingSec : 300;
		const totalLoadKw = (curr.totalWh / 1000) * (3600 / intervalSec);
		const entry: TeslaBucketEntry = {
			totalLoadKw,
			epochMs: curr.epochMs,
			localHour: curr.localHour,
			intervalSec
		};
		teslaByBucket.set(curr.bucketKey, entry);
		teslaByEpoch5Min.set(Math.round(curr.epochMs / 300_000) * 300_000, entry);
	}

	const lookupTeslaForEcobee = (
		ecoBucketKey: string,
		offsetBuckets: number
	): TeslaBucketEntry | undefined => {
		if (offsetBuckets === 0) {
			return teslaByBucket.get(ecoBucketKey);
		}
		const base = teslaByBucket.get(ecoBucketKey);
		if (base) {
			if (base.intervalSec > 600) return undefined;
			const targetEpoch = Math.round(base.epochMs / 300_000) * 300_000 + offsetBuckets * 300_000;
			return teslaByEpoch5Min.get(targetEpoch);
		}
		const shifted = teslaByBucket.get(shiftWallClockBucketKey(ecoBucketKey, offsetBuckets));
		return shifted && shifted.intervalSec <= 600 ? shifted : undefined;
	};

	const parsedEcobee: ParsedEcobeeRow[] = [];
	for (const eco of ecobeeRows) {
		const bucket = toSiteLocalBucket5Min(eco.timestamp, timeZone);
		if (!bucket) continue;
		parsedEcobee.push({
			bucketKey: bucket.bucketKey,
			compCool1Sec: eco.comp_cool_1_sec,
			compCool2Sec: eco.comp_cool_2_sec,
			compHeat1Sec: eco.comp_heat_1_sec,
			compHeat2Sec: eco.comp_heat_2_sec,
			auxHeat1Sec: eco.aux_heat_1_sec,
			fanSec: eco.fan_sec
		});
	}

	const auxIsGas = options.auxIsGas === true;
	const detectedLagBuckets = detectOptimalLagBuckets(parsedEcobee, lookupTeslaForEcobee, auxIsGas);

	const aligned: AlignedInterval[] = [];
	for (const eco of parsedEcobee) {
		const tesla = lookupTeslaForEcobee(eco.bucketKey, detectedLagBuckets);
		if (!tesla) continue;

		aligned.push({
			bucketKey: eco.bucketKey,
			epochMs: tesla.epochMs,
			localHour: tesla.localHour,
			totalLoadKw: tesla.totalLoadKw,
			compCool1Sec: eco.compCool1Sec,
			compCool2Sec: eco.compCool2Sec,
			compHeat1Sec: eco.compHeat1Sec,
			compHeat2Sec: eco.compHeat2Sec,
			auxHeat1Sec: eco.auxHeat1Sec,
			fanSec: eco.fanSec
		});
	}

	aligned.sort((a, b) => a.epochMs - b.epochMs);

	// Exclude idle boundary intervals adjacent (<= 5 min) to active HVAC runtime to prevent tail bleed
	const allIdle = aligned.filter(isIdleInterval);
	const bufferedIdle: AlignedInterval[] = [];
	for (let i = 0; i < aligned.length; i++) {
		const row = aligned[i];
		if (!isIdleInterval(row)) continue;

		let nearActive = false;
		for (let j = i - 1; j >= 0 && row.epochMs - aligned[j].epochMs <= 300_000; j--) {
			if (!isIdleInterval(aligned[j])) {
				nearActive = true;
				break;
			}
		}
		if (!nearActive) {
			for (let j = i + 1; j < aligned.length && aligned[j].epochMs - row.epochMs <= 300_000; j++) {
				if (!isIdleInterval(aligned[j])) {
					nearActive = true;
					break;
				}
			}
		}
		if (!nearActive) {
			bufferedIdle.push(row);
		}
	}
	const idleIntervals = bufferedIdle.length > 0 ? bufferedIdle : allIdle;

	// 1. Estimate blower fan kW from fan-only 300s intervals (and gas-furnace aux heat blower runs)
	const fanDeltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> = [];
	const gasAuxFanDeltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> =
		[];
	for (const row of aligned) {
		const isStrictFanOnly =
			row.fanSec === 300 &&
			row.compCool1Sec === 0 &&
			row.compCool2Sec === 0 &&
			row.compHeat1Sec === 0 &&
			row.compHeat2Sec === 0 &&
			row.auxHeat1Sec === 0;
		const isGasAuxFan =
			auxIsGas &&
			row.fanSec === 300 &&
			row.auxHeat1Sec === 300 &&
			row.compCool1Sec === 0 &&
			row.compCool2Sec === 0 &&
			row.compHeat1Sec === 0 &&
			row.compHeat2Sec === 0;

		if (!isStrictFanOnly && !isGasAuxFan) continue;

		const baseline = findNearbyBaselineKw(row, idleIntervals);
		if (!baseline) continue;
		const delta = row.totalLoadKw - baseline.baselineKw;
		if (delta > 0.05 && delta < 3.0) {
			const candidate = {
				deltaKw: delta,
				isLowVariance: baseline.isLowVariance,
				isOvernight: baseline.isOvernight
			};
			if (isStrictFanOnly) {
				fanDeltas.push(candidate);
			} else {
				gasAuxFanDeltas.push(candidate);
			}
		}
	}

	const combinedFanDeltas =
		fanDeltas.length >= 5
			? fanDeltas
			: auxIsGas && gasAuxFanDeltas.length > 0
				? [...fanDeltas, ...gasAuxFanDeltas]
				: fanDeltas;

	const fanStage = estimateStageFromDeltas(combinedFanDeltas);
	const fanKwForSubtraction = fanStage.kw ?? 0.4;

	// 2. Estimate Cool Stage 1, Cool Stage 2, Heat Stage 1 (subtracting blower fan contribution)
	const cool1Deltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> = [];
	const cool2Deltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> = [];
	const heat1Deltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> = [];

	for (const row of aligned) {
		const isCool1 =
			row.compCool1Sec === 300 &&
			row.compCool2Sec === 0 &&
			row.compHeat1Sec === 0 &&
			row.compHeat2Sec === 0 &&
			row.auxHeat1Sec === 0;
		const isCool2 =
			!isCool1 &&
			row.compCool2Sec === 300 &&
			row.compHeat1Sec === 0 &&
			row.compHeat2Sec === 0 &&
			row.auxHeat1Sec === 0;
		const isHeat1 =
			!isCool1 &&
			!isCool2 &&
			row.compHeat1Sec === 300 &&
			row.compHeat2Sec === 0 &&
			row.compCool1Sec === 0 &&
			row.compCool2Sec === 0 &&
			row.auxHeat1Sec === 0;

		if (!isCool1 && !isCool2 && !isHeat1) continue;

		const baseline = findNearbyBaselineKw(row, idleIntervals);
		if (!baseline) continue;

		const fanContribution = (row.fanSec / 300) * fanKwForSubtraction;
		const netDelta = row.totalLoadKw - baseline.baselineKw - fanContribution;
		if (netDelta <= 0.1 || netDelta >= 20) continue;

		const candidate = {
			deltaKw: netDelta,
			isLowVariance: baseline.isLowVariance,
			isOvernight: baseline.isOvernight
		};
		if (isCool1) {
			cool1Deltas.push(candidate);
		} else if (isCool2) {
			cool2Deltas.push(candidate);
		} else if (isHeat1) {
			heat1Deltas.push(candidate);
		}
	}

	const cool1Stage = estimateStageFromDeltas(cool1Deltas);
	const cool2Stage = estimateStageFromDeltas(cool2Deltas);
	const heat1Stage = estimateStageFromDeltas(heat1Deltas);

	const confidences = [cool1Stage, cool2Stage, heat1Stage, fanStage]
		.filter((s) => s.samples > 0)
		.map((s) => s.confidence);

	let overallConfidence: CalibrationConfidence = 'low';
	if (confidences.includes('high')) {
		overallConfidence = 'high';
	} else if (confidences.includes('medium')) {
		overallConfidence = 'medium';
	}

	return {
		siteId,
		teslaSiteId,
		thermostatId,
		matchedIntervals: aligned.length,
		idleBaselineIntervals: idleIntervals.length,
		detectedLagMinutes: detectedLagBuckets * 5,
		cool_stage1_kw: cool1Stage.kw,
		cool_stage2_kw: cool2Stage.kw,
		heat_stage1_kw: heat1Stage.kw,
		fan_kw: fanStage.kw,
		stages: {
			cool_stage1: cool1Stage,
			cool_stage2: cool2Stage,
			heat_stage1: heat1Stage,
			fan: fanStage
		},
		overallConfidence
	};
}
