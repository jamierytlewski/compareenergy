import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vite-plus/test';
import * as schema from '../../db/schema';
import { calibrateHvacWattageFromTesla } from './hvacCalibration';

function createCalibrationDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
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

describe('HVAC kW Auto-Calibration from Tesla 5-min Load', () => {
	it('recovers true fan, cool stage 1, cool stage 2, and heat stage 1 kW using robust median deltas', async () => {
		const db = createCalibrationDb();
		const baseKw = 0.8;
		const trueFanKw = 0.45;
		const trueCool1Kw = 3.2;
		const trueCool2Kw = 4.4;
		const trueHeat1Kw = 2.9;

		// Build 5-min intervals overnight starting 2026-07-15 00:00 (-04:00 EDT)
		const teslaRows: Array<typeof schema.energyTable.$inferInsert> = [];
		const ecobeeRows: Array<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert> = [];

		const pushPair = (
			minuteOffset: number,
			totalKw: number,
			eco: Partial<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert>
		) => {
			const totalMinutes = minuteOffset;
			const day = 15 + Math.floor(totalMinutes / (24 * 60));
			const rem = totalMinutes % (24 * 60);
			const hh = String(Math.floor(rem / 60)).padStart(2, '0');
			const mm = String(rem % 60).padStart(2, '0');
			const dd = String(day).padStart(2, '0');

			const wh = (totalKw / 12) * 1000;
			teslaRows.push({
				site_id: 'tesla_1',
				timestamp: `2026-07-${dd}T${hh}:${mm}:00-04:00`,
				consumer_energy_imported_from_grid: wh * 0.6,
				consumer_energy_imported_from_battery: wh * 0.4,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_1',
				site_id: 'site_1',
				timestamp: `2026-07-${dd}T${hh}:${mm}:00`,
				comp_cool_1_sec: eco.comp_cool_1_sec ?? 0,
				comp_cool_2_sec: eco.comp_cool_2_sec ?? 0,
				comp_heat_1_sec: eco.comp_heat_1_sec ?? 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: eco.fan_sec ?? 0,
				outdoor_temp_f: 74,
				indoor_temp_f: 72,
				estimated_kwh: 0
			});
		};

		let m = 0;
		// Window 1: Idle + 8 fan-only intervals + 1 outlier spike
		for (let i = 0; i < 6; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}
		for (let i = 0; i < 8; i++) {
			const kw = i === 4 ? baseKw + trueFanKw + 6.0 : baseKw + trueFanKw; // 1 appliance spike
			pushPair(m, kw, { fan_sec: 300 });
			m += 5;
		}
		for (let i = 0; i < 6; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}

		// Window 2: 22 Cool Stage 1 intervals (with fan running)
		m = 120;
		for (let i = 0; i < 6; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}
		for (let i = 0; i < 22; i++) {
			pushPair(m, baseKw + trueCool1Kw + trueFanKw, { comp_cool_1_sec: 300, fan_sec: 300 });
			m += 5;
		}
		for (let i = 0; i < 6; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}

		// Window 3: 6 Cool Stage 2 intervals
		m = 360;
		for (let i = 0; i < 4; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}
		for (let i = 0; i < 6; i++) {
			pushPair(m, baseKw + trueCool2Kw + trueFanKw, { comp_cool_2_sec: 300, fan_sec: 300 });
			m += 5;
		}
		for (let i = 0; i < 4; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}

		// Window 4: 4 Heat Stage 1 intervals (low confidence < 5)
		m = 1440;
		for (let i = 0; i < 4; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}
		for (let i = 0; i < 4; i++) {
			pushPair(m, baseKw + trueHeat1Kw + trueFanKw, { comp_heat_1_sec: 300, fan_sec: 300 });
			m += 5;
		}
		for (let i = 0; i < 4; i++) {
			pushPair(m, baseKw, {});
			m += 5;
		}

		await db.insert(schema.energyTable).values(teslaRows);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values(ecobeeRows);

		const result = await calibrateHvacWattageFromTesla(
			db,
			'site_1',
			'tesla_1',
			'eco_1',
			'America/Detroit'
		);

		expect(result.matchedIntervals).toBe(teslaRows.length);
		expect(result.fan_kw).toBeCloseTo(trueFanKw, 2);
		expect(result.cool_stage1_kw).toBeCloseTo(trueCool1Kw, 2);
		expect(result.cool_stage2_kw).toBeCloseTo(trueCool2Kw, 2);
		expect(result.heat_stage1_kw).toBeCloseTo(trueHeat1Kw, 2);

		expect(result.stages.cool_stage1.confidence).toBe('high');
		expect(result.stages.cool_stage2.confidence).toBe('medium');
		expect(result.stages.fan.confidence).toBe('medium');
		expect(result.stages.heat_stage1.confidence).toBe('low');
		expect(result.overallConfidence).toBe('high');
	});

	it('returns null estimates with low confidence when no overlapping intervals exist', async () => {
		const db = createCalibrationDb();
		const result = await calibrateHvacWattageFromTesla(db, 'site_1', 'tesla_1', 'eco_1');
		expect(result.matchedIntervals).toBe(0);
		expect(result.cool_stage1_kw).toBeNull();
		expect(result.fan_kw).toBeNull();
		expect(result.overallConfidence).toBe('low');
	});

	it('scales 30-minute Tesla intervals using 3600 / 1800 instead of 12x inflation', async () => {
		const db = createCalibrationDb();
		const baseKw = 0.8;
		const trueCool1Kw = 3.2;
		const trueFanKw = 0.4;

		const teslaRows: Array<typeof schema.energyTable.$inferInsert> = [];
		const ecobeeRows: Array<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert> = [];

		// 12 intervals spaced 30 minutes apart (00:00 to 05:30): 6 idle, 6 cool1+fan
		for (let i = 0; i < 12; i++) {
			const totalMinutes = i * 30;
			const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
			const mm = String(totalMinutes % 60).padStart(2, '0');
			const isCool = i >= 3 && i <= 8;
			const kw = isCool ? baseKw + trueCool1Kw + trueFanKw : baseKw;

			// 30-minute energy in Wh = (kw / 2) * 1000
			teslaRows.push({
				site_id: 'tesla_30m',
				timestamp: `2026-07-15T${hh}:${mm}:00-04:00`,
				consumer_energy_imported_from_grid: (kw / 2) * 1000,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_30m',
				site_id: 'site_30m',
				timestamp: `2026-07-15T${hh}:${mm}:00`,
				comp_cool_1_sec: isCool ? 300 : 0,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: isCool ? 300 : 0,
				outdoor_temp_f: 75,
				indoor_temp_f: 72,
				estimated_kwh: 0
			});
		}

		await db.insert(schema.energyTable).values(teslaRows);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values(ecobeeRows);

		const result = await calibrateHvacWattageFromTesla(
			db,
			'site_30m',
			'tesla_30m',
			'eco_30m',
			'America/Detroit'
		);

		expect(result.matchedIntervals).toBe(12);
		expect(result.cool_stage1_kw).toBeCloseTo(trueCool1Kw, 2);
	});

	it('auto-detects +10 min Ecobee-to-Tesla lag on short cooling cycles', async () => {
		const db = createCalibrationDb();
		const baseKw = 0.75;
		const trueFanKw = 0.4;
		const trueCool1Kw = 1.55;

		// Build 5-min timeline across 2026-07-15 overnight (5 cycles, 15 intervals each)
		const timeline: Array<{
			cool1Sec: number;
			fanSec: number;
			hvacKw: number;
		}> = [];

		for (let cycle = 0; cycle < 5; cycle++) {
			for (let i = 0; i < 6; i++) timeline.push({ cool1Sec: 0, fanSec: 0, hvacKw: 0 });
			for (let i = 0; i < 3; i++) {
				timeline.push({ cool1Sec: 300, fanSec: 300, hvacKw: trueCool1Kw + trueFanKw });
			}
			timeline.push({
				cool1Sec: 120,
				fanSec: 150,
				hvacKw: (120 / 300) * trueCool1Kw + (150 / 300) * trueFanKw
			});
			for (let i = 0; i < 6; i++) timeline.push({ cool1Sec: 0, fanSec: 0, hvacKw: 0 });
		}

		const teslaRows: Array<typeof schema.energyTable.$inferInsert> = [];
		const ecobeeRows: Array<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert> = [];

		for (let idx = 0; idx < timeline.length; idx++) {
			const totalMinutes = idx * 5;
			const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
			const mm = String(totalMinutes % 60).padStart(2, '0');

			// Tesla load reflects HVAC power from 2 buckets (+10 min) earlier
			const laggedHvacKw = idx >= 2 ? timeline[idx - 2].hvacKw : 0;
			const totalKw = baseKw + laggedHvacKw;

			teslaRows.push({
				site_id: 'tesla_lag',
				timestamp: `2026-07-15T${hh}:${mm}:00-04:00`,
				consumer_energy_imported_from_grid: (totalKw / 12) * 1000,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_lag',
				site_id: 'site_lag',
				timestamp: `2026-07-15T${hh}:${mm}:00`,
				comp_cool_1_sec: timeline[idx].cool1Sec,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: timeline[idx].fanSec,
				outdoor_temp_f: 76,
				indoor_temp_f: 72,
				estimated_kwh: 0
			});
		}

		await db.insert(schema.energyTable).values(teslaRows);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values(ecobeeRows);

		const result = await calibrateHvacWattageFromTesla(
			db,
			'site_lag',
			'tesla_lag',
			'eco_lag',
			'America/Detroit'
		);

		expect(result.detectedLagMinutes).toBe(10);
		expect(result.cool_stage1_kw).not.toBeNull();
		expect(Math.abs((result.cool_stage1_kw ?? 0) - trueCool1Kw)).toBeLessThan(0.1);
		expect(['medium', 'high']).toContain(result.stages.cool_stage1.confidence);
	});

	it('calibrates blower fan_kw from gas furnace aux runs when auxIsGas is true', async () => {
		const db = createCalibrationDb();
		const baseKw = 0.5;
		const trueFanKw = 0.42;

		const timeline: Array<{ auxSec: number; fanSec: number; hvacKw: number }> = [];
		for (let cycle = 0; cycle < 6; cycle++) {
			for (let i = 0; i < 5; i++) timeline.push({ auxSec: 0, fanSec: 0, hvacKw: 0 });
			for (let i = 0; i < 2; i++) timeline.push({ auxSec: 300, fanSec: 300, hvacKw: trueFanKw });
			for (let i = 0; i < 5; i++) timeline.push({ auxSec: 0, fanSec: 0, hvacKw: 0 });
		}

		const teslaRows: Array<typeof schema.energyTable.$inferInsert> = [];
		const ecobeeRows: Array<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert> = [];

		for (let idx = 0; idx < timeline.length; idx++) {
			const totalMinutes = idx * 5;
			const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
			const mm = String(totalMinutes % 60).padStart(2, '0');

			const laggedHvacKw = idx >= 2 ? timeline[idx - 2].hvacKw : 0;
			const totalKw = baseKw + laggedHvacKw;

			teslaRows.push({
				site_id: 'tesla_gas',
				timestamp: `2026-11-25T${hh}:${mm}:00-05:00`,
				consumer_energy_imported_from_grid: (totalKw / 12) * 1000,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_gas',
				site_id: 'site_gas',
				timestamp: `2026-11-25T${hh}:${mm}:00`,
				comp_cool_1_sec: 0,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: timeline[idx].auxSec,
				fan_sec: timeline[idx].fanSec,
				outdoor_temp_f: 32,
				indoor_temp_f: 67,
				estimated_kwh: 0
			});
		}

		await db.insert(schema.energyTable).values(teslaRows);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values(ecobeeRows);

		const withGas = await calibrateHvacWattageFromTesla(
			db,
			'site_gas',
			'tesla_gas',
			'eco_gas',
			'America/Detroit',
			{ auxIsGas: true }
		);
		expect(withGas.detectedLagMinutes).toBe(10);
		expect(withGas.fan_kw).toBeCloseTo(trueFanKw, 2);

		const withoutGas = await calibrateHvacWattageFromTesla(
			db,
			'site_gas',
			'tesla_gas',
			'eco_gas',
			'America/Detroit',
			{ auxIsGas: false }
		);
		expect(withoutGas.fan_kw).toBeNull();
	});

	it('includes prior cooling season beyond 120 days when calibrating in winter', async () => {
		const db = createCalibrationDb();
		const baseKw = 0.7;
		const trueFanKw = 0.4;
		const trueCool1Kw = 1.6;

		const teslaRows: Array<typeof schema.energyTable.$inferInsert> = [];
		const ecobeeRows: Array<typeof schema.ecobeeRuntimeIntervalsTable.$inferInsert> = [];

		// July 2026 cooling window (~145 days prior to Dec 7)
		for (let idx = 0; idx < 22; idx++) {
			const totalMinutes = idx * 5;
			const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
			const mm = String(totalMinutes % 60).padStart(2, '0');
			const isCool = idx >= 6 && idx < 14;
			const totalKw = isCool ? baseKw + trueCool1Kw + trueFanKw : baseKw;

			teslaRows.push({
				site_id: 'tesla_season',
				timestamp: `2026-07-15T${hh}:${mm}:00-04:00`,
				consumer_energy_imported_from_grid: (totalKw / 12) * 1000,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_season',
				site_id: 'site_season',
				timestamp: `2026-07-15T${hh}:${mm}:00`,
				comp_cool_1_sec: isCool ? 300 : 0,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: 0,
				fan_sec: isCool ? 300 : 0,
				outdoor_temp_f: 80,
				indoor_temp_f: 73,
				estimated_kwh: 0
			});
		}

		// Dec 2026 winter rows (heating/idle only)
		for (let idx = 0; idx < 18; idx++) {
			const totalMinutes = idx * 5;
			const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
			const mm = String(totalMinutes % 60).padStart(2, '0');
			const isHeat = idx >= 6 && idx < 12;
			const totalKw = isHeat ? 0.5 + trueFanKw : 0.5;

			teslaRows.push({
				site_id: 'tesla_season',
				timestamp: `2026-12-07T${hh}:${mm}:00-05:00`,
				consumer_energy_imported_from_grid: (totalKw / 12) * 1000,
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 0,
				consumer_energy_imported_from_generator: 0
			});

			ecobeeRows.push({
				thermostat_id: 'eco_season',
				site_id: 'site_season',
				timestamp: `2026-12-07T${hh}:${mm}:00`,
				comp_cool_1_sec: 0,
				comp_cool_2_sec: 0,
				comp_heat_1_sec: 0,
				comp_heat_2_sec: 0,
				aux_heat_1_sec: isHeat ? 300 : 0,
				fan_sec: isHeat ? 300 : 0,
				outdoor_temp_f: 30,
				indoor_temp_f: 66,
				estimated_kwh: 0
			});
		}

		await db.insert(schema.energyTable).values(teslaRows);
		await db.insert(schema.ecobeeRuntimeIntervalsTable).values(ecobeeRows);

		const result = await calibrateHvacWattageFromTesla(
			db,
			'site_season',
			'tesla_season',
			'eco_season',
			'America/Detroit',
			{ auxIsGas: true }
		);

		expect(result.fan_kw).toBeCloseTo(trueFanKw, 2);
		expect(result.cool_stage1_kw).toBeCloseTo(trueCool1Kw, 1);
	});
});
