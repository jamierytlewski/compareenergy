import { and, eq, gte, isNull, lte, or } from 'drizzle-orm';
import {
	ecobeeRuntimeIntervalsTable,
	energyTable,
	enphaseEnergyTable,
	utilityapiIntervalsTable
} from '../../db/schema';
import type { AppDb } from './db';
import { formatDateInTimeZone, toSiteLocalDate } from './timezone';

export type ComparisonRange = '7d' | '30d' | '90d' | 'year' | 'all' | 'custom';

export interface ComparisonSiteConfig {
	id: string;
	name: string;
	timezone: string;
	tesla_site_id: string | null;
	enphase_system_id: string | null;
	utilityapi_meter_uid: string | null;
	ecobee_thermostat_id: string | null;
}

export interface UnifiedDailyComparison {
	date: string;
	// Availability flags
	hasEnphase: boolean;
	hasTesla: boolean;
	hasUtilityApi: boolean;
	hasEcobee: boolean;
	hasEcobeeEnergy: boolean;
	// Lens 1: Solar Generation
	enphaseSolarKwh: number;
	teslaSolarKwh: number;
	solarDeltaKwh: number | null;
	solarPctDiff: number | null;
	// Lens 2: Grid Meter (Revenue vs. CT)
	utilityFwdKwh: number;
	teslaGridImportKwh: number;
	gridImportDeltaKwh: number | null;
	gridImportPctDiff: number | null;
	utilityRevKwh: number;
	teslaGridExportKwh: number;
	gridExportDeltaKwh: number | null;
	gridExportPctDiff: number | null;
	// Lens 3: Home Load & HVAC Breakdown
	homeLoadKwh: number;
	homeLoadSource: 'tesla' | 'estimated' | 'none';
	ecobeeHvacKwh: number;
	nonHvacBaseloadKwh: number | null;
	hvacSharePct: number | null;
	hvacRuntimeMinutes: number;
	avgOutdoorTempF: number | null;
}

export interface UnifiedComparisonSummary {
	totalDays: number;
	startDate: string | null;
	endDate: string | null;
	sources: {
		enphase: boolean;
		tesla: boolean;
		utilityapi: boolean;
		ecobee: boolean;
	};
	solar: {
		totalEnphaseKwh: number;
		totalTeslaKwh: number;
		sharedDays: number;
		sharedEnphaseKwh: number;
		sharedTeslaKwh: number;
		deltaKwh: number;
		pctDiff: number;
	};
	grid: {
		totalUtilityFwdKwh: number;
		totalTeslaImportKwh: number;
		sharedImportDays: number;
		sharedUtilityFwdKwh: number;
		sharedTeslaImportKwh: number;
		importDeltaKwh: number;
		importPctDiff: number;
		totalUtilityRevKwh: number;
		totalTeslaExportKwh: number;
		sharedExportDays: number;
		sharedUtilityRevKwh: number;
		sharedTeslaExportKwh: number;
		exportDeltaKwh: number;
		exportPctDiff: number;
	};
	hvac: {
		totalHomeLoadKwh: number;
		totalEcobeeHvacKwh: number;
		totalNonHvacBaseloadKwh: number;
		sharedDays: number;
		sharedHomeLoadKwh: number;
		sharedEcobeeHvacKwh: number;
		hvacSharePct: number;
		avgOutdoorTempF: number | null;
	};
}

export interface UnifiedComparisonResult {
	range: ComparisonRange;
	startDate: string | null;
	endDate: string | null;
	timezone: string;
	daily: UnifiedDailyComparison[];
	summary: UnifiedComparisonSummary;
}

function round2(val: number): number {
	return Number(val.toFixed(2));
}

function round1(val: number): number {
	return Number(val.toFixed(1));
}

function isValidIsoDate(dateStr: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
	const d = new Date(`${dateStr}T12:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

function shiftDateDays(dateStr: string, deltaDays: number): string {
	if (!isValidIsoDate(dateStr)) return dateStr;
	const d = new Date(`${dateStr}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

/**
 * Resolves the `[startDate, endDate]` (`YYYY-MM-DD`) window in the site's timezone.
 */
export function resolveComparisonWindow(
	range: ComparisonRange,
	timeZone: string,
	customStart?: string | null,
	customEnd?: string | null,
	now: Date = new Date()
): { range: ComparisonRange; startDate: string | null; endDate: string | null } {
	const todayStr = formatDateInTimeZone(now, timeZone);

	if (range === 'custom' && customStart) {
		const startCandidate = customStart.slice(0, 10);
		const endCandidate = customEnd ? customEnd.slice(0, 10) : todayStr;
		if (isValidIsoDate(startCandidate)) {
			return {
				range: 'custom',
				startDate: startCandidate,
				endDate: isValidIsoDate(endCandidate) ? endCandidate : todayStr
			};
		}
		return { range: '30d', startDate: shiftDateDays(todayStr, -29), endDate: todayStr };
	}

	if (range === '7d') {
		return { range, startDate: shiftDateDays(todayStr, -6), endDate: todayStr };
	}
	if (range === '30d') {
		return { range, startDate: shiftDateDays(todayStr, -29), endDate: todayStr };
	}
	if (range === '90d') {
		return { range, startDate: shiftDateDays(todayStr, -89), endDate: todayStr };
	}
	if (range === 'year') {
		return { range, startDate: `${todayStr.slice(0, 4)}-01-01`, endDate: todayStr };
	}

	return { range: 'all', startDate: null, endDate: null };
}

/**
 * Queries and aligns Tesla Powerwall, Enphase v4, UtilityAPI smart meter, and Ecobee HVAC
 * intervals in the site's timezone across all 3 comparison lenses.
 */
export async function getUnifiedComparison(
	db: AppDb,
	params: {
		site: ComparisonSiteConfig;
		range?: ComparisonRange;
		startDate?: string | null;
		endDate?: string | null;
		now?: Date;
	}
): Promise<UnifiedComparisonResult> {
	const timeZone = params.site.timezone || 'America/Detroit';
	const window = resolveComparisonWindow(
		params.range ?? '30d',
		timeZone,
		params.startDate,
		params.endDate,
		params.now
	);

	// Buffer SQL timestamp filter by +/- 1 day so UTC/offset crossings align cleanly in TS
	const sqlStartBuffer = window.startDate
		? `${shiftDateDays(window.startDate, -1)}T00:00:00`
		: null;
	const sqlEndBuffer = window.endDate ? `${shiftDateDays(window.endDate, 1)}T23:59:59Z` : null;

	const [enphaseRows, teslaRows, utilityRows, ecobeeRows] = await Promise.all([
		params.site.enphase_system_id
			? window.startDate && window.endDate
				? db
						.select({
							date: enphaseEnergyTable.date,
							production_wh: enphaseEnergyTable.production_wh
						})
						.from(enphaseEnergyTable)
						.where(
							and(
								eq(enphaseEnergyTable.system_id, params.site.enphase_system_id),
								gte(enphaseEnergyTable.date, window.startDate),
								lte(enphaseEnergyTable.date, window.endDate)
							)
						)
				: db
						.select({
							date: enphaseEnergyTable.date,
							production_wh: enphaseEnergyTable.production_wh
						})
						.from(enphaseEnergyTable)
						.where(eq(enphaseEnergyTable.system_id, params.site.enphase_system_id))
			: Promise.resolve([]),

		params.site.tesla_site_id
			? sqlStartBuffer && sqlEndBuffer
				? db
						.select({
							timestamp: energyTable.timestamp,
							solar_energy_exported: energyTable.solar_energy_exported,
							grid_energy_imported: energyTable.grid_energy_imported,
							grid_energy_exported_from_solar: energyTable.grid_energy_exported_from_solar,
							grid_energy_exported_from_battery: energyTable.grid_energy_exported_from_battery,
							consumer_energy_imported_from_grid: energyTable.consumer_energy_imported_from_grid,
							consumer_energy_imported_from_solar: energyTable.consumer_energy_imported_from_solar,
							consumer_energy_imported_from_battery:
								energyTable.consumer_energy_imported_from_battery,
							consumer_energy_imported_from_generator:
								energyTable.consumer_energy_imported_from_generator
						})
						.from(energyTable)
						.where(
							and(
								eq(energyTable.site_id, params.site.tesla_site_id),
								gte(energyTable.timestamp, sqlStartBuffer),
								lte(energyTable.timestamp, sqlEndBuffer)
							)
						)
				: db
						.select({
							timestamp: energyTable.timestamp,
							solar_energy_exported: energyTable.solar_energy_exported,
							grid_energy_imported: energyTable.grid_energy_imported,
							grid_energy_exported_from_solar: energyTable.grid_energy_exported_from_solar,
							grid_energy_exported_from_battery: energyTable.grid_energy_exported_from_battery,
							consumer_energy_imported_from_grid: energyTable.consumer_energy_imported_from_grid,
							consumer_energy_imported_from_solar: energyTable.consumer_energy_imported_from_solar,
							consumer_energy_imported_from_battery:
								energyTable.consumer_energy_imported_from_battery,
							consumer_energy_imported_from_generator:
								energyTable.consumer_energy_imported_from_generator
						})
						.from(energyTable)
						.where(eq(energyTable.site_id, params.site.tesla_site_id))
			: Promise.resolve([]),

		params.site.utilityapi_meter_uid
			? sqlStartBuffer && sqlEndBuffer
				? db
						.select({
							start: utilityapiIntervalsTable.start,
							fwd_kwh: utilityapiIntervalsTable.fwd_kwh,
							rev_kwh: utilityapiIntervalsTable.rev_kwh,
							net_kwh: utilityapiIntervalsTable.net_kwh
						})
						.from(utilityapiIntervalsTable)
						.where(
							and(
								eq(utilityapiIntervalsTable.meter_uid, params.site.utilityapi_meter_uid),
								or(
									eq(utilityapiIntervalsTable.site_id, params.site.id),
									isNull(utilityapiIntervalsTable.site_id)
								),
								gte(utilityapiIntervalsTable.start, sqlStartBuffer),
								lte(utilityapiIntervalsTable.start, sqlEndBuffer)
							)
						)
				: db
						.select({
							start: utilityapiIntervalsTable.start,
							fwd_kwh: utilityapiIntervalsTable.fwd_kwh,
							rev_kwh: utilityapiIntervalsTable.rev_kwh,
							net_kwh: utilityapiIntervalsTable.net_kwh
						})
						.from(utilityapiIntervalsTable)
						.where(
							and(
								eq(utilityapiIntervalsTable.meter_uid, params.site.utilityapi_meter_uid),
								or(
									eq(utilityapiIntervalsTable.site_id, params.site.id),
									isNull(utilityapiIntervalsTable.site_id)
								)
							)
						)
			: Promise.resolve([]),

		params.site.ecobee_thermostat_id
			? sqlStartBuffer && sqlEndBuffer
				? db
						.select({
							timestamp: ecobeeRuntimeIntervalsTable.timestamp,
							estimated_kwh: ecobeeRuntimeIntervalsTable.estimated_kwh,
							outdoor_temp_f: ecobeeRuntimeIntervalsTable.outdoor_temp_f,
							comp_cool_1_sec: ecobeeRuntimeIntervalsTable.comp_cool_1_sec,
							comp_cool_2_sec: ecobeeRuntimeIntervalsTable.comp_cool_2_sec,
							comp_heat_1_sec: ecobeeRuntimeIntervalsTable.comp_heat_1_sec,
							comp_heat_2_sec: ecobeeRuntimeIntervalsTable.comp_heat_2_sec,
							aux_heat_1_sec: ecobeeRuntimeIntervalsTable.aux_heat_1_sec
						})
						.from(ecobeeRuntimeIntervalsTable)
						.where(
							and(
								eq(ecobeeRuntimeIntervalsTable.thermostat_id, params.site.ecobee_thermostat_id),
								or(
									eq(ecobeeRuntimeIntervalsTable.site_id, params.site.id),
									isNull(ecobeeRuntimeIntervalsTable.site_id)
								),
								gte(ecobeeRuntimeIntervalsTable.timestamp, sqlStartBuffer),
								lte(ecobeeRuntimeIntervalsTable.timestamp, sqlEndBuffer)
							)
						)
				: db
						.select({
							timestamp: ecobeeRuntimeIntervalsTable.timestamp,
							estimated_kwh: ecobeeRuntimeIntervalsTable.estimated_kwh,
							outdoor_temp_f: ecobeeRuntimeIntervalsTable.outdoor_temp_f,
							comp_cool_1_sec: ecobeeRuntimeIntervalsTable.comp_cool_1_sec,
							comp_cool_2_sec: ecobeeRuntimeIntervalsTable.comp_cool_2_sec,
							comp_heat_1_sec: ecobeeRuntimeIntervalsTable.comp_heat_1_sec,
							comp_heat_2_sec: ecobeeRuntimeIntervalsTable.comp_heat_2_sec,
							aux_heat_1_sec: ecobeeRuntimeIntervalsTable.aux_heat_1_sec
						})
						.from(ecobeeRuntimeIntervalsTable)
						.where(
							and(
								eq(ecobeeRuntimeIntervalsTable.thermostat_id, params.site.ecobee_thermostat_id),
								or(
									eq(ecobeeRuntimeIntervalsTable.site_id, params.site.id),
									isNull(ecobeeRuntimeIntervalsTable.site_id)
								)
							)
						)
			: Promise.resolve([])
	]);

	const inWindow = (dateStr: string | null): dateStr is string => {
		if (!dateStr) return false;
		if (window.startDate && dateStr < window.startDate) return false;
		if (window.endDate && dateStr > window.endDate) return false;
		return true;
	};

	const enphaseByDate = new Map<string, number>();
	for (const row of enphaseRows) {
		if (!inWindow(row.date)) continue;
		enphaseByDate.set(row.date, (enphaseByDate.get(row.date) ?? 0) + row.production_wh / 1000);
	}

	const teslaByDate = new Map<
		string,
		{ solarKwh: number; gridImportKwh: number; gridExportKwh: number; homeLoadKwh: number }
	>();
	for (const row of teslaRows) {
		const date = toSiteLocalDate(row.timestamp, timeZone);
		if (!inWindow(date)) continue;

		const existing = teslaByDate.get(date) ?? {
			solarKwh: 0,
			gridImportKwh: 0,
			gridExportKwh: 0,
			homeLoadKwh: 0
		};
		existing.solarKwh += (row.solar_energy_exported ?? 0) / 1000;
		existing.gridImportKwh += (row.grid_energy_imported ?? 0) / 1000;
		existing.gridExportKwh +=
			((row.grid_energy_exported_from_solar ?? 0) + (row.grid_energy_exported_from_battery ?? 0)) /
			1000;
		existing.homeLoadKwh +=
			((row.consumer_energy_imported_from_grid ?? 0) +
				(row.consumer_energy_imported_from_solar ?? 0) +
				(row.consumer_energy_imported_from_battery ?? 0) +
				(row.consumer_energy_imported_from_generator ?? 0)) /
			1000;
		teslaByDate.set(date, existing);
	}

	const utilityByDate = new Map<string, { fwdKwh: number; revKwh: number }>();
	for (const row of utilityRows) {
		const date = toSiteLocalDate(row.start, timeZone);
		if (!inWindow(date)) continue;

		const existing = utilityByDate.get(date) ?? { fwdKwh: 0, revKwh: 0 };
		if (row.fwd_kwh == null && row.rev_kwh == null && row.net_kwh != null) {
			if (row.net_kwh >= 0) {
				existing.fwdKwh += row.net_kwh;
			} else {
				existing.revKwh += Math.abs(row.net_kwh);
			}
		} else {
			existing.fwdKwh += row.fwd_kwh ?? 0;
			existing.revKwh += Math.abs(row.rev_kwh ?? 0);
		}
		utilityByDate.set(date, existing);
	}

	const ecobeeByDate = new Map<
		string,
		{ hvacKwh: number; energyCount: number; tempSum: number; tempCount: number; runtimeSec: number }
	>();
	for (const row of ecobeeRows) {
		const date = toSiteLocalDate(row.timestamp, timeZone);
		if (!inWindow(date)) continue;

		const existing = ecobeeByDate.get(date) ?? {
			hvacKwh: 0,
			energyCount: 0,
			tempSum: 0,
			tempCount: 0,
			runtimeSec: 0
		};
		existing.hvacKwh += row.estimated_kwh ?? 0;
		if (row.estimated_kwh != null) existing.energyCount++;
		if (row.outdoor_temp_f !== null && row.outdoor_temp_f !== undefined) {
			existing.tempSum += row.outdoor_temp_f;
			existing.tempCount += 1;
		}
		const effCool1 = Math.min(row.comp_cool_1_sec, Math.max(0, 300 - row.comp_cool_2_sec));
		const effHeat1 = Math.min(row.comp_heat_1_sec, Math.max(0, 300 - row.comp_heat_2_sec));
		existing.runtimeSec += Math.min(
			300,
			effCool1 + row.comp_cool_2_sec + effHeat1 + row.comp_heat_2_sec + row.aux_heat_1_sec
		);
		ecobeeByDate.set(date, existing);
	}

	const allDates = Array.from(
		new Set([
			...enphaseByDate.keys(),
			...teslaByDate.keys(),
			...utilityByDate.keys(),
			...ecobeeByDate.keys()
		])
	).sort((a, b) => a.localeCompare(b));

	let totalEnphaseKwh = 0;
	let totalTeslaSolarKwh = 0;
	let sharedSolarDays = 0;
	let sharedEnphaseKwh = 0;
	let sharedTeslaSolarKwh = 0;

	let totalUtilityFwdKwh = 0;
	let totalTeslaImportKwh = 0;
	let sharedImportDays = 0;
	let sharedUtilityFwdKwh = 0;
	let sharedTeslaImportKwh = 0;

	let totalUtilityRevKwh = 0;
	let totalTeslaExportKwh = 0;
	let sharedExportDays = 0;
	let sharedUtilityRevKwh = 0;
	let sharedTeslaExportKwh = 0;

	let totalHomeLoadKwh = 0;
	let totalEcobeeHvacKwh = 0;
	let totalNonHvacBaseloadKwh = 0;
	let sharedHvacDays = 0;
	let sharedHomeLoadKwh = 0;
	let sharedEcobeeHvacKwh = 0;
	let outdoorTempSum = 0;
	let outdoorTempDays = 0;

	const daily: UnifiedDailyComparison[] = allDates.map((date) => {
		const hasEnphase = enphaseByDate.has(date);
		const hasTesla = teslaByDate.has(date);
		const hasUtilityApi = utilityByDate.has(date);
		const hasEcobee = ecobeeByDate.has(date);

		const enphaseSolar = enphaseByDate.get(date) ?? 0;
		const tesla = teslaByDate.get(date);
		const teslaSolar = tesla?.solarKwh ?? 0;

		totalEnphaseKwh += enphaseSolar;
		totalTeslaSolarKwh += teslaSolar;

		let solarDeltaKwh: number | null = null;
		let solarPctDiff: number | null = null;
		if (hasEnphase && hasTesla) {
			solarDeltaKwh = round2(enphaseSolar - teslaSolar);
			solarPctDiff =
				teslaSolar > 0.05 ? round1(((enphaseSolar - teslaSolar) / teslaSolar) * 100) : null;
			if (teslaSolar > 0.05) {
				sharedSolarDays++;
				sharedEnphaseKwh += enphaseSolar;
				sharedTeslaSolarKwh += teslaSolar;
			}
		}

		const utility = utilityByDate.get(date);
		const utilityFwd = utility?.fwdKwh ?? 0;
		const utilityRev = utility?.revKwh ?? 0;
		const teslaGridImport = tesla?.gridImportKwh ?? 0;
		const teslaGridExport = tesla?.gridExportKwh ?? 0;

		totalUtilityFwdKwh += utilityFwd;
		totalTeslaImportKwh += teslaGridImport;
		totalUtilityRevKwh += utilityRev;
		totalTeslaExportKwh += teslaGridExport;

		let gridImportDeltaKwh: number | null = null;
		let gridImportPctDiff: number | null = null;
		if (hasUtilityApi && hasTesla) {
			gridImportDeltaKwh = round2(utilityFwd - teslaGridImport);
			gridImportPctDiff =
				teslaGridImport > 0.05
					? round1(((utilityFwd - teslaGridImport) / teslaGridImport) * 100)
					: null;
			if (teslaGridImport > 0.05 || utilityFwd > 0.05) {
				sharedImportDays++;
				sharedUtilityFwdKwh += utilityFwd;
				sharedTeslaImportKwh += teslaGridImport;
			}
		}

		let gridExportDeltaKwh: number | null = null;
		let gridExportPctDiff: number | null = null;
		if (hasUtilityApi && hasTesla) {
			gridExportDeltaKwh = round2(utilityRev - teslaGridExport);
			gridExportPctDiff =
				teslaGridExport > 0.05
					? round1(((utilityRev - teslaGridExport) / teslaGridExport) * 100)
					: null;
			if (teslaGridExport > 0.05 || utilityRev > 0.05) {
				sharedExportDays++;
				sharedUtilityRevKwh += utilityRev;
				sharedTeslaExportKwh += teslaGridExport;
			}
		}

		let homeLoad = 0;
		let homeLoadSource: 'tesla' | 'estimated' | 'none' = 'none';
		if (hasTesla && tesla) {
			homeLoad = tesla.homeLoadKwh;
			homeLoadSource = 'tesla';
		} else if (hasUtilityApi && hasEnphase) {
			homeLoad = Math.max(0, utilityFwd - utilityRev + enphaseSolar);
			homeLoadSource = 'estimated';
		}

		const ecobee = ecobeeByDate.get(date);
		const ecobeeHvac = ecobee?.hvacKwh ?? 0;
		const avgOutdoorTempF =
			ecobee && ecobee.tempCount > 0 ? round1(ecobee.tempSum / ecobee.tempCount) : null;
		const hvacRuntimeMinutes = ecobee ? Math.round(ecobee.runtimeSec / 60) : 0;

		if (avgOutdoorTempF !== null) {
			outdoorTempSum += avgOutdoorTempF;
			outdoorTempDays++;
		}

		totalHomeLoadKwh += homeLoad;
		totalEcobeeHvacKwh += ecobeeHvac;

		let nonHvacBaseloadKwh: number | null = null;
		let hvacSharePct: number | null = null;
		if (homeLoadSource !== 'none') {
			nonHvacBaseloadKwh = round2(Math.max(0, homeLoad - ecobeeHvac));
			totalNonHvacBaseloadKwh += nonHvacBaseloadKwh;
			if (hasEcobee && homeLoad > 0.05) {
				hvacSharePct = round1((ecobeeHvac / homeLoad) * 100);
				sharedHvacDays++;
				sharedHomeLoadKwh += homeLoad;
				sharedEcobeeHvacKwh += ecobeeHvac;
			}
		}

		return {
			date,
			hasEnphase,
			hasTesla,
			hasUtilityApi,
			hasEcobee,
			hasEcobeeEnergy: (ecobee?.energyCount ?? 0) > 0,
			enphaseSolarKwh: round2(enphaseSolar),
			teslaSolarKwh: round2(teslaSolar),
			solarDeltaKwh,
			solarPctDiff,
			utilityFwdKwh: round2(utilityFwd),
			teslaGridImportKwh: round2(teslaGridImport),
			gridImportDeltaKwh,
			gridImportPctDiff,
			utilityRevKwh: round2(utilityRev),
			teslaGridExportKwh: round2(teslaGridExport),
			gridExportDeltaKwh,
			gridExportPctDiff,
			homeLoadKwh: round2(homeLoad),
			homeLoadSource,
			ecobeeHvacKwh: round2(ecobeeHvac),
			nonHvacBaseloadKwh,
			hvacSharePct,
			hvacRuntimeMinutes,
			avgOutdoorTempF
		};
	});

	const solarDelta = sharedEnphaseKwh - sharedTeslaSolarKwh;
	const importDelta = sharedUtilityFwdKwh - sharedTeslaImportKwh;
	const exportDelta = sharedUtilityRevKwh - sharedTeslaExportKwh;

	return {
		range: window.range,
		startDate: window.startDate ?? allDates[0] ?? null,
		endDate: window.endDate ?? allDates[allDates.length - 1] ?? null,
		timezone: timeZone,
		daily,
		summary: {
			totalDays: allDates.length,
			startDate: allDates[0] ?? null,
			endDate: allDates[allDates.length - 1] ?? null,
			sources: {
				enphase: enphaseByDate.size > 0,
				tesla: teslaByDate.size > 0,
				utilityapi: utilityByDate.size > 0,
				ecobee: ecobeeByDate.size > 0
			},
			solar: {
				totalEnphaseKwh: round1(totalEnphaseKwh),
				totalTeslaKwh: round1(totalTeslaSolarKwh),
				sharedDays: sharedSolarDays,
				sharedEnphaseKwh: round1(sharedEnphaseKwh),
				sharedTeslaKwh: round1(sharedTeslaSolarKwh),
				deltaKwh: round1(solarDelta),
				pctDiff: sharedTeslaSolarKwh > 0 ? round1((solarDelta / sharedTeslaSolarKwh) * 100) : 0
			},
			grid: {
				totalUtilityFwdKwh: round1(totalUtilityFwdKwh),
				totalTeslaImportKwh: round1(totalTeslaImportKwh),
				sharedImportDays,
				sharedUtilityFwdKwh: round1(sharedUtilityFwdKwh),
				sharedTeslaImportKwh: round1(sharedTeslaImportKwh),
				importDeltaKwh: round1(importDelta),
				importPctDiff:
					sharedTeslaImportKwh > 0 ? round1((importDelta / sharedTeslaImportKwh) * 100) : 0,
				totalUtilityRevKwh: round1(totalUtilityRevKwh),
				totalTeslaExportKwh: round1(totalTeslaExportKwh),
				sharedExportDays,
				sharedUtilityRevKwh: round1(sharedUtilityRevKwh),
				sharedTeslaExportKwh: round1(sharedTeslaExportKwh),
				exportDeltaKwh: round1(exportDelta),
				exportPctDiff:
					sharedTeslaExportKwh > 0 ? round1((exportDelta / sharedTeslaExportKwh) * 100) : 0
			},
			hvac: {
				totalHomeLoadKwh: round1(totalHomeLoadKwh),
				totalEcobeeHvacKwh: round1(totalEcobeeHvacKwh),
				totalNonHvacBaseloadKwh: round1(totalNonHvacBaseloadKwh),
				sharedDays: sharedHvacDays,
				sharedHomeLoadKwh: round1(sharedHomeLoadKwh),
				sharedEcobeeHvacKwh: round1(sharedEcobeeHvacKwh),
				hvacSharePct:
					sharedHomeLoadKwh > 0 ? round1((sharedEcobeeHvacKwh / sharedHomeLoadKwh) * 100) : 0,
				avgOutdoorTempF: outdoorTempDays > 0 ? round1(outdoorTempSum / outdoorTempDays) : null
			}
		}
	};
}
