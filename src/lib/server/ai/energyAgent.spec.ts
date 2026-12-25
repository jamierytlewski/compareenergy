import { ThinkingLevel } from '@google/genai';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../../db/schema';
import type { AppDb } from '../db';

const { generateContentMock, googleGenAiConstructorMock } = vi.hoisted(() => ({
	generateContentMock: vi.fn(),
	googleGenAiConstructorMock: vi.fn()
}));

vi.mock('@google/genai', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@google/genai')>();
	class MockGoogleGenAI {
		models = {
			generateContent: generateContentMock
		};
		constructor(opts: unknown) {
			googleGenAiConstructorMock(opts);
		}
	}
	return {
		...actual,
		GoogleGenAI: MockGoogleGenAI
	};
});

import { askEnergyAgent, executeEnergyTool, resolveUserSite } from './energyAgent';

function createAgentTestDb(): AppDb {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE user (
			id text PRIMARY KEY NOT NULL,
			name text NOT NULL,
			email text NOT NULL UNIQUE,
			email_verified integer DEFAULT 0 NOT NULL,
			image text,
			created_at integer NOT NULL,
			updated_at integer NOT NULL
		);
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
		CREATE TABLE user_energy_sites (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			user_email text NOT NULL,
			site_id text NOT NULL,
			site_name text
		);
		CREATE TABLE enphase_tokens (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			user_email text,
			system_id text,
			system_name text,
			access_token text NOT NULL,
			refresh_token text NOT NULL,
			expires_at integer,
			last_sync_at text,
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
		CREATE TABLE hvac_equipment_profiles (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			site_id text NOT NULL UNIQUE,
			cool_stage1_kw real DEFAULT 3.5 NOT NULL,
			cool_stage2_kw real DEFAULT 4.5 NOT NULL,
			heat_stage1_kw real DEFAULT 3.0 NOT NULL,
			heat_stage2_kw real DEFAULT 4.0 NOT NULL,
			aux_is_gas integer DEFAULT 1 NOT NULL,
			aux_electric_kw real DEFAULT 0 NOT NULL,
			fan_kw real DEFAULT 0.4 NOT NULL,
			updated_at text NOT NULL
		);
		CREATE TABLE utility_bills (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			site_id text NOT NULL,
			user_email text,
			start_date text NOT NULL,
			end_date text NOT NULL,
			season text NOT NULL,
			meter_number text,
			interval_usage_kwh real,
			generated_usage_kwh real,
			total_electric_billed real,
			generation_credit_applied real,
			carry_forward_credit real,
			calculated_avoided_cost real,
			calculated_export_credit real,
			calculated_net_savings real,
			counterfactual_bill real,
			pdf_filename text,
			r2_object_key text,
			parser_used text,
			raw_extracted_json text,
			created_at text NOT NULL
		);
		CREATE TABLE utility_bill_charges (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			bill_id integer NOT NULL,
			charge_category text NOT NULL,
			charge_name text NOT NULL,
			start_date text,
			end_date text,
			start_time text,
			end_time text,
			is_all_day integer DEFAULT 1 NOT NULL,
			days_of_week text DEFAULT 'all' NOT NULL,
			rate real,
			fixed_amount real,
			billed_kwh real,
			billed_amount real,
			is_credit integer DEFAULT 0 NOT NULL
		);
		CREATE TABLE system_financial_settings (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			site_id text NOT NULL UNIQUE,
			user_email text,
			net_system_cost real,
			install_date text,
			notes text
		);
	`);

	const makeStmt = (sqlText: string, params: unknown[] = []) => {
		const stmt = sqlite.prepare(sqlText);
		return {
			bind: (...args: unknown[]) => makeStmt(sqlText, args),
			all: async () => ({ results: stmt.all(...params), success: true, meta: {} }),
			raw: async () => stmt.raw(true).all(...params),
			run: async () => {
				const info = stmt.run(...params);
				return { results: [], success: true, meta: { changes: info.changes } };
			},
			first: async () => stmt.get(...params) ?? null
		};
	};

	const d1Mock = {
		prepare: (sqlText: string) => makeStmt(sqlText),
		batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
			const results = [];
			for (const s of stmts) results.push(await s.run());
			return results;
		}
	};

	return drizzle(d1Mock as unknown as D1Database, { schema }) as unknown as AppDb;
}

async function seedEnergyFixture(db: AppDb) {
	const nowIso = '2026-07-20T12:00:00Z';
	await db.insert(schema.user).values([
		{
			id: 'user_1',
			name: 'Jamie',
			email: 'jamie@example.com',
			emailVerified: true,
			createdAt: new Date(nowIso),
			updatedAt: new Date(nowIso)
		},
		{
			id: 'user_2',
			name: 'Other',
			email: 'other@example.com',
			emailVerified: true,
			createdAt: new Date(nowIso),
			updatedAt: new Date(nowIso)
		}
	]);

	await db.insert(schema.sitesTable).values([
		{
			id: 'site_1',
			user_id: 'user_1',
			name: 'Main Home',
			timezone: 'America/Detroit',
			utility_name: 'Consumers Energy',
			tesla_site_id: 'tesla_site_1',
			enphase_system_id: 'enp_sys_1',
			utilityapi_meter_uid: 'meter_1',
			ecobee_thermostat_id: 'eco_1',
			created_at: nowIso,
			updated_at: nowIso
		},
		{
			id: 'site_other',
			user_id: 'user_2',
			name: 'Other Home',
			timezone: 'America/Detroit',
			utility_name: 'DTE',
			tesla_site_id: 'tesla_other',
			enphase_system_id: 'enp_other',
			utilityapi_meter_uid: 'meter_other',
			ecobee_thermostat_id: 'eco_other',
			created_at: nowIso,
			updated_at: nowIso
		}
	]);

	await db.insert(schema.providerConnectionsTable).values([
		{
			id: 'conn_1',
			user_id: 'user_1',
			site_id: 'site_1',
			provider: 'tesla',
			external_account_id: 'tesla_site_1',
			access_token: 'tok',
			last_sync_at: '2026-07-20T11:00:00Z',
			created_at: nowIso,
			updated_at: nowIso
		},
		{
			id: 'conn_2',
			user_id: 'user_1',
			site_id: 'site_1',
			provider: 'enphase',
			external_account_id: 'enp_sys_1',
			access_token: 'tok',
			last_sync_at: '2026-07-20T11:05:00Z',
			created_at: nowIso,
			updated_at: nowIso
		}
	]);

	await db.insert(schema.enphaseEnergyTable).values([
		{
			system_id: 'enp_sys_1',
			date: '2026-07-15',
			production_wh: 42000,
			created_at: nowIso,
			updated_at: nowIso
		},
		{
			system_id: 'enp_sys_1',
			date: '2026-07-16',
			production_wh: 18000,
			created_at: nowIso,
			updated_at: nowIso
		},
		{
			system_id: 'enp_other',
			date: '2026-07-15',
			production_wh: 99000,
			created_at: nowIso,
			updated_at: nowIso
		}
	]);

	await db.insert(schema.energyTable).values([
		{
			site_id: 'tesla_site_1',
			timestamp: '2026-07-15T15:00:00-04:00',
			solar_energy_exported: 40000,
			grid_energy_imported: 5000,
			grid_energy_exported_from_solar: 22000,
			grid_energy_exported_from_battery: 3000,
			consumer_energy_imported_from_grid: 5000,
			consumer_energy_imported_from_solar: 15000,
			consumer_energy_imported_from_battery: 4000,
			consumer_energy_imported_from_generator: 0
		},
		{
			site_id: 'tesla_site_1',
			timestamp: '2026-07-16T15:00:00-04:00',
			solar_energy_exported: 17500,
			grid_energy_imported: 12000,
			grid_energy_exported_from_solar: 2000,
			grid_energy_exported_from_battery: 0,
			consumer_energy_imported_from_grid: 12000,
			consumer_energy_imported_from_solar: 14000,
			consumer_energy_imported_from_battery: 2000,
			consumer_energy_imported_from_generator: 0
		}
	]);

	await db.insert(schema.utilityapiIntervalsTable).values([
		{
			meter_uid: 'meter_1',
			site_id: 'site_1',
			start: '2026-07-15T19:00:00Z',
			end: '2026-07-15T20:00:00Z',
			fwd_kwh: 5.2,
			rev_kwh: 25.4,
			net_kwh: -20.2,
			created_at: nowIso
		},
		{
			meter_uid: 'meter_1',
			site_id: 'site_1',
			start: '2026-07-16T19:00:00Z',
			end: '2026-07-16T20:00:00Z',
			fwd_kwh: 12.1,
			rev_kwh: 2.1,
			net_kwh: 10.0,
			created_at: nowIso
		}
	]);

	await db.insert(schema.ecobeeRuntimeIntervalsTable).values([
		{
			thermostat_id: 'eco_1',
			site_id: 'site_1',
			timestamp: '2026-07-15T15:00:00-04:00',
			comp_cool_1_sec: 300,
			comp_cool_2_sec: 0,
			comp_heat_1_sec: 0,
			comp_heat_2_sec: 0,
			aux_heat_1_sec: 0,
			fan_sec: 300,
			outdoor_temp_f: 91.5,
			indoor_temp_f: 73.0,
			estimated_kwh: 2.1
		},
		{
			thermostat_id: 'eco_1',
			site_id: 'site_1',
			timestamp: '2026-07-16T15:00:00-04:00',
			comp_cool_1_sec: 300,
			comp_cool_2_sec: 300,
			comp_heat_1_sec: 0,
			comp_heat_2_sec: 0,
			aux_heat_1_sec: 0,
			fan_sec: 300,
			outdoor_temp_f: 96.0,
			indoor_temp_f: 74.0,
			estimated_kwh: 6.4
		}
	]);

	await db.insert(schema.ecobeeRuntimeIntervalsTable).values([
		{
			thermostat_id: 'eco_1',
			site_id: 'site_other',
			timestamp: '2026-07-16T15:05:00-04:00',
			estimated_kwh: 1000,
			outdoor_temp_f: 200
		},
		{
			thermostat_id: 'eco_1',
			site_id: null,
			timestamp: '2026-07-16T15:10:00-04:00',
			estimated_kwh: 1000,
			outdoor_temp_f: 200
		}
	]);
	await db.insert(schema.hvacEquipmentProfilesTable).values({
		site_id: 'site_1',
		cool_stage1_kw: 3.4,
		cool_stage2_kw: 4.6,
		heat_stage1_kw: 3.0,
		heat_stage2_kw: 4.0,
		aux_is_gas: 1,
		aux_electric_kw: 0,
		fan_kw: 0.45,
		updated_at: nowIso
	});

	await db.insert(schema.systemFinancialSettingsTable).values({
		site_id: 'tesla_site_1',
		user_email: 'jamie@example.com',
		net_system_cost: 20000,
		install_date: '2025-05-01',
		notes: '10kW + Powerwall'
	});

	await db.insert(schema.utilityBillsTable).values({
		site_id: 'tesla_site_1',
		user_email: 'jamie@example.com',
		start_date: '2026-07-01',
		end_date: '2026-07-31',
		season: 'Summer',
		meter_number: 'meter_1',
		interval_usage_kwh: 17.3,
		generated_usage_kwh: 27.5,
		total_electric_billed: 22.4,
		generation_credit_applied: 5.1,
		carry_forward_credit: 0,
		calculated_avoided_cost: 120.5,
		calculated_export_credit: 29.5,
		calculated_net_savings: 150.0,
		counterfactual_bill: 142.9,
		created_at: nowIso
	});
}

describe('energyAgent', () => {
	const userContext = {
		userId: 'user_1',
		email: 'jamie@example.com',
		name: 'Jamie'
	};
	const fixedNow = new Date('2026-07-20T16:00:00Z');

	beforeEach(() => {
		generateContentMock.mockReset();
		googleGenAiConstructorMock.mockReset();
	});

	it('executes all 5 read-only tools scoped strictly to the authenticated user site', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);

		const site = await resolveUserSite(db, { ...userContext, siteId: 'site_other' });
		// Should NOT return user_2's site even when site_other is requested
		expect(site.id).toBe('site_1');

		const ctx = { db, site, userContext, now: fixedNow };

		const overview = (await executeEnergyTool('getSiteOverview', {}, ctx)) as {
			site: { name: string };
			providers: { tesla: { connected: boolean }; enphase: { connected: boolean } };
			dateRanges: { enphase: { count: number }; bills: { count: number } };
		};
		expect(overview.site.name).toBe('Main Home');
		expect(overview.providers.tesla.connected).toBe(true);
		expect(overview.providers.enphase.connected).toBe(true);
		expect(overview.dateRanges.enphase.count).toBe(2);
		expect(overview.dateRanges.bills.count).toBe(1);

		const compare = (await executeEnergyTool('compareEnergySources', { range: '30d' }, ctx)) as {
			summary: {
				solar: { totalEnphaseKwh: number; totalTeslaKwh: number };
				grid: { totalUtilityFwdKwh: number; totalTeslaImportKwh: number };
			};
		};
		expect(compare.summary.solar.totalEnphaseKwh).toBe(60);
		expect(compare.summary.solar.totalTeslaKwh).toBe(57.5);
		expect(compare.summary.grid.totalUtilityFwdKwh).toBe(17.3);
		expect(compare.summary.grid.totalTeslaImportKwh).toBe(17);

		const hvac = (await executeEnergyTool(
			'getHvacInsights',
			{ startDate: '2026-07-01', endDate: '2026-07-31' },
			ctx
		)) as {
			intervalCount: number;
			coolingStage1Hours: number;
			coolingStage2Hours: number;
			totalCoolingHours: number;
			estimatedHvacKwh: number;
			outdoorTempMaxF: number;
			equipmentProfile: { coolStage1Kw: number };
		};
		expect(hvac.intervalCount).toBe(2);
		expect(hvac.coolingStage1Hours).toBe(0.08);
		expect(hvac.coolingStage2Hours).toBe(0.08);
		expect(hvac.totalCoolingHours).toBe(0.17);
		expect(hvac.estimatedHvacKwh).toBe(8.5);
		expect(hvac.outdoorTempMaxF).toBe(96);
		expect(hvac.equipmentProfile.coolStage1Kw).toBe(3.4);

		const bills = (await executeEnergyTool('getBillsAndPayback', { limit: 5 }, ctx)) as {
			payback: { totalSavingsToDate: number; netSystemCost: number };
			recentBills: Array<{ season: string; netSavings: number }>;
		};
		expect(bills.payback.netSystemCost).toBe(20000);
		expect(bills.payback.totalSavingsToDate).toBe(150);
		expect(bills.recentBills).toHaveLength(1);
		expect(bills.recentBills[0].season).toBe('Summer');

		const topDays = (await executeEnergyTool(
			'findTopEnergyDays',
			{ metric: 'solar_produced', minKwh: 30, limit: 5 },
			ctx
		)) as {
			matchingDayCount: number;
			days: Array<{ date: string; valueKwh: number }>;
		};
		expect(topDays.matchingDayCount).toBe(1);
		expect(topDays.days[0].date).toBe('2026-07-15');
		expect(topDays.days[0].valueKwh).toBe(42);
	});

	it('runs Gemini multi-step function calling loop and returns toolsUsed + answer', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);

		generateContentMock
			.mockResolvedValueOnce({
				functionCalls: [
					{
						id: 'call_1',
						name: 'compareEnergySources',
						args: { range: '30d' }
					},
					{
						id: 'call_2',
						name: 'getHvacInsights',
						args: { startDate: '2026-07-01', endDate: '2026-07-31' }
					}
				],
				candidates: [
					{
						content: {
							role: 'model',
							parts: [
								{
									functionCall: {
										id: 'call_1',
										name: 'compareEnergySources',
										args: { range: '30d' }
									}
								},
								{
									functionCall: {
										id: 'call_2',
										name: 'getHvacInsights',
										args: { startDate: '2026-07-01', endDate: '2026-07-31' }
									}
								}
							]
						}
					}
				]
			})
			.mockResolvedValueOnce({
				text: 'Enphase generated **60.0 kWh** vs Tesla **57.5 kWh**, and Ecobee HVAC used **8.5 kWh**.'
			});

		const result = await askEnergyAgent(
			db,
			userContext,
			'Compare Enphase vs Tesla solar and how much HVAC ran?',
			[{ role: 'user', content: 'Hi' }],
			{ geminiApiKey: 'test-gemini-key', now: fixedNow }
		);

		expect(googleGenAiConstructorMock).toHaveBeenCalledWith({ apiKey: 'test-gemini-key' });
		expect(generateContentMock).toHaveBeenCalledTimes(2);
		for (const call of generateContentMock.mock.calls) {
			expect(call[0].model).toBe('gemini-4-hydrogen');
			expect(call[0].config.temperature).toBeUndefined();
			expect(call[0].config.maxOutputTokens).toBeUndefined();
			expect(call[0].config.thinkingConfig).toEqual({
				thinkingLevel: ThinkingLevel.MEDIUM
			});
		}
		expect(result.provider).toBe('gemini');
		expect(result.toolsUsed).toEqual(['compareEnergySources', 'getHvacInsights']);
		expect(result.answer).toContain('60.0 kWh');

		// Verify functionResponse parts were fed into turn 2
		const secondCallContents = generateContentMock.mock.calls[1][0].contents as Array<{
			role: string;
			parts: Array<{ functionResponse?: { name: string; response: unknown } }>;
		}>;
		const toolReplyTurn = secondCallContents[secondCallContents.length - 1];
		expect(toolReplyTurn.role).toBe('user');
		expect(toolReplyTurn.parts).toHaveLength(2);
		expect(toolReplyTurn.parts[0].functionResponse?.name).toBe('compareEnergySources');
	});

	it('falls back to Cloudflare Workers AI when GEMINI_API_KEY is unset', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);

		const runMock = vi
			.fn()
			.mockResolvedValueOnce({
				response: JSON.stringify({
					tools: [{ name: 'getBillsAndPayback', args: { limit: 4 } }]
				})
			})
			.mockResolvedValueOnce({
				response:
					'You have saved **$150.00** toward your **$20,000** net system cost (0.8% paid off).'
			});

		const result = await askEnergyAgent(
			db,
			userContext,
			'When will my solar panels break even?',
			[],
			{
				aiBinding: { run: runMock } as unknown as Ai,
				now: fixedNow
			}
		);

		expect(runMock).toHaveBeenCalledTimes(2);
		expect(result.provider).toBe('workers_ai');
		expect(result.toolsUsed).toContain('getSiteOverview');
		expect(result.toolsUsed).toContain('getBillsAndPayback');
		expect(result.answer).toContain('$150.00');
	});

	it('falls back to Cloudflare Workers AI when Gemini fails', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);
		generateContentMock.mockRejectedValue(new Error('Gemini model unavailable'));
		const runMock = vi
			.fn()
			.mockResolvedValueOnce({ response: JSON.stringify({ tools: [] }) })
			.mockResolvedValueOnce({ response: 'Workers AI fallback answer.' });

		const result = await askEnergyAgent(db, userContext, 'How is my solar doing?', [], {
			geminiApiKey: 'test-gemini-key',
			aiBinding: { run: runMock } as unknown as Ai,
			now: fixedNow
		});

		expect(generateContentMock).toHaveBeenCalledTimes(1);
		expect(runMock).toHaveBeenCalledTimes(2);
		expect(result.provider).toBe('workers_ai');
		expect(result.answer).toBe('Workers AI fallback answer.');
	});

	it('uses exact November 2025 and 2026 ranges for named-period comparisons', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);
		const runMock = vi
			.fn()
			.mockResolvedValueOnce({ response: JSON.stringify({ tools: [] }) })
			.mockResolvedValueOnce({ response: 'Comparison complete.' });

		await askEnergyAgent(
			db,
			userContext,
			'Compare the bills across November 2025 and 2026, including temperature and usage.',
			[],
			{ aiBinding: { run: runMock } as unknown as Ai, now: fixedNow }
		);

		const synthCall = runMock.mock.calls[1][1] as {
			messages: Array<{ role: string; content: string }>;
		};
		const contextMsg = synthCall.messages[synthCall.messages.length - 1].content;
		expect(contextMsg).toContain('2025-11-01');
		expect(contextMsg).toContain('2025-11-30');
		expect(contextMsg).toContain('2026-11-01');
		expect(contextMsg).toContain('2026-11-30');
	});

	it('throws a clear error when neither Gemini nor Workers AI is configured', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);

		await expect(askEnergyAgent(db, userContext, 'How is my solar doing?')).rejects.toThrow(
			/neither GEMINI_API_KEY nor Workers AI/i
		);
	});

	it('rejects overly long questions, sanitizes invalid dates, interpolates utility_name, preserves duplicate Workers AI tool results, and caps Gemini tool calls at 5', async () => {
		const db = createAgentTestDb();
		await seedEnergyFixture(db);

		await expect(
			askEnergyAgent(db, userContext, 'x'.repeat(4001), [], { geminiApiKey: 'k', now: fixedNow })
		).rejects.toThrow(/4000 characters/i);

		const site = await resolveUserSite(db, userContext);
		const ctx = { db, site, userContext, now: fixedNow };
		// Malformed calendar dates should be ignored cleanly without throwing RangeError
		const hvacInvalidDate = (await executeEnergyTool(
			'getHvacInsights',
			{ startDate: '2026-99-99', endDate: '2026-02-30' },
			ctx
		)) as { startDate: string; endDate: string };
		expect(hvacInvalidDate.startDate).toBe('2026-06-21');
		expect(hvacInvalidDate.endDate).toBe('2026-07-20');

		// Workers AI with duplicate tool names and custom utility_name
		await db
			.update(schema.sitesTable)
			.set({ utility_name: 'DTE Energy' })
			.where(eq(schema.sitesTable.id, 'site_1'));

		const runMock = vi
			.fn()
			.mockResolvedValueOnce({
				response: JSON.stringify({
					tools: [
						{ name: 'findTopEnergyDays', args: { metric: 'solar_produced', limit: 1 } },
						{ name: 'findTopEnergyDays', args: { metric: 'grid_imported', limit: 1 } }
					]
				})
			})
			.mockResolvedValueOnce({ response: 'Done.' });

		await askEnergyAgent(db, userContext, 'Top solar and import days?', [], {
			aiBinding: { run: runMock } as unknown as Ai,
			now: fixedNow
		});

		const synthCall = runMock.mock.calls[1][1] as {
			messages: Array<{ role: string; content: string }>;
		};
		expect(synthCall.messages[0].content).toContain('UtilityAPI / DTE Energy');
		expect(synthCall.messages[0].content).not.toContain('Consumers Energy');
		const contextMsg = synthCall.messages[synthCall.messages.length - 1].content;
		expect(contextMsg).toContain('"findTopEnergyDays":');
		expect(contextMsg).toContain('"findTopEnergyDays_2":');

		// Gemini capping at 5 calls per turn while preserving thought parts/signatures
		const sevenCalls = Array.from({ length: 7 }, (_, i) => ({
			id: `c_${i}`,
			name: 'getSiteOverview',
			args: {}
		}));
		generateContentMock
			.mockResolvedValueOnce({
				functionCalls: sevenCalls,
				candidates: [
					{
						content: {
							role: 'model',
							parts: [
								{ thought: true, text: 'Need overview.', thoughtSignature: 'sig_1' },
								...sevenCalls.map((fc) => ({ functionCall: fc }))
							]
						}
					}
				]
			})
			.mockResolvedValueOnce({ text: 'Capped answer.' });

		const gemRes = await askEnergyAgent(db, userContext, 'Overview please', [], {
			geminiApiKey: 'test-gemini-key',
			now: fixedNow
		});
		expect(gemRes.answer).toBe('Capped answer.');
		const turn2Contents = generateContentMock.mock.calls[1][0].contents as Array<{
			role: string;
			parts: Array<{ thought?: boolean; thoughtSignature?: string; functionCall?: unknown }>;
		}>;
		const cappedModelTurn = turn2Contents[turn2Contents.length - 2];
		expect(cappedModelTurn.role).toBe('model');
		expect(cappedModelTurn.parts[0]).toEqual({
			thought: true,
			text: 'Need overview.',
			thoughtSignature: 'sig_1'
		});
		expect(cappedModelTurn.parts.filter((p) => p.functionCall)).toHaveLength(5);
		expect(turn2Contents[turn2Contents.length - 1].parts).toHaveLength(5);
	});
});
