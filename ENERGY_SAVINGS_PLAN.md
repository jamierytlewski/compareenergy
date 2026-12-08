# Energy Bill Ingestion, D1 Storage & Tesla Savings / Payback Engine

## Goal

Build an end-to-end utility bill ingestion and savings/payback analytics system directly within `compareenergy`.

The system will:

1. Ingest utility electric bill PDFs (Consumers Energy).
2. Automatically detect whether the bill is **Summer** (Time-of-Use Peak/Off-Peak) or **Non-Summer** (Winter base rates).
3. Store bill metadata, line-item charges (rates, time windows, surcharges), and Self-Generated Outflow credits in Cloudflare D1.
4. Correlate with 5-minute Tesla interval data from `tesla_energy_table` (site `2252367786074084`, ~72,600 rows since 2024-11-14) to compute:
   - Avoided-cost savings (clean energy used during peak & off-peak * base rates + volumetric surcharges).
   - Self-Generated Outflow generation credits ($0.085252 energy + $0.014560 PSCR).
   - Counterfactual bill (what you would have paid with zero solar/battery).
   - Payback & ROI progress toward system install cost and projected break-even date.

---

## Technical Stack & Constraints

- **Runtime & Package Manager**: `bun` for everything (`bun run`, `bun test`, etc.).
- **Framework**: SvelteKit 2 + Svelte 5 (runes: `$state`, `$props`, `$derived`, `$effect`) with TypeScript.
- **Database**: Cloudflare D1 (`compare_energy` database) bound via `platform.env.compare_energy` and queried with Drizzle ORM.
- **Styling**: Tailwind CSS v4.

---

## Tariff & Billing Model (Consumers Energy Michigan)

### 1. Two Seasonal Operating Modes (Same Residential Rate Tariff)

- **Summer (June 1 – September 30)**:
  - **On-Peak (2:00 PM – 7:00 PM, Monday–Friday)**:
    - Base Energy: `$0.151904 / kWh`
    - Volumetric Surcharges: `$0.122002 / kWh` (Distribution $0.093333, PSCR $0.014560, Deferral $0.001221, IRM $0.000699, FCM $0.000243, Other $0.004617, Securitization $0.001156, Karn 1&2 $0.004049, DR $0.002224)
    - **Effective Peak Rate**: **`$0.273906 / kWh`**
  - **Off-Peak (All other hours, nights, & weekends)**:
    - Base Energy: `$0.103970 / kWh`
    - Volumetric Surcharges: `$0.122002 / kWh`
    - **Effective Off-Peak Rate**: **`$0.225972 / kWh`**
- **Non-Summer / Winter (October 1 – May 31)**:
  - **No 2pm–7pm Peak Window**:
    - Flat/seasonal base energy rate (e.g. `$0.085252 / kWh` or `$0.082996 / kWh`)
    - Distribution (e.g. `$0.078955` or `$0.093333`)
    - Volumetric surcharges
    - Fixed monthly charges (System Access $8.00, Low-Income Assist Fund $1.25/$1.50)
- **Self-Generated Outflow (Both Seasons)**:
  - Generation credit per exported kWh = Energy base rate (`$0.085252`) + PSCR credit (`$0.014560`).
  - Total generation credits applied to reduce electric total.

---

## Proposed Cloudflare D1 Database Schema (`src/db/schema.ts`)

```typescript
import { int, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

// 1. Utility Bills (Header & Monthly Rollup)
export const utilityBillsTable = sqliteTable('utility_bills', {
	id: int().primaryKey({ autoIncrement: true }),
	site_id: text().notNull(),
	user_email: text().notNull(),
	start_date: text().notNull(), // 'YYYY-MM-DD'
	end_date: text().notNull(), // 'YYYY-MM-DD'
	season: text().notNull(), // 'Summer' | 'Non-Summer'
	meter_number: text(),
	interval_usage_kwh: real(),
	generated_usage_kwh: real(),
	total_electric_billed: real(),
	generation_credit_applied: real(),
	carry_forward_credit: real(),
	calculated_avoided_cost: real(),
	calculated_export_credit: real(),
	calculated_net_savings: real(),
	counterfactual_bill: real(),
	pdf_filename: text(),
	raw_extracted_json: text(),
	created_at: text().notNull()
});

// 2. Utility Bill Charges (Line Items & Rate Schedules)
export const utilityBillChargesTable = sqliteTable('utility_bill_charges', {
	id: int().primaryKey({ autoIncrement: true }),
	bill_id: int().notNull(),
	charge_category: text().notNull(), // 'energy' | 'surcharge' | 'fixed' | 'outflow_credit'
	charge_name: text().notNull(),
	start_date: text(),
	end_date: text(),
	start_time: text(), // '14:00'
	end_time: text(), // '19:00'
	is_all_day: int().notNull().default(1),
	days_of_week: text().default('all'), // 'weekdays' | 'weekends' | 'all'
	rate: real(),
	fixed_amount: real(),
	billed_kwh: real(),
	billed_amount: real(),
	is_credit: int().notNull().default(0)
});

// 3. System Financial Settings (Payback / ROI Configuration)
export const systemFinancialSettingsTable = sqliteTable('system_financial_settings', {
	id: int().primaryKey({ autoIncrement: true }),
	site_id: text().notNull().unique(),
	user_email: text().notNull(),
	net_system_cost: real().notNull().default(0),
	install_date: text().notNull().default('2024-11-14'),
	notes: text()
});
```

---

## File Implementation Breakdown in `compareenergy`

1. **Schema & D1 Migrations**:
   - Update `src/db/schema.ts` with the tables above.
   - Run `bun run db:generate` and `bun run d1:migrate:local` (and remote via wrangler).

2. **PDF Parser (`src/lib/billParser.ts`)**:
   - Extract raw text from uploaded PDF.
   - Match Consumers Energy patterns:
     - Header: `Summer(Billed MM/DD/YYYY - MM/DD/YYYY)` or `Non-Summer(...)`
     - On-Peak Energy `(2pm- 7pm) {kwh}@ {rate} ${dollars}`
     - Off-Peak Energy `{kwh}@ {rate} ${dollars}`
     - Self Generated Outflow lines (`Energy Winter`, `PSCR`, `Total Generation Credit`)
     - Other charges: `Distribution`, `PSCR`, `System Access`, etc.
   - Return structured preview JSON.

3. **Savings Engine (`src/lib/savingsEngine.ts`)**:
   - Queries `tesla_energy_table` for the bill's exact dates.
   - Converts 5-minute interval records:
     - If Summer: check weekday `14:00`–`19:00` for Peak, all other times for Off-Peak.
     - If Winter: all-day standard rates.
   - Avoided cost = `(solar_consumed + battery_consumed) * (base_rate + surcharges)`.
   - Export credits = `solar_exported * outflow_rate`.
   - Net savings = Avoided cost + Export credits.
   - Hypothetical bill = `(total_home_load * rates) + fixed_fees`.

4. **Web UI**:
   - `src/routes/bills/+page.svelte` (Upload PDF, preview extracted rates, bill history list).
   - `src/routes/savings/+page.svelte` (Summary cards, Payback % progress bar, break-even estimate, What You Paid vs What You Would Have Paid).
   - Update navigation in `src/routes/tesla/energy/+page.svelte`.
