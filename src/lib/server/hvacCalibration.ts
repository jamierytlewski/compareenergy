import { and, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { ecobeeRuntimeIntervalsTable, energyTable } from '../../db/schema';
import type { AppDb } from './db';
import { toSiteLocalBucket5Min } from './timezone';

export type CalibrationConfidence = 'high' | 'medium' | 'low';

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
	timeZone = 'America/Detroit'
): Promise<HvacCalibrationResult> {
	// Bound scan to the most recent 120 days of telemetry to fit Worker CPU/memory limits
	const latestRows = await db
		.select({ maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})` })
		.from(ecobeeRuntimeIntervalsTable)
		.where(
			and(
				eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId),
				or(
					eq(ecobeeRuntimeIntervalsTable.site_id, siteId),
					isNull(ecobeeRuntimeIntervalsTable.site_id)
				)
			)
		);

	const maxTs = latestRows[0]?.maxTs;
	let ecobeeCutoffStr: string | null = null;
	let teslaCutoffStr: string | null = null;
	if (maxTs && /^\d{4}-\d{2}-\d{2}/.test(maxTs)) {
		const ecoCutoff = new Date(`${maxTs.slice(0, 10)}T12:00:00.000Z`);
		ecoCutoff.setUTCDate(ecoCutoff.getUTCDate() - 120);
		ecobeeCutoffStr = ecoCutoff.toISOString().slice(0, 10);

		const teslaCutoff = new Date(ecoCutoff);
		teslaCutoff.setUTCDate(teslaCutoff.getUTCDate() - 1);
		teslaCutoffStr = teslaCutoff.toISOString().slice(0, 10);
	}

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
			.where(
				ecobeeCutoffStr
					? and(
							eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId),
							or(
								eq(ecobeeRuntimeIntervalsTable.site_id, siteId),
								isNull(ecobeeRuntimeIntervalsTable.site_id)
							),
							gte(ecobeeRuntimeIntervalsTable.timestamp, ecobeeCutoffStr)
						)
					: and(
							eq(ecobeeRuntimeIntervalsTable.thermostat_id, thermostatId),
							or(
								eq(ecobeeRuntimeIntervalsTable.site_id, siteId),
								isNull(ecobeeRuntimeIntervalsTable.site_id)
							)
						)
			),
		db
			.select({
				timestamp: energyTable.timestamp,
				consumer_energy_imported_from_grid: energyTable.consumer_energy_imported_from_grid,
				consumer_energy_imported_from_solar: energyTable.consumer_energy_imported_from_solar,
				consumer_energy_imported_from_battery: energyTable.consumer_energy_imported_from_battery,
				consumer_energy_imported_from_generator: energyTable.consumer_energy_imported_from_generator
			})
			.from(energyTable)
			.where(
				teslaCutoffStr
					? and(eq(energyTable.site_id, teslaSiteId), gte(energyTable.timestamp, teslaCutoffStr))
					: eq(energyTable.site_id, teslaSiteId)
			)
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

	const teslaByBucket = new Map<
		string,
		{ totalLoadKw: number; epochMs: number; localHour: number }
	>();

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
		teslaByBucket.set(curr.bucketKey, {
			totalLoadKw,
			epochMs: curr.epochMs,
			localHour: curr.localHour
		});
	}

	const aligned: AlignedInterval[] = [];
	for (const eco of ecobeeRows) {
		const bucket = toSiteLocalBucket5Min(eco.timestamp, timeZone);
		if (!bucket) continue;
		const tesla = teslaByBucket.get(bucket.bucketKey);
		if (!tesla) continue;

		aligned.push({
			bucketKey: bucket.bucketKey,
			epochMs: tesla.epochMs,
			localHour: tesla.localHour,
			totalLoadKw: tesla.totalLoadKw,
			compCool1Sec: eco.comp_cool_1_sec,
			compCool2Sec: eco.comp_cool_2_sec,
			compHeat1Sec: eco.comp_heat_1_sec,
			compHeat2Sec: eco.comp_heat_2_sec,
			auxHeat1Sec: eco.aux_heat_1_sec,
			fanSec: eco.fan_sec
		});
	}

	const idleIntervals = aligned.filter(isIdleInterval).sort((a, b) => a.epochMs - b.epochMs);

	// 1. Estimate blower fan kW from fan-only 300s intervals
	const fanDeltas: Array<{ deltaKw: number; isLowVariance: boolean; isOvernight: boolean }> = [];
	for (const row of aligned) {
		if (
			row.fanSec === 300 &&
			row.compCool1Sec === 0 &&
			row.compCool2Sec === 0 &&
			row.compHeat1Sec === 0 &&
			row.compHeat2Sec === 0 &&
			row.auxHeat1Sec === 0
		) {
			const baseline = findNearbyBaselineKw(row, idleIntervals);
			if (!baseline) continue;
			const delta = row.totalLoadKw - baseline.baselineKw;
			if (delta > 0.05 && delta < 3.0) {
				fanDeltas.push({
					deltaKw: delta,
					isLowVariance: baseline.isLowVariance,
					isOvernight: baseline.isOvernight
				});
			}
		}
	}

	const fanStage = estimateStageFromDeltas(fanDeltas);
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
