import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vite-plus/test';
import * as schema from '../../db/schema';
import { getUnifiedComparison, resolveComparisonWindow } from './comparisonEngine';
import { defaultYearOverYearWindow, getYearOverYear, isYearOverYearWindow } from './yearOverYear';

function createComparisonDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE enphase_energy_table (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			system_id text NOT NULL,
			date text NOT NULL,
			production_wh real NOT NULL,
			micro_production_wh real,
			meter_production_wh real,
			last_report_at text,
			created_at text NOT NULL,
			updated_at text NOT NULL
		);
		CREATE TABLE tesla_energy_table (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			site_id text NOT NULL,
			timestamp text NOT NULL,
			solar_energy_exported real,
			generator_energy_exported real,
			grid_energy_imported real,
			grid_services_energy_imported real,
			grid_services_energy_exported real,
			grid_energy_exported_from_solar real,
			grid_energy_exported_from_generator real,
			grid_energy_exported_from_battery real,
			battery_energy_exported real,
			battery_energy_imported_from_grid real,
			battery_energy_imported_from_solar real,
			battery_energy_imported_from_generator real,
			consumer_energy_imported_from_grid real,
			consumer_energy_imported_from_solar real,
			consumer_energy_imported_from_battery real,
			consumer_energy_imported_from_generator real
		);
		CREATE TABLE utilityapi_intervals (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			meter_uid text NOT NULL,
			site_id text,
			start text NOT NULL,
			end text NOT NULL,
			fwd_kwh real,
			rev_kwh real,
			net_kwh real,
			created_at text NOT NULL
		);
		CREATE TABLE ecobee_runtime_intervals (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			thermostat_id text NOT NULL,
			site_id text,
			timestamp text NOT NULL,
			comp_cool_1_sec integer DEFAULT 0 NOT NULL,
			comp_cool_2_sec integer DEFAULT 0 NOT NULL,
			comp_heat_1_sec integer DEFAULT 0 NOT NULL,
			comp_heat_2_sec integer DEFAULT 0 NOT NULL,
			aux_heat_1_sec integer DEFAULT 0 NOT NULL,
			fan_sec integer DEFAULT 0 NOT NULL,
			outdoor_temp_f real,
			indoor_temp_f real,
			estimated_kwh real
		);
	`);

	const makeStmt = (sqlText: string, params: unknown[] = []) => {
		const stmt = sqlite.prepare(sqlText);
		const bound = () => params;
		return {
			bind: (...args: unknown[]) => makeStmt(sqlText, args),
			all: async () => ({ results: stmt.all(...bound()), success: true, meta: {} }),
			raw: async () => stmt.raw(true).all(...bound()),
			run: async () => {
				const info = stmt.run(...bound());
				return { results: [], success: true, meta: { changes: info.changes } };
			},
			first: async () => stmt.get(...bound()) ?? null
		};
	};

	const d1Mock = {
		prepare: (sqlText: string) => makeStmt(sqlText),
		batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
			const results = [];
			for (const s of stmts) {
				results.push(await s.run());
			}
			return results;
		}
	};

	return drizzle(d1Mock as unknown as D1Database, { schema });
}

describe('Year-over-year comparison', () => {
	const site = {
		id: 'site_1',
		name: 'Home',
		timezone: 'America/Detroit',
		tesla_site_id: null,
		enphase_system_id: 'enp_1',
		utilityapi_meter_uid: null,
		ecobee_thermostat_id: 'eco_1'
	};

	it('defaults to completed month-to-date in the site timezone, including month boundaries', () => {
		expect(defaultYearOverYearWindow('America/Detroit', new Date('2026-12-11T17:00:00Z'))).toEqual({
			start: '2026-12-01',
			end: '2026-12-10'
		});
		expect(defaultYearOverYearWindow('America/Detroit', new Date('2026-12-01T02:00:00Z'))).toEqual({
			start: '2026-11-01',
			end: '2026-11-29'
		});
		expect(defaultYearOverYearWindow('America/Detroit', new Date('2026-01-01T17:00:00Z'))).toEqual({
			start: '2025-12-01',
			end: '2025-12-31'
		});
	});

	it('rejects invalid and repeated-calendar-day windows but accepts cross-year dates', () => {
		expect(isYearOverYearWindow('2026-12-01', '2026-12-10')).toBe(true);
		expect(isYearOverYearWindow('2025-12-20', '2026-01-10')).toBe(true);
		expect(isYearOverYearWindow('2025-02-29', '2025-03-01')).toBe(false);
		expect(isYearOverYearWindow('2026-12-10', '2026-12-01')).toBe(false);
		expect(isYearOverYearWindow('2025-01-01', '2026-01-01')).toBe(false);
		expect(isYearOverYearWindow('2024-01-01', '2024-12-31')).toBe(true);
	});

	it('aligns December days across three years, preserving zeros and gaps and matching summary days', async () => {
		const db = createComparisonDb();
		const now = '2026-12-11T12:00:00Z';
		await db.insert(schema.enphaseEnergyTable).values(
			[
				['2026-12-01', 10000],
				['2026-12-03', 30000],
				['2025-12-01', 5000],
				['2025-12-02', 90000],
				['2025-12-03', 0],
				['2024-12-01', 2000],
				['2026-11-30', 999000]
			].map(([date, wh]) => ({
				system_id: 'enp_1',
				date: String(date),
				production_wh: Number(wh),
				created_at: now,
				updated_at: now
			}))
		);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values([
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2026-12-01T12:00:00',
				outdoor_temp_f: 30,
				estimated_kwh: null,
				comp_heat_1_sec: 300,
				comp_heat_2_sec: 300
			},
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2025-12-01T12:00:00',
				outdoor_temp_f: 40,
				estimated_kwh: 0
			}
		]);
		const windows = await getYearOverYear(db, site, '2026-12-01', '2026-12-03', 3);
		expect(windows.map((window) => window.year)).toEqual([2026, 2025, 2024]);
		expect(windows.map((window) => window.daily.map((day) => day.values[0]))).toEqual([
			[10, null, 30],
			[5, 90, 0],
			[2, null, null]
		]);
		expect(windows[1].daily[0].actualDate).toBe('2025-12-01');
		expect(windows[1].metrics[0]).toMatchObject({
			value: 95,
			days: 3,
			sharedDays: 2,
			delta: 35,
			changePct: 700
		});
		expect(windows[0].metrics.find((metric) => metric.key === 'hvac')?.value).toBeNull();
		expect(windows[1].metrics.find((metric) => metric.key === 'hvac')?.value).toBe(0);
		expect(windows[1].metrics.find((metric) => metric.key === 'temperature')).toMatchObject({
			delta: -10,
			changePct: null,
			sharedDays: 1
		});
		expect(windows[0].metrics.find((metric) => metric.key === 'hdd')?.value).toBe(35);
		expect(windows[0].metrics.find((metric) => metric.key === 'cdd')?.value).toBe(0);
		expect(windows[0].metrics.find((metric) => metric.key === 'runtime')?.value).toBeCloseTo(
			5 / 60
		);
		expect(windows[0].metrics.find((metric) => metric.key === 'home')?.value).toBeNull();
		expect(windows[2].expectedDays).toBe(3);
	});

	it('leaves February 29 missing in non-leap years rather than shifting March readings', async () => {
		const db = createComparisonDb();
		await db.insert(schema.enphaseEnergyTable).values(
			['2024-02-28', '2024-02-29', '2024-03-01', '2023-02-28', '2023-03-01'].map((date) => ({
				system_id: 'enp_1',
				date,
				production_wh: 1000,
				created_at: '2026-12-11T12:00:00Z',
				updated_at: '2026-12-11T12:00:00Z'
			}))
		);
		const windows = await getYearOverYear(db, site, '2024-02-28', '2024-03-01', 2);
		expect(windows[1].daily.map((day) => day.values[0])).toEqual([1, null, 1]);
		expect(windows[1].daily[2].actualDate).toBe('2023-03-01');
		expect(windows[1].expectedDays).toBe(2);
		expect(windows[1].metrics[0].sharedDays).toBe(2);
		expect(windows[1].metrics[0].delta).toBe(0);
		const leapDay = await getYearOverYear(db, site, '2024-02-29', '2024-02-29', 2);
		expect(leapDay[1].daily[0].values[0]).toBeNull();
		expect(leapDay[1].metrics[0].value).toBeNull();
		expect(leapDay[1].expectedDays).toBe(0);
	});

	it('bounds queries and returns explicit empty historical data', async () => {
		const db = createComparisonDb();
		await expect(getYearOverYear(db, site, '2026-12-01', '2026-12-10', 11)).rejects.toThrow(
			'Invalid year-over-year comparison window'
		);
		const windows = await getYearOverYear(db, site, '2026-12-01', '2026-12-10', 2);
		expect(windows[1].daily).toHaveLength(10);
		expect(
			windows[1].metrics.every((metric) => metric.value === null && metric.delta === null)
		).toBe(true);
	});
});

describe('Unified 4-Way Comparison Engine', () => {
	it('aligns Enphase, Tesla, UtilityAPI (UTC -> local timezone), and Ecobee across all 3 lenses', async () => {
		const db = createComparisonDb();
		const nowIso = '2026-07-16T12:00:00Z';

		// Enphase: 2026-07-15 -> 30.0 kWh
		await db.insert(schema.enphaseEnergyTable).values({
			system_id: 'enp_1',
			date: '2026-07-15',
			production_wh: 30000,
			created_at: nowIso,
			updated_at: nowIso
		});

		// Tesla: 2026-07-15 local (-04:00 EDT)
		// Solar: 29.0 kWh, Grid import: 10.0 kWh, Grid export: 12.0 kWh, Home load: 24.0 kWh
		await db.insert(schema.energyTable).values([
			{
				site_id: 'tesla_1',
				timestamp: '2026-07-15T12:00:00-04:00',
				solar_energy_exported: 29000,
				grid_energy_imported: 10000,
				grid_energy_exported_from_solar: 10000,
				grid_energy_exported_from_battery: 2000,
				consumer_energy_imported_from_grid: 10000,
				consumer_energy_imported_from_solar: 9000,
				consumer_energy_imported_from_battery: 5000,
				consumer_energy_imported_from_generator: 0
			}
		]);

		// UtilityAPI: UTC timestamps!
		// 2026-07-15T06:00:00Z -> 02:00 EDT on 2026-07-15 (fwd 5.0, rev 0)
		// 2026-07-16T02:00:00Z -> 22:00 EDT on 2026-07-15 (fwd 5.5, rev 11.5)
		// 2026-07-16T05:00:00Z -> 01:00 EDT on 2026-07-16 (should land on 2026-07-16, NOT 2026-07-15!)
		await db.insert(schema.utilityapiIntervalsTable).values([
			{
				meter_uid: 'util_1',
				site_id: 'site_1',
				start: '2026-07-15T06:00:00Z',
				end: '2026-07-15T07:00:00Z',
				fwd_kwh: 5.0,
				rev_kwh: 0,
				net_kwh: 5.0,
				created_at: nowIso
			},
			{
				meter_uid: 'util_1',
				site_id: 'site_1',
				start: '2026-07-16T02:00:00Z',
				end: '2026-07-16T03:00:00Z',
				fwd_kwh: 5.5,
				rev_kwh: 11.5,
				net_kwh: -6.0,
				created_at: nowIso
			},
			{
				meter_uid: 'util_1',
				site_id: 'site_1',
				start: '2026-07-16T05:00:00Z',
				end: '2026-07-16T06:00:00Z',
				fwd_kwh: 2.0,
				rev_kwh: 0,
				net_kwh: 2.0,
				created_at: nowIso
			}
		]);

		// Ecobee: 2026-07-15 -> 8.0 kWh total HVAC, avg outdoor 85°F
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values([
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2026-07-15T14:00:00',
				comp_cool_1_sec: 300,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: 300,
				outdoor_temp_f: 88,
				indoor_temp_f: 73,
				estimated_kwh: 5.0
			},
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2026-07-15T20:00:00',
				comp_cool_1_sec: 300,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: 300,
				outdoor_temp_f: 82,
				indoor_temp_f: 72,
				estimated_kwh: 3.0
			}
		]);

		const res = await getUnifiedComparison(db, {
			site: {
				id: 'site_1',
				name: 'Home',
				timezone: 'America/Detroit',
				tesla_site_id: 'tesla_1',
				enphase_system_id: 'enp_1',
				utilityapi_meter_uid: 'util_1',
				ecobee_thermostat_id: 'eco_1'
			},
			range: 'custom',
			startDate: '2026-07-15',
			endDate: '2026-07-16'
		});

		expect(res.daily).toHaveLength(2);
		const day15 = res.daily.find((d) => d.date === '2026-07-15')!;
		const day16 = res.daily.find((d) => d.date === '2026-07-16')!;

		// Lens 1: Solar
		expect(day15.enphaseSolarKwh).toBe(30);
		expect(day15.teslaSolarKwh).toBe(29);
		expect(day15.solarDeltaKwh).toBe(1);
		expect(day15.solarPctDiff).toBe(3.4);

		// Lens 2: Grid Meter (UtilityAPI UTC 2026-07-16T02:00Z folded into 2026-07-15 EDT!)
		expect(day15.utilityFwdKwh).toBe(10.5);
		expect(day15.teslaGridImportKwh).toBe(10);
		expect(day15.gridImportDeltaKwh).toBe(0.5);
		expect(day15.utilityRevKwh).toBe(11.5);
		expect(day15.teslaGridExportKwh).toBe(12);
		expect(day15.gridExportDeltaKwh).toBe(-0.5);

		expect(day16.utilityFwdKwh).toBe(2);

		// Lens 3: Home Load & HVAC
		expect(day15.homeLoadKwh).toBe(24);
		expect(day15.ecobeeHvacKwh).toBe(8);
		expect(day15.nonHvacBaseloadKwh).toBe(16);
		expect(day15.hvacSharePct).toBe(33.3);
		expect(day15.avgOutdoorTempF).toBe(85);
		expect(day15.hvacRuntimeMinutes).toBe(10);

		expect(res.summary.sources).toEqual({
			enphase: true,
			tesla: true,
			utilityapi: true,
			ecobee: true
		});
		expect(res.summary.solar.deltaKwh).toBe(1);
		expect(res.summary.grid.importDeltaKwh).toBe(0.5);
		expect(res.summary.hvac.hvacSharePct).toBe(33.3);
	});

	it('deduplicates overlapping Stage 1 + Stage 2 HVAC runtime seconds and falls back cleanly on invalid custom dates', async () => {
		const now = new Date('2026-07-16T12:00:00Z');
		const fallbackWindow = resolveComparisonWindow(
			'custom',
			'America/Detroit',
			'2026-99-99',
			'2026-02-31',
			now
		);
		expect(fallbackWindow).toEqual({
			range: '30d',
			startDate: '2026-06-17',
			endDate: '2026-07-16'
		});

		const db = createComparisonDb();
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values([
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2026-07-15T14:00:00',
				comp_cool_1_sec: 300,
				comp_cool_2_sec: 300,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: 300,
				outdoor_temp_f: 90,
				indoor_temp_f: 74,
				estimated_kwh: 0.41
			},
			{
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: '2026-07-15T14:05:00',
				comp_cool_1_sec: 0,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 300,
				comp_heat_2_sec: 120,
				aux_heat_1_sec: 60,
				fan_sec: 300,
				outdoor_temp_f: 60,
				indoor_temp_f: 70,
				estimated_kwh: 0.3
			}
		]);

		const res = await getUnifiedComparison(db, {
			site: {
				id: 'site_1',
				name: 'Home',
				timezone: 'America/Detroit',
				tesla_site_id: null,
				enphase_system_id: null,
				utilityapi_meter_uid: null,
				ecobee_thermostat_id: 'eco_1'
			},
			range: 'custom',
			startDate: '2026-07-15',
			endDate: '2026-07-16',
			now
		});

		expect(res.daily).toHaveLength(1);
		// Two 5-minute intervals capped at 300s each -> 600s = 10 minutes (not 18 minutes)
		expect(res.daily[0].hvacRuntimeMinutes).toBe(10);
	});
});
