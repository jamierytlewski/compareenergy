import { describe, it, expect, beforeEach } from 'vite-plus/test';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import {
	isPeakTime,
	calculateBillSavings,
	getPaybackSummary,
	reconcileBillPeriodMeters
} from './savingsEngine';
import {
	energyTable,
	enphaseEnergyTable,
	utilityBillsTable,
	utilityBillChargesTable,
	systemFinancialSettingsTable,
	utilityapiIntervalsTable
} from '../db/schema';

describe('savingsEngine isPeakTime', () => {
	it('detects Summer peak hours (2pm - 7pm Monday-Friday in America/Detroit) and excludes US holidays', () => {
		// Monday Aug 3, 2026 at 3:00 PM Detroit time (15:00 EDT, 19:00 UTC)
		const peakMondayUtc = '2026-08-03T19:00:00.000Z';
		expect(isPeakTime(peakMondayUtc, 'Summer')).toBe(true);

		// Monday Aug 3, 2026 at 1:00 PM Detroit time (13:00 EDT, 17:00 UTC)
		const prePeakMondayUtc = '2026-08-03T17:00:00.000Z';
		expect(isPeakTime(prePeakMondayUtc, 'Summer')).toBe(false);

		// Saturday Aug 8, 2026 at 3:00 PM Detroit time (weekend)
		const saturdayUtc = '2026-08-08T19:00:00.000Z';
		expect(isPeakTime(saturdayUtc, 'Summer')).toBe(false);

		// Labor Day Monday Sept 7, 2026 at 3:00 PM Detroit time -> Off-Peak holiday
		const laborDayUtc = '2026-09-07T19:00:00.000Z';
		expect(isPeakTime(laborDayUtc, 'Summer')).toBe(false);

		// Observed Independence Day Friday July 3, 2026 (July 4 is Saturday) at 3:00 PM EDT -> Off-Peak holiday
		const observedJuly4Utc = '2026-07-03T19:00:00.000Z';
		expect(isPeakTime(observedJuly4Utc, 'Summer')).toBe(false);

		// Non-Summer (Winter) should always be false (no peak window)
		expect(isPeakTime(peakMondayUtc, 'Non-Summer')).toBe(false);

		// Invalid timezone falls back cleanly to UTC without throwing
		expect(isPeakTime('2026-08-03T15:00:00.000Z', 'Summer', 'Invalid/Timezone')).toBe(true);
		expect(isPeakTime('2026-08-03T19:00:00.000Z', 'Summer', 'Invalid/Timezone')).toBe(false);
	});
});

describe('savingsEngine calculations and payback', () => {
	let sqlite: Database.Database;
	let db: any;

	beforeEach(() => {
		sqlite = new Database(':memory:');
		sqlite.exec(`
			CREATE TABLE tesla_energy_table (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				site_id TEXT NOT NULL,
				timestamp TEXT NOT NULL,
				solar_energy_exported REAL DEFAULT 0,
				generator_energy_exported REAL DEFAULT 0,
				grid_energy_imported REAL DEFAULT 0,
				grid_services_energy_imported REAL DEFAULT 0,
				grid_services_energy_exported REAL DEFAULT 0,
				grid_energy_exported_from_solar REAL DEFAULT 0,
				grid_energy_exported_from_generator REAL DEFAULT 0,
				grid_energy_exported_from_battery REAL DEFAULT 0,
				battery_energy_exported REAL DEFAULT 0,
				battery_energy_imported_from_grid REAL DEFAULT 0,
				battery_energy_imported_from_solar REAL DEFAULT 0,
				battery_energy_imported_from_generator REAL DEFAULT 0,
				consumer_energy_imported_from_grid REAL DEFAULT 0,
				consumer_energy_imported_from_solar REAL DEFAULT 0,
				consumer_energy_imported_from_battery REAL DEFAULT 0,
				consumer_energy_imported_from_generator REAL DEFAULT 0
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
				created_at TEXT NOT NULL DEFAULT (datetime('now'))
			);

			CREATE TABLE utility_bill_charges (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				bill_id INTEGER NOT NULL,
				charge_category TEXT NOT NULL,
				charge_name TEXT NOT NULL,
				start_date TEXT,
				end_date TEXT,
				start_time TEXT,
				end_time TEXT,
				is_all_day INTEGER NOT NULL DEFAULT 1,
				days_of_week TEXT NOT NULL DEFAULT 'all',
				rate REAL,
				fixed_amount REAL,
				billed_kwh REAL,
				billed_amount REAL,
				is_credit INTEGER NOT NULL DEFAULT 0
			);

			CREATE TABLE system_financial_settings (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				site_id TEXT NOT NULL UNIQUE,
				user_email TEXT,
				net_system_cost REAL,
				install_date TEXT,
				notes TEXT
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
				created_at TEXT NOT NULL DEFAULT (datetime('now'))
			);

			CREATE TABLE enphase_energy_table (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				system_id TEXT NOT NULL,
				date TEXT NOT NULL,
				production_wh REAL NOT NULL,
				micro_production_wh REAL,
				meter_production_wh REAL,
				last_report_at TEXT,
				created_at TEXT NOT NULL DEFAULT (datetime('now')),
				updated_at TEXT NOT NULL DEFAULT (datetime('now'))
			);
		`);
		db = drizzle(sqlite);
	});

	it('computes Peak, Off-Peak, and Export savings against intervals', async () => {
		const siteId = 'test_site_123';

		// 1. Insert a Summer bill
		const billInsert = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				start_date: '2026-08-01',
				end_date: '2026-08-31',
				season: 'Summer',
				total_electric_billed: 50.0
			})
			.returning({ id: utilityBillsTable.id })
			.get();

		const billId = billInsert.id;

		// 2. Insert charges:
		// Peak energy rate = 0.151904
		db.insert(utilityBillChargesTable)
			.values({
				bill_id: billId,
				charge_category: 'energy',
				charge_name: 'On-Peak Energy (2pm- 7pm)',
				start_time: '14:00',
				end_time: '19:00',
				is_all_day: 0,
				days_of_week: 'mon-fri',
				rate: 0.151904,
				billed_amount: 10.0
			})
			.run();

		// Off-Peak energy rate = 0.103970
		db.insert(utilityBillChargesTable)
			.values({
				bill_id: billId,
				charge_category: 'energy',
				charge_name: 'Off-Peak Energy',
				is_all_day: 1,
				days_of_week: 'all',
				rate: 0.10397,
				billed_amount: 20.0
			})
			.run();

		// Volumetric surcharge = 0.093333
		db.insert(utilityBillChargesTable)
			.values({
				bill_id: billId,
				charge_category: 'surcharge',
				charge_name: 'Distribution',
				is_all_day: 1,
				days_of_week: 'all',
				rate: 0.093333,
				billed_amount: 15.0
			})
			.run();

		// Generation credit rate = 0.099812, billed outflow credit = -$5.00 (Consumers bill source of truth)
		db.insert(utilityBillChargesTable)
			.values({
				bill_id: billId,
				charge_category: 'credit',
				charge_name: 'Generation Credit',
				is_all_day: 1,
				days_of_week: 'all',
				rate: 0.099812,
				billed_amount: -5.0,
				is_credit: 1
			})
			.run();

		// 3. Insert Tesla interval records (Wh):
		// A. Peak Monday interval: 10,000 Wh (10 kWh) self consumed from solar/battery
		db.insert(energyTable)
			.values({
				site_id: siteId,
				timestamp: '2026-08-03T19:00:00.000Z', // 3pm Monday EDT
				consumer_energy_imported_from_solar: 6000,
				consumer_energy_imported_from_battery: 4000,
				grid_energy_exported_from_solar: 2000, // 2 kWh actually exported to grid
				solar_energy_exported: 8000 // Total solar generated (must NOT be used as grid export)
			})
			.run();

		// B. Off-Peak Monday night interval: 15,000 Wh (15 kWh) self consumed from battery
		db.insert(energyTable)
			.values({
				site_id: siteId,
				timestamp: '2026-08-03T02:00:00.000Z', // 10pm Sunday EDT (Off-peak)
				consumer_energy_imported_from_solar: 0,
				consumer_energy_imported_from_battery: 15000,
				solar_energy_exported: 0
			})
			.run();

		const savings = await calculateBillSavings(db, billId, siteId);

		// Effective Peak rate = 0.151904 + 0.093333 = 0.245237
		// Peak avoided cost = 10 * 0.245237 = 2.45
		expect(savings.peakSelfConsumedKwh).toBe(10);
		expect(savings.peakAvoidedCost).toBe(2.45);

		// Effective Off-Peak rate = 0.103970 + 0.093333 = 0.197303
		// Off-Peak avoided cost = 15 * 0.197303 = 2.96
		expect(savings.offPeakSelfConsumedKwh).toBe(15);
		expect(savings.offPeakAvoidedCost).toBe(2.96);

		// Bill has explicit Generation Credit billed_amount = -$5.00 -> Consumers bill is source of truth ($5.00)
		expect(savings.totalExportedKwh).toBe(2);
		expect(savings.totalExportCredits).toBe(5);

		// Total net savings = 5.412395 (avoided) + 5.00 (export) = 10.41
		expect(savings.totalNetSavings).toBe(10.41);

		// Actual = 50.00, Counterfactual = 50.00 + 5.412395 (avoided) + 5.00 (export credit) = 60.41
		expect(savings.actualBill).toBe(50);
		expect(savings.counterfactualBill).toBe(60.41);
	});

	it('uses the applicable seasonal rates on each side of a split bill period', async () => {
		const siteId = 'split_season_site';
		const bill = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				start_date: '2026-05-04',
				end_date: '2026-06-02',
				season: 'Non-Summer',
				total_electric_billed: 20
			})
			.returning()
			.get();

		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'Energy Charges',
					start_date: '2026-05-04',
					end_date: '2026-05-31',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.082996
				},
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'On-Peak Energy',
					start_date: '2026-06-01',
					end_date: '2026-06-02',
					start_time: '14:00',
					end_time: '19:00',
					is_all_day: 0,
					days_of_week: 'mon-fri',
					rate: 0.151904
				},
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'Off-Peak Energy',
					start_date: '2026-06-01',
					end_date: '2026-06-02',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.10397
				},
				{
					bill_id: bill.id,
					charge_category: 'surcharge',
					charge_name: 'Distribution',
					start_date: '2026-05-04',
					end_date: '2026-06-02',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.093333
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'Energy Winter',
					start_date: '2026-05-04',
					end_date: '2026-05-31',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.082996,
					is_credit: 1
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'ON Peak Energy Summer',
					start_date: '2026-06-01',
					end_date: '2026-06-02',
					start_time: '14:00',
					end_time: '19:00',
					is_all_day: 0,
					days_of_week: 'mon-fri',
					rate: 0.151904,
					is_credit: 1
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'Off Peak Energy Summer',
					start_date: '2026-06-01',
					end_date: '2026-06-02',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.10397,
					is_credit: 1
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'PSCR',
					start_date: '2026-05-04',
					end_date: '2026-06-02',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.01337,
					is_credit: 1
				}
			])
			.run();

		db.insert(energyTable)
			.values([
				{
					site_id: siteId,
					timestamp: '2026-05-31T18:00:00.000Z',
					consumer_energy_imported_from_solar: 1000,
					grid_energy_exported_from_solar: 1000
				},
				{
					site_id: siteId,
					timestamp: '2026-06-01T19:00:00.000Z',
					consumer_energy_imported_from_solar: 1000,
					grid_energy_exported_from_solar: 1000
				}
			])
			.run();

		const savings = await calculateBillSavings(db, bill.id, siteId);

		expect(savings.offPeakAvoidedCost).toBe(0.18);
		expect(savings.peakAvoidedCost).toBe(0.25);
		expect(savings.totalAvoidedCost).toBe(0.42);
		expect(savings.totalExportCredits).toBe(0.26);
		expect(savings.totalNetSavings).toBe(0.68);
	});

	it('handles battery exports, grid charging costs, timezone boundaries, dynamic TOU, and userEmail scoping', async () => {
		const siteId = 'tz_site';
		const bill = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				user_email: 'alice@example.com',
				start_date: '2026-08-01',
				end_date: '2026-08-31',
				season: 'Summer',
				total_electric_billed: 40.0,
				generation_credit_applied: 3.0,
				calculated_avoided_cost: 100,
				calculated_export_credit: 3,
				calculated_net_savings: 103
			})
			.returning()
			.get();

		// Other user's bill on the same siteId must be excluded when userEmail is passed
		db.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				user_email: 'bob@example.com',
				start_date: '2026-07-01',
				end_date: '2026-07-31',
				season: 'Summer',
				total_electric_billed: 99,
				calculated_net_savings: 999
			})
			.run();

		// Dynamic TOU peak 15:00-20:00 Mon-Fri @ $0.30 + Off-peak $0.10
		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'On-Peak Energy',
					start_time: '15:00',
					end_time: '20:00',
					is_all_day: 0,
					days_of_week: 'mon-fri',
					rate: 0.3,
					billed_amount: 10
				},
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'Off-Peak Energy',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.1,
					billed_amount: 10
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'Outflow Credit',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.1,
					billed_amount: -3,
					is_credit: 1
				}
			])
			.run();

		db.insert(energyTable)
			.values([
				// Included: 2026-08-01T00:05:00-04:00 (offset format at local midnight)
				{
					site_id: siteId,
					timestamp: '2026-08-01T00:05:00-04:00', // Off-peak: 10 kWh battery charged from grid -> -$1.00
					battery_energy_imported_from_grid: 10000
				},
				// Included: Monday Aug 3, 7:30 PM EDT (23:30 UTC) -> inside custom 15:00-20:00 peak!
				{
					site_id: siteId,
					timestamp: '2026-08-03T23:30:00.000Z',
					consumer_energy_imported_from_battery: 10000, // 10 kWh * $0.30 = $3.00
					grid_energy_exported_from_solar: 5000,
					grid_energy_exported_from_battery: 2000 // Total 7 kWh exported * $0.10 = $0.70
				},
				// Excluded: Aug 1 02:00 UTC is July 31 10:00 PM EDT (outside August billing period)
				{
					site_id: siteId,
					timestamp: '2026-08-01T02:00:00.000Z',
					consumer_energy_imported_from_solar: 50000
				}
			])
			.run();

		const savings = await calculateBillSavings(db, bill.id, siteId, 'America/Detroit');
		expect(savings.peakSelfConsumedKwh).toBe(10);
		expect(savings.peakAvoidedCost).toBe(3);
		expect(savings.offPeakAvoidedCost).toBe(-1);
		expect(savings.totalAvoidedCost).toBe(2);
		expect(savings.totalExportedKwh).toBe(7);
		// Bill explicitly has Outflow Credit billed_amount = -$3.00 and generation_credit_applied = $3.00
		expect(savings.totalExportCredits).toBe(3);
		expect(savings.totalNetSavings).toBe(5);
		// Counterfactual reconciles cleanly: actual ($40) + avoided ($2) + credit applied ($3) = $45
		expect(savings.counterfactualBill).toBe(45);

		const alicePayback = await getPaybackSummary(db, siteId, 'alice@example.com');
		expect(alicePayback.billCount).toBe(1);
		expect(alicePayback.totalSavingsToDate).toBe(5);
	});

	it('separates earned export credits from carry-forward applied credits and handles mid-bill surcharge splits, negative surcharges, and winter battery arbitrage', async () => {
		const siteId = 'carry_forward_site';
		// Sunny June bill: $80 earned outflow, $60 applied to bill, $20 carried forward, $8.00 fixed fee paid
		const juneBill = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				start_date: '2026-06-01',
				end_date: '2026-06-30',
				season: 'Summer',
				generated_usage_kwh: 600,
				total_electric_billed: 8.0,
				generation_credit_applied: 60.0,
				carry_forward_credit: 20.0
			})
			.returning()
			.get();

		// Two undated Distribution lines (mid-month rate change: 100 kWh @ 0.08 and 100 kWh @ 0.10 -> avg 0.09)
		// plus a negative Refund Surcharge (-0.01) -> net surcharge = 0.08/kWh.
		// All-day flat energy charge (0.12/kWh) with no On-Peak line -> flat rate 0.20/kWh all day.
		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: juneBill.id,
					charge_category: 'energy',
					charge_name: 'Energy Charges',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.12,
					billed_kwh: 200,
					billed_amount: 24
				},
				{
					bill_id: juneBill.id,
					charge_category: 'surcharge',
					charge_name: 'Distribution',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.08,
					billed_kwh: 100,
					billed_amount: 8
				},
				{
					bill_id: juneBill.id,
					charge_category: 'surcharge',
					charge_name: 'Distribution',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.1,
					billed_kwh: 100,
					billed_amount: 10
				},
				{
					bill_id: juneBill.id,
					charge_category: 'surcharge',
					charge_name: 'Refund Surcharge',
					is_all_day: 1,
					days_of_week: 'all',
					rate: -0.01,
					billed_kwh: 200,
					billed_amount: -2,
					is_credit: 0
				},
				{
					bill_id: juneBill.id,
					charge_category: 'credit',
					charge_name: 'Self Generated Outflow',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.133333,
					billed_kwh: 600,
					billed_amount: -80,
					is_credit: 1
				}
			])
			.run();

		// 100 kWh self-consumed during weekday 3pm EDT: should use flat 0.12 + (0.09 - 0.01) = 0.20/kWh = $20.00
		db.insert(energyTable)
			.values({
				site_id: siteId,
				timestamp: '2026-06-08T19:00:00.000Z',
				consumer_energy_imported_from_solar: 100000
			})
			.run();

		const juneSavings = await calculateBillSavings(db, juneBill.id, siteId);
		expect(juneSavings.totalAvoidedCost).toBe(20);
		// Earned credit ($80) is counted for ROI savings, while applied credit ($60) builds counterfactual ($8 + $20 + $60 = $88)
		expect(juneSavings.totalExportCredits).toBe(80);
		expect(juneSavings.totalNetSavings).toBe(100);
		expect(juneSavings.counterfactualBill).toBe(88);
		expect(juneSavings.totalExportedKwh).toBe(600);

		// Winter Storm Watch + Solar Battery Self-Consumption test
		const winterSite = 'winter_arb_site';
		const winterBill = db
			.insert(utilityBillsTable)
			.values({
				site_id: winterSite,
				start_date: '2026-01-01',
				end_date: '2026-01-31',
				season: 'Non-Summer',
				total_electric_billed: 100
			})
			.returning()
			.get();

		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: winterBill.id,
					charge_category: 'energy',
					charge_name: 'Energy Charges',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.2,
					billed_amount: 100
				},
				{
					bill_id: winterBill.id,
					charge_category: 'credit',
					charge_name: 'Energy Winter',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.1,
					is_credit: 1
				}
			])
			.run();

		// 10 kWh solar -> battery (@ $0.10 foregone export = -$1.00), 9 kWh battery -> home (@ $0.20 avoided = +$1.80) => +$0.80 net battery value!
		// Plus 10 kWh Storm Watch grid -> battery (-$2.00) and 9 kWh battery -> home (+$1.80) => -$0.20 round-trip cost (not -$2.00!).
		db.insert(energyTable)
			.values([
				{
					site_id: winterSite,
					timestamp: '2026-01-10T17:00:00.000Z',
					battery_energy_imported_from_solar: 10000,
					battery_energy_imported_from_grid: 10000
				},
				{
					site_id: winterSite,
					timestamp: '2026-01-10T23:00:00.000Z',
					consumer_energy_imported_from_battery: 18000
				}
			])
			.run();

		const winterRec = await reconcileBillPeriodMeters(db, winterBill, { siteId: winterSite });
		expect(winterRec.tesla.batteryPeakArbitrageKwh).toBe(8); // 18 discharged - 10 grid charged = 8 kWh net solar shifted
		expect(winterRec.tesla.batteryPeakArbitrageSavings).toBe(0.6); // +$0.80 solar shift - $0.20 Storm Watch loss = +$0.60
	});

	it('computes payback summary, seasonal averages, remaining balance, and break-even projection', async () => {
		const siteId = 'test_site_456';

		// Financial settings: $10,000 system cost
		db.insert(systemFinancialSettingsTable)
			.values({
				site_id: siteId,
				net_system_cost: 10000,
				install_date: '2026-01-01',
				notes: '30% Federal ITC applied'
			})
			.run();

		// Two Summer bills ($500 each) + one Non-Summer bill ($200) -> Wait: keep original 2-bill assertion intact and add seasonal test
		db.insert(utilityBillsTable)
			.values([
				{
					site_id: siteId,
					start_date: '2026-07-01',
					end_date: '2026-07-31',
					season: 'Summer',
					calculated_avoided_cost: 400,
					calculated_export_credit: 100,
					calculated_net_savings: 500
				},
				{
					site_id: siteId,
					start_date: '2026-08-01',
					end_date: '2026-08-31',
					season: 'Summer',
					calculated_avoided_cost: 420,
					calculated_export_credit: 80,
					calculated_net_savings: 500
				}
			])
			.run();

		const payback = await getPaybackSummary(db, siteId);

		expect(payback.netSystemCost).toBe(10000);
		expect(payback.totalSavingsToDate).toBe(1000);
		expect(payback.cumulativeAvoidedCost).toBe(820);
		expect(payback.cumulativeExportCredits).toBe(180);
		expect(payback.remainingBalance).toBe(9000);
		expect(payback.percentPaidOff).toBe(10);
		expect(payback.billCount).toBe(2);
		expect(payback.summerBillCount).toBe(2);
		expect(payback.nonSummerBillCount).toBe(0);
		expect(payback.averageMonthlySavings).toBe(500);
		expect(payback.averageSummerMonthlySavings).toBe(500);
		expect(payback.notes).toBe('30% Federal ITC applied');
		expect(payback.estimatedBreakEvenDate).toBeDefined();
	});

	it('reconciles 4 sources for a billing period and flags >5% meter discrepancies & battery arbitrage', async () => {
		const siteId = 'reconcile_site';
		const enphaseSystemId = 'enphase_sys_9';
		const meterUid = 'meter_001';

		const bill = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				start_date: '2026-08-01',
				end_date: '2026-08-31',
				season: 'Summer',
				meter_number: meterUid,
				interval_usage_kwh: 300,
				generated_usage_kwh: 150,
				total_electric_billed: 82.5
			})
			.returning()
			.get();

		// Charges for TOU arbitrage calculation
		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'On-Peak Energy',
					is_all_day: 0,
					days_of_week: 'mon-fri',
					rate: 0.2,
					billed_amount: 10
				},
				{
					bill_id: bill.id,
					charge_category: 'energy',
					charge_name: 'Off-Peak Energy',
					is_all_day: 1,
					days_of_week: 'all',
					rate: 0.1,
					billed_amount: 20
				}
			])
			.run();

		// UtilityAPI: 250 kWh fwd (differs by >16% from 300 billed!) & 148 kWh rev (matches within 5%)
		db.insert(utilityapiIntervalsTable)
			.values({
				meter_uid: meterUid,
				site_id: siteId,
				start: '2026-08-10T12:00:00.000Z',
				end: '2026-08-10T13:00:00.000Z',
				fwd_kwh: 250,
				rev_kwh: 148,
				net_kwh: 102
			})
			.run();

		// Tesla Powerwall: 295 kWh import (matches billed), 152 kWh export, 500 kWh solar,
		// 20 kWh peak battery discharge to home & 5 kWh off-peak grid charge
		db.insert(energyTable)
			.values([
				{
					site_id: siteId,
					timestamp: '2026-08-03T19:00:00.000Z', // 3pm Mon EDT (Peak)
					grid_energy_imported: 100000,
					grid_energy_exported_from_solar: 150000,
					grid_energy_exported_from_battery: 2000,
					solar_energy_exported: 500000,
					consumer_energy_imported_from_battery: 20000,
					battery_energy_imported_from_grid: 0
				},
				{
					site_id: siteId,
					timestamp: '2026-08-04T06:00:00.000Z', // 2am Tue EDT (Off-Peak)
					grid_energy_imported: 195000,
					grid_energy_exported_from_solar: 0,
					grid_energy_exported_from_battery: 0,
					solar_energy_exported: 0,
					consumer_energy_imported_from_battery: 0,
					battery_energy_imported_from_grid: 5000
				}
			])
			.run();

		// Enphase Microinverters: 540 kWh production (8% higher than Tesla 500 kWh -> warning)
		db.insert(enphaseEnergyTable)
			.values({
				system_id: enphaseSystemId,
				date: '2026-08-15',
				production_wh: 540000
			})
			.run();

		const rec = await reconcileBillPeriodMeters(db, bill, {
			siteId,
			enphaseSystemId,
			utilityapiMeterUid: meterUid
		});

		expect(rec.billed.importKwh).toBe(300);
		expect(rec.billed.exportKwh).toBe(150);
		expect(rec.utilityApi.fwdKwh).toBe(250);
		expect(rec.utilityApi.revKwh).toBe(148);
		expect(rec.tesla.gridImportKwh).toBe(295);
		expect(rec.tesla.gridExportKwh).toBe(152);
		expect(rec.tesla.solarProductionKwh).toBe(500);
		expect(rec.tesla.batteryPeakDischargeKwh).toBe(22);
		expect(rec.tesla.batteryGridChargeKwh).toBe(5);
		expect(rec.tesla.batteryPeakArbitrageKwh).toBe(17);
		expect(rec.tesla.batteryPeakArbitrageSavings).toBeGreaterThan(3);
		expect(rec.enphase.solarProductionKwh).toBe(540);

		expect(rec.status).toBe('alert');
		expect(rec.discrepancies.some((d) => d.code === 'billed_vs_utilityapi_import')).toBe(true);
		expect(rec.discrepancies.some((d) => d.code === 'enphase_vs_tesla_solar')).toBe(true);
	});

	it('excludes PSCR/rider/surcharge credits when summing billedExportKwh from bill charges', async () => {
		const siteId = 'pscr_reconcile_site';
		const bill = db
			.insert(utilityBillsTable)
			.values({
				site_id: siteId,
				start_date: '2026-08-01',
				end_date: '2026-08-31',
				season: 'Summer',
				interval_usage_kwh: 100,
				generated_usage_kwh: null,
				total_electric_billed: 25
			})
			.returning()
			.get();

		db.insert(utilityBillChargesTable)
			.values([
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'Off Peak Energy Summer',
					billed_kwh: 40,
					billed_amount: -4.16,
					is_credit: 1
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'PSCR',
					billed_kwh: 40,
					billed_amount: -0.58,
					is_credit: 1
				},
				{
					bill_id: bill.id,
					charge_category: 'credit',
					charge_name: 'Outflow Rider Credit',
					billed_kwh: 40,
					billed_amount: -0.1,
					is_credit: 1
				}
			])
			.run();

		const rec = await reconcileBillPeriodMeters(db, bill, { siteId });
		expect(rec.billed.exportKwh).toBe(40);
	});
});
