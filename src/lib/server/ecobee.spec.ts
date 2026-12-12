import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../db/schema';

vi.mock('cloudflare:workers', () => ({
	env: {
		ECOBEE_API_KEY: 'ecobee-test-key'
	}
}));

import {
	buildEcobeeDateChunks,
	computeEstimatedHvacKwh,
	DEFAULT_HVAC_PROFILE,
	exchangeEcobeePin,
	fetchEcobeeRuntimeRange,
	fetchEcobeeThermostats,
	normalizeEcobeeTempF,
	parseEcobeeCsv,
	parseEcobeeRuntimeReportRows,
	recalculateEcobeeEstimatedKwh,
	requestEcobeePin
} from './ecobee';

function createEcobeeD1TestDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE sites (
			id text PRIMARY KEY NOT NULL,
			user_id text NOT NULL,
			name text NOT NULL,
			timezone text DEFAULT 'America/Detroit' NOT NULL,
			utility_name text,
			tesla_site_id text,
			enphase_system_id text,
			utilityapi_meter_uid text,
			ecobee_thermostat_id text,
			created_at text NOT NULL,
			updated_at text NOT NULL
		);
		CREATE TABLE provider_connections (
			id text PRIMARY KEY NOT NULL,
			user_id text NOT NULL,
			site_id text,
			provider text NOT NULL,
			external_account_id text,
			access_token text NOT NULL,
			refresh_token text,
			expires_at integer,
			last_sync_at text,
			metadata_json text,
			created_at text NOT NULL,
			updated_at text NOT NULL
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
		CREATE UNIQUE INDEX ecobee_thermostat_timestamp_unique ON ecobee_runtime_intervals (thermostat_id, timestamp);
		CREATE TABLE hvac_equipment_profiles (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			site_id text NOT NULL,
			cool_stage1_kw real DEFAULT 3.5 NOT NULL,
			cool_stage2_kw real DEFAULT 4.5 NOT NULL,
			heat_stage1_kw real DEFAULT 3 NOT NULL,
			heat_stage2_kw real DEFAULT 4 NOT NULL,
			aux_is_gas integer DEFAULT 1 NOT NULL,
			aux_electric_kw real DEFAULT 0 NOT NULL,
			fan_kw real DEFAULT 0.4 NOT NULL,
			updated_at text NOT NULL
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

	return { db: drizzle(d1Mock as unknown as D1Database, { schema }), sqlite };
}

describe('Ecobee service', () => {
	it('never recalculates or reassigns another site or ownerless thermostat rows', async () => {
		const { db, sqlite } = createEcobeeD1TestDb();
		sqlite
			.prepare(`
			INSERT INTO ecobee_runtime_intervals (thermostat_id, site_id, timestamp, comp_cool_1_sec, estimated_kwh)
			VALUES (?, ?, ?, 300, 99)
		`)
			.run('shared', 'site_1', '2026-07-01T12:00:00');
		sqlite
			.prepare(`
			INSERT INTO ecobee_runtime_intervals (thermostat_id, site_id, timestamp, estimated_kwh)
			VALUES ('shared', 'site_2', '2026-07-01T12:05:00', 88),
			       ('shared', NULL, '2026-07-01T12:10:00', 77)
		`)
			.run();
		await recalculateEcobeeEstimatedKwh(db, 'site_1', DEFAULT_HVAC_PROFILE, 'shared');
		const rows = sqlite
			.prepare('SELECT site_id, estimated_kwh FROM ecobee_runtime_intervals ORDER BY timestamp')
			.all();
		expect(rows).toEqual([
			{ site_id: 'site_1', estimated_kwh: expect.any(Number) },
			{ site_id: 'site_2', estimated_kwh: 88 },
			{ site_id: null, estimated_kwh: 77 }
		]);
		expect(rows[0]).not.toEqual({ site_id: 'site_1', estimated_kwh: 99 });
		sqlite.close();
	});
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('requests PIN, exchanges code, and discovers thermostats', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					ecobeePin: 'abcd-1234',
					code: 'auth_code_xyz',
					scope: 'smartRead',
					expires_in: 9,
					interval: 30
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					access_token: 'eco_access_1',
					refresh_token: 'eco_refresh_1',
					expires_in: 3600,
					token_type: 'Bearer'
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					thermostatList: [{ identifier: '512345678901', name: 'Main Floor' }]
				})
			});
		globalThis.fetch = fetchMock;

		const pin = await requestEcobeePin();
		expect(pin.ecobeePin).toBe('abcd-1234');
		expect(fetchMock.mock.calls[0][0]).toContain('response_type=ecobeePin');
		expect(fetchMock.mock.calls[0][0]).toContain('client_id=ecobee-test-key');

		const tokens = await exchangeEcobeePin(undefined, pin.code);
		expect(tokens.access_token).toBe('eco_access_1');

		const thermostats = await fetchEcobeeThermostats(tokens.access_token);
		expect(thermostats).toEqual([{ identifier: '512345678901', name: 'Main Floor' }]);
	});

	it('normalizes Ecobee API tenths of °F vs formatted °F and CSV temperatures cleanly', () => {
		expect(normalizeEcobeeTempF('725', { source: 'api' })).toBe(72.5);
		expect(normalizeEcobeeTempF(680, { source: 'api' })).toBe(68.0);
		expect(normalizeEcobeeTempF('72.5', { source: 'api' })).toBe(72.5);
		expect(normalizeEcobeeTempF('-50', { source: 'api', forceTenths: true })).toBe(-5.0);
		expect(normalizeEcobeeTempF('72', { source: 'api' })).toBe(72.0);
		expect(normalizeEcobeeTempF('720', { source: 'csv' })).toBe(720);
		expect(normalizeEcobeeTempF('34.8', { source: 'csv' })).toBe(34.8);
		expect(normalizeEcobeeTempF('', { source: 'api' })).toBeNull();
		expect(normalizeEcobeeTempF(null, { source: 'api' })).toBeNull();
	});

	it('splits multi-month and 540-day ranges into <=31-day chunks', () => {
		const chunks = buildEcobeeDateChunks('2025-01-01', '2026-06-24', 31);
		expect(chunks.length).toBeGreaterThan(15);
		expect(chunks[0]).toEqual({ startDate: '2025-01-01', endDate: '2025-01-31' });
		expect(chunks[1]).toEqual({ startDate: '2025-02-01', endDate: '2025-03-03' });
		expect(chunks[chunks.length - 1].endDate).toBe('2026-06-24');

		for (const c of chunks) {
			const days =
				(new Date(`${c.endDate}T00:00:00Z`).getTime() -
					new Date(`${c.startDate}T00:00:00Z`).getTime()) /
					86400000 +
				1;
			expect(days).toBeLessThanOrEqual(31);
			expect(days).toBeGreaterThanOrEqual(1);
		}
	});

	it('parses runtimeReport rows with tenths-of-°F detection and computes estimated_kwh', () => {
		const parsed = parseEcobeeRuntimeReportRows(
			{
				columns:
					'date,time,compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
				rowList: [
					'2026-07-15,14:00:00,300,0,0,0,0,300,885,730',
					'2026-07-15,14:05:00,0,0,0,0,300,300,120,695'
				]
			},
			'therm_1',
			DEFAULT_HVAC_PROFILE,
			'site_1'
		);

		expect(parsed).toHaveLength(2);
		expect(parsed[0].timestamp).toBe('2026-07-15T14:00:00');
		expect(parsed[0].outdoor_temp_f).toBe(88.5);
		expect(parsed[0].indoor_temp_f).toBe(73.0);
		// (300/3600)*3.5 + (300/3600)*0.4 = 3.9/12 = 0.325 kWh
		expect(parsed[0].estimated_kwh).toBeCloseTo(0.325, 4);

		// Gas aux (aux_is_gas = 1): only electric blower fan counts!
		expect(parsed[1].outdoor_temp_f).toBe(12.0);
		expect(parsed[1].estimated_kwh).toBeCloseTo(0.4 / 12, 4);
	});

	it('parses Ecobee Web Portal CSV exports with preamble metadata lines', () => {
		const csv = [
			'# Thermostat: Home Main',
			'# Exported: 2026-07-16',
			'Date,Time,System Setting,System Mode,Calendar Event,Program Mode,Cool Stage 1 (sec),Cool Stage 2 (sec),Heat Stage 1 (sec),Heat Stage 2 (sec),Aux Heat 1 (sec),Fan (sec),Outdoor Temp (F),Thermostat Temperature (F)',
			'2026-07-15,15:00:00,cool,compressorCoolStage1On,none,Home,300,0,0,0,0,300,91.2,74.0',
			'2026-07-15,15:05:00,cool,off,none,Home,0,0,0,0,0,0,91.0,74.1'
		].join('\n');

		const rows = parseEcobeeCsv(csv, 'csv-therm', {
			...DEFAULT_HVAC_PROFILE,
			aux_is_gas: 0,
			aux_electric_kw: 8
		});

		expect(rows).toHaveLength(2);
		expect(rows[0].comp_cool_1_sec).toBe(300);
		expect(rows[0].fan_sec).toBe(300);
		expect(rows[0].outdoor_temp_f).toBe(91.2);
		expect(rows[0].indoor_temp_f).toBe(74.0);
		expect(rows[0].estimated_kwh).toBeCloseTo(0.325, 4);
		expect(rows[1].estimated_kwh).toBe(0);
	});

	it('auto-refreshes expired Ecobee token, chunks 45 days into 2 API calls, and recalculates SQL kWh', async () => {
		const { db, sqlite } = createEcobeeD1TestDb();
		const nowIso = new Date().toISOString();

		await db.insert(schema.providerConnectionsTable).values({
			id: 'conn_eco_1',
			user_id: 'user_1',
			site_id: 'site_1',
			provider: 'ecobee',
			external_account_id: 'therm_1',
			access_token: 'expired_access',
			refresh_token: 'valid_refresh',
			expires_at: Math.floor(Date.now() / 1000) - 60,
			created_at: nowIso,
			updated_at: nowIso
		});

		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					access_token: 'fresh_access',
					refresh_token: 'fresh_refresh',
					expires_in: 3600,
					token_type: 'Bearer'
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					columns:
						'date,time,compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
					reportList: [
						{
							thermostatIdentifier: 'therm_1',
							rowList: ['2026-06-01,12:00:00,300,0,0,0,0,300,82.0,72.0']
						}
					]
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					columns:
						'date,time,compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
					reportList: [
						{
							thermostatIdentifier: 'therm_1',
							rowList: ['2026-07-05,12:00:00,0,300,0,0,0,300,90.5,73.5']
						}
					]
				})
			});
		globalThis.fetch = fetchMock;

		const res = await fetchEcobeeRuntimeRange(db, {
			userId: 'user_1',
			thermostatId: 'therm_1',
			siteId: 'site_1',
			startDate: '2026-06-01',
			endDate: '2026-07-15'
		});

		expect(res.chunksProcessed).toBe(2);
		expect(res.syncedCount).toBe(2);
		expect(fetchMock).toHaveBeenCalledTimes(3);

		// Update equipment profile and recalculate in SQL
		const newProfile = {
			...DEFAULT_HVAC_PROFILE,
			cool_stage1_kw: 4.0,
			fan_kw: 0.5
		};
		await recalculateEcobeeEstimatedKwh(db, 'site_1', newProfile, 'therm_1');

		const row = sqlite
			.prepare('SELECT estimated_kwh FROM ecobee_runtime_intervals WHERE timestamp = ?')
			.get('2026-06-01T12:00:00') as { estimated_kwh: number };
		expect(row.estimated_kwh).toBeCloseTo(
			computeEstimatedHvacKwh(
				{
					comp_cool_1_sec: 300,
					comp_cool_2_sec: 0,
					comp_heat_1_sec: 0,
					comp_heat_2_sec: 0,
					aux_heat_1_sec: 0,
					fan_sec: 300
				},
				newProfile
			),
			4
		);
	});

	it('prepends date,time when omitted in runtimeReport columns, avoids Stage 1+2 double-count, and prioritizes exact CSV headers', () => {
		const reportRows = parseEcobeeRuntimeReportRows(
			{
				columns: 'compCool1,compCool2,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
				rowList: ['2026-07-15,14:00:00,300,300,0,0,0,300,900,740']
			},
			'therm_1',
			DEFAULT_HVAC_PROFILE,
			'site_1'
		);
		expect(reportRows).toHaveLength(1);
		expect(reportRows[0].comp_cool_1_sec).toBe(300);
		expect(reportRows[0].comp_cool_2_sec).toBe(300);
		// Stage 2 active full 300s must not double-count Stage 1 (cool2 4.5 + fan 0.4 = 4.9/12)
		expect(reportRows[0].estimated_kwh).toBeCloseTo(4.9 / 12, 4);

		const csvWithMisleadingPartialColumns = [
			'Program Date Note,Program Time Mode,Date,Time,Cool Stage 1 Runtime,Cool Stage 1 (sec),Fan (sec),Outdoor Temp (F),Thermostat Temperature (F)',
			'ignored,ignored,2026-07-16,12:00:00,999,300,300,88.0,73.0'
		].join('\n');
		const csvRows = parseEcobeeCsv(
			csvWithMisleadingPartialColumns,
			'therm_1',
			DEFAULT_HVAC_PROFILE
		);
		expect(csvRows).toHaveLength(1);
		expect(csvRows[0].timestamp).toBe('2026-07-16T12:00:00');
		expect(csvRows[0].comp_cool_1_sec).toBe(300);
	});

	it('returns 0 instead of falling back to positional indices when compCool2 is omitted from report.columns', () => {
		const rows = parseEcobeeRuntimeReportRows(
			{
				columns: 'date,time,compCool1,compHeat1,compHeat2,auxHeat1,fan,outdoorTemp,zoneAveTemp',
				rowList: ['2026-01-15,08:00:00,0,300,0,0,300,25.0,69.5']
			},
			'therm_1',
			DEFAULT_HVAC_PROFILE,
			'site_1'
		);

		expect(rows).toHaveLength(1);
		expect(rows[0].comp_cool_1_sec).toBe(0);
		expect(rows[0].comp_cool_2_sec).toBe(0);
		expect(rows[0].comp_heat_1_sec).toBe(300);
		expect(rows[0].fan_sec).toBe(300);
		expect(rows[0].outdoor_temp_f).toBe(25);
		expect(rows[0].indoor_temp_f).toBe(69.5);
	});
});
