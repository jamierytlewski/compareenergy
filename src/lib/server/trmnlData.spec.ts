import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../db/schema';

vi.mock('cloudflare:workers', () => ({
	env: {}
}));

import { buildTrmnlRecipePayload, normalizeRecipeRange } from './trmnlData.ts';

function createTestDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE user (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			email TEXT NOT NULL UNIQUE,
			email_verified INTEGER NOT NULL DEFAULT 0,
			image TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		);
		CREATE TABLE sites (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			name TEXT NOT NULL,
			timezone TEXT NOT NULL DEFAULT 'America/Detroit',
			utility_name TEXT,
			tesla_site_id TEXT,
			enphase_system_id TEXT,
			utilityapi_meter_uid TEXT,
			ecobee_thermostat_id TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE user_energy_sites (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_email TEXT NOT NULL,
			site_id TEXT NOT NULL,
			site_name TEXT
		);
		CREATE TABLE enphase_tokens (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_email TEXT,
			system_id TEXT,
			system_name TEXT,
			access_token TEXT NOT NULL,
			refresh_token TEXT NOT NULL,
			expires_at INTEGER,
			last_sync_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE provider_connections (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			site_id TEXT,
			provider TEXT NOT NULL,
			external_account_id TEXT,
			access_token TEXT NOT NULL,
			refresh_token TEXT,
			expires_at INTEGER,
			last_sync_at TEXT,
			metadata_json TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE tesla_energy_table (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			site_id TEXT NOT NULL,
			timestamp TEXT NOT NULL,
			solar_energy_exported REAL,
			generator_energy_exported REAL,
			grid_energy_imported REAL,
			grid_services_energy_imported REAL,
			grid_services_energy_exported REAL,
			grid_energy_exported_from_solar REAL,
			grid_energy_exported_from_generator REAL,
			grid_energy_exported_from_battery REAL,
			battery_energy_exported REAL,
			battery_energy_imported_from_grid REAL,
			battery_energy_imported_from_solar REAL,
			battery_energy_imported_from_generator REAL,
			consumer_energy_imported_from_grid REAL,
			consumer_energy_imported_from_solar REAL,
			consumer_energy_imported_from_battery REAL,
			consumer_energy_imported_from_generator REAL
		);
		CREATE TABLE enphase_energy_table (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			system_id TEXT NOT NULL,
			date TEXT NOT NULL,
			production_wh REAL NOT NULL,
			micro_production_wh REAL,
			meter_production_wh REAL,
			last_report_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE utilityapi_intervals (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			meter_uid TEXT NOT NULL,
			site_id TEXT,
			start TEXT NOT NULL,
			end TEXT NOT NULL,
			fwd_kwh REAL,
			rev_kwh REAL,
			net_kwh REAL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE ecobee_runtime_intervals (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			thermostat_id TEXT NOT NULL,
			site_id TEXT,
			timestamp TEXT NOT NULL,
			comp_cool_1_sec INTEGER NOT NULL DEFAULT 0,
			comp_cool_2_sec INTEGER NOT NULL DEFAULT 0,
			comp_heat_1_sec INTEGER NOT NULL DEFAULT 0,
			comp_heat_2_sec INTEGER NOT NULL DEFAULT 0,
			aux_heat_1_sec INTEGER NOT NULL DEFAULT 0,
			fan_sec INTEGER NOT NULL DEFAULT 0,
			outdoor_temp_f REAL,
			indoor_temp_f REAL,
			estimated_kwh REAL
		);
		CREATE TABLE system_financial_settings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			site_id TEXT NOT NULL UNIQUE,
			user_email TEXT,
			net_system_cost REAL,
			install_date TEXT,
			notes TEXT
		);
		CREATE TABLE utility_bills (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			site_id TEXT NOT NULL,
			user_email TEXT,
			start_date TEXT NOT NULL,
			end_date TEXT NOT NULL,
			season TEXT NOT NULL,
			meter_number TEXT,
			interval_usage_kwh REAL,
			generated_usage_kwh REAL,
			total_electric_billed REAL,
			generation_credit_applied REAL,
			carry_forward_credit REAL,
			calculated_avoided_cost REAL,
			calculated_export_credit REAL,
			calculated_net_savings REAL,
			counterfactual_bill REAL,
			pdf_filename TEXT,
			r2_object_key TEXT,
			parser_used TEXT,
			raw_extracted_json TEXT,
			created_at TEXT NOT NULL
		);
	`);

	return drizzle(sqlite, { schema }) as unknown as Parameters<typeof buildTrmnlRecipePayload>[0];
}

describe('buildTrmnlRecipePayload', () => {
	it('normalizes supported recipe ranges', () => {
		expect(normalizeRecipeRange('7d')).toBe('7d');
		expect(normalizeRecipeRange('30d')).toBe('30d');
		expect(normalizeRecipeRange('90d')).toBe('90d');
		expect(normalizeRecipeRange('year')).toBe('7d');
		expect(normalizeRecipeRange(null)).toBe('7d');
	});

	it('aggregates 4-way telemetry and payback metrics into flat merge_variables', async () => {
		const db = createTestDb();
		const now = new Date('2026-07-15T16:00:00Z');
		const nowIso = now.toISOString();

		await db.insert(schema.user).values({
			id: 'u1',
			name: 'Jamie',
			email: 'jamie@example.com',
			emailVerified: true,
			createdAt: now,
			updatedAt: now
		});

		await db.insert(schema.sitesTable).values({
			id: 'site-1',
			user_id: 'u1',
			name: 'Michigan Home',
			timezone: 'America/Detroit',
			tesla_site_id: 'tesla-1',
			enphase_system_id: 'enp-1',
			utilityapi_meter_uid: 'util-1',
			ecobee_thermostat_id: 'eco-1',
			created_at: nowIso,
			updated_at: nowIso
		});

		await db.insert(schema.enphaseEnergyTable).values({
			system_id: 'enp-1',
			date: '2026-07-15',
			production_wh: 32500,
			created_at: nowIso,
			updated_at: nowIso
		});

		await db.insert(schema.energyTable).values({
			site_id: 'tesla-1',
			timestamp: '2026-07-15T12:00:00-04:00',
			solar_energy_exported: 30000,
			grid_energy_imported: 4000,
			grid_energy_exported_from_solar: 12000,
			grid_energy_exported_from_battery: 1000,
			consumer_energy_imported_from_grid: 4000,
			consumer_energy_imported_from_solar: 14000,
			consumer_energy_imported_from_battery: 4000,
			consumer_energy_imported_from_generator: 0
		});

		await db.insert(schema.utilityapiIntervalsTable).values({
			meter_uid: 'util-1',
			site_id: 'site-1',
			start: '2026-07-15T12:00:00-04:00',
			end: '2026-07-15T12:15:00-04:00',
			fwd_kwh: 4.4,
			rev_kwh: 12.8,
			net_kwh: -8.4,
			created_at: nowIso
		});

		await db.insert(schema.ecobeeRuntimeIntervalsTable).values({
			thermostat_id: 'eco-1',
			site_id: 'site-1',
			timestamp: '2026-07-15T12:00:00-04:00',
			comp_cool_1_sec: 300,
			fan_sec: 300,
			outdoor_temp_f: 84,
			estimated_kwh: 8.5
		});

		await db.insert(schema.systemFinancialSettingsTable).values({
			site_id: 'tesla-1',
			user_email: 'jamie@example.com',
			net_system_cost: 20000
		});

		await db.insert(schema.utilityBillsTable).values({
			site_id: 'tesla-1',
			user_email: 'jamie@example.com',
			start_date: '2026-06-01',
			end_date: '2026-06-30',
			season: 'Summer',
			total_electric_billed: 35,
			calculated_avoided_cost: 160,
			calculated_export_credit: 40,
			calculated_net_savings: 200,
			created_at: nowIso
		});

		const payload = await buildTrmnlRecipePayload(
			db,
			{ id: 'u1', email: 'jamie@example.com', name: 'Jamie' },
			{ range: '7d', fetchLiveBattery: false, now }
		);

		expect(payload.site_name).toBe('Michigan Home');
		expect(payload.latest_date).toBe('2026-07-15');
		expect(payload.powerwall.solar_produced_kwh).toBe(30);
		expect(payload.powerwall.energy_used_kwh).toBe(22);
		expect(payload.powerwall.grid_imported_kwh).toBe(4);
		expect(payload.powerwall.grid_exported_kwh).toBe(13);
		expect(payload.solar_compare.today_enphase_kwh).toBe(32.5);
		expect(payload.solar_compare.today_tesla_kwh).toBe(30);
		expect(payload.grid_compare.today_utility_import_kwh).toBe(4.4);
		expect(payload.hvac.today_hvac_kwh).toBe(8.5);
		expect(payload.hvac.today_runtime_min).toBe(5);
		expect(payload.savings.total_saved).toBe(200);
		expect(payload.savings.percent_paid_off).toBe(1);
		expect(payload.savings.latest_avoided_cost).toBe(160);
		expect(payload.savings.latest_export_credit).toBe(40);
	});

	it('selects the newest day for latest_date and today_* across multi-day telemetry and honors options.siteId', async () => {
		const db = createTestDb();
		const now = new Date('2026-07-15T16:00:00Z');
		const nowIso = now.toISOString();

		await db.insert(schema.user).values({
			id: 'u1',
			name: 'Jamie',
			email: 'jamie@example.com',
			emailVerified: true,
			createdAt: now,
			updatedAt: now
		});

		await db.insert(schema.sitesTable).values([
			{
				id: 'site-1',
				user_id: 'u1',
				name: 'Default Home',
				timezone: 'America/Detroit',
				tesla_site_id: 'tesla-1',
				enphase_system_id: 'enp-1',
				utilityapi_meter_uid: 'util-1',
				ecobee_thermostat_id: 'eco-1',
				created_at: nowIso,
				updated_at: nowIso
			},
			{
				id: 'site-2',
				user_id: 'u1',
				name: 'Lake Cabin',
				timezone: 'America/Detroit',
				tesla_site_id: 'tesla-2',
				enphase_system_id: 'enp-2',
				utilityapi_meter_uid: 'util-2',
				ecobee_thermostat_id: 'eco-2',
				created_at: nowIso,
				updated_at: nowIso
			}
		]);

		await db.insert(schema.enphaseEnergyTable).values([
			{
				system_id: 'enp-2',
				date: '2026-07-14',
				production_wh: 10000,
				created_at: nowIso,
				updated_at: nowIso
			},
			{
				system_id: 'enp-2',
				date: '2026-07-15',
				production_wh: 25000,
				created_at: nowIso,
				updated_at: nowIso
			}
		]);

		await db.insert(schema.energyTable).values([
			{
				site_id: 'tesla-2',
				timestamp: '2026-07-14T12:00:00-04:00',
				solar_energy_exported: 9000,
				grid_energy_imported: 2000,
				grid_energy_exported_from_solar: 3000,
				consumer_energy_imported_from_grid: 2000,
				consumer_energy_imported_from_solar: 6000
			},
			{
				site_id: 'tesla-2',
				timestamp: '2026-07-15T12:00:00-04:00',
				solar_energy_exported: 24000,
				grid_energy_imported: 5000,
				grid_energy_exported_from_solar: 11000,
				consumer_energy_imported_from_grid: 5000,
				consumer_energy_imported_from_solar: 13000
			}
		]);

		const payload = await buildTrmnlRecipePayload(
			db,
			{ id: 'u1', email: 'jamie@example.com', name: 'Jamie' },
			{ range: '7d', siteId: 'site-2', fetchLiveBattery: false, now }
		);

		expect(payload.site_name).toBe('Lake Cabin');
		expect(payload.latest_date).toBe('2026-07-15');
		expect(payload.powerwall.solar_produced_kwh).toBe(24);
		expect(payload.solar_compare.today_enphase_kwh).toBe(25);
		expect(payload.solar_compare.today_tesla_kwh).toBe(24);
		expect(payload.solar_compare.range_enphase_kwh).toBe(35);
		expect(payload.solar_compare.range_tesla_kwh).toBe(33);
		expect(payload.grid_compare.today_tesla_import_kwh).toBe(5);
		expect(payload.grid_compare.range_tesla_import_kwh).toBe(7);
	});
});
