# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary users:** Personal and household solar + battery owners (and open-source self-hosters) tracking their own home energy production, utility billing, and payback.
- **Jobs to be done:** Reconcile utility bills against smart-meter and inverter/battery telemetry, track solar payback and Time-of-Use (TOU) savings, monitor daily energy health, and glance at live summaries on TRMNL e-ink displays or in the terminal.

## Product Purpose

CompareEnergy unifies fragmented home energy data—Tesla Powerwall, Enphase microinverters, UtilityAPI smart meters, Ecobee thermostats, and utility bill PDFs—into a single self-hostable household dashboard that measures true avoided utility cost, export credits, battery peak arbitrage, and system break-even progress.

## Positioning

Instead of trusting any single vendor app in isolation, CompareEnergy cross-checks four independent hardware/utility telemetry sources against actual Consumers Energy Time-of-Use rate schedules and utility bill PDFs on a single self-hosted Cloudflare Workers + D1 + R2 deployment.

## Operating Context

- **Web dashboard:** Authenticated via Better Auth (Google/GitHub OAuth, optionally restricted by `ALLOWED_EMAILS`), used on desktop and mobile browsers for syncing intervals, uploading monthly bill PDFs, calibrating HVAC power draw, and reviewing 4-way daily comparisons.
- **E-Ink & Terminal companions:** TRMNL e-ink display (via Recipe polling `GET /api/trmnl/data` + Liquid templates, or OAuth plugin `/trmnl/markup`) and the Bun terminal UI (`bun run tui`) authenticated via scoped `ce_...` API tokens.
- **Automated background sync:** Hourly Cloudflare Worker Cron trigger (`15 * * * *`) refreshing Tesla, Enphase, UtilityAPI, and Ecobee telemetry.

## Capabilities and Constraints

- **Confirmed capabilities:**
  - 4-way daily energy reconciliation across Tesla Powerwall, Enphase v4, UtilityAPI smart meter, and Ecobee 5-minute runtime intervals (plus CSV import and HVAC kW auto-calibration).
  - Consumers Energy TOU utility bill PDF parsing (deterministic regex + Gemini / Cloudflare Workers AI fallback), R2 PDF archival, and payback/break-even engine.
  - Natural-language telemetry Q&A (`Ask Energy` drawer and `/ask`) backed by Gemini with Workers AI fallback.
  - TRMNL Recipe Liquid templates + `/api/trmnl/data` endpoint, and Bun TUI (`tui/`).
- **Technical constraints:**
  - Runs on Cloudflare Workers (`@sveltejs/adapter-cloudflare`) with Cloudflare D1 (SQLite; <= 100 bound parameters per SQL statement), R2 (`compare-energy-bills`), and Workers AI (`env.AI`) using `bun` and Vite+ (`vp`).
  - SvelteKit 3 + Svelte 5 runes + TypeScript.
  - Designed to stay within Cloudflare Workers / D1 / Enphase Watt free-tier quotas.

## Brand Commitments

- **Product name:** CompareEnergy.
- **Identity:** Honest, household-owned energy telemetry tool—never fabricate savings, meter readings, or customer claims.

## Evidence on Hand

- Real Consumers Energy TOU rate structures and bill parsing fixtures (`src/lib/billParser.ts`, `src/lib/savingsEngine.ts`).
- Four-source comparison and calibration test suites (`src/lib/server/comparisonEngine.spec.ts`, `src/lib/server/hvacCalibration.spec.ts`, `src/lib/server/ecobee.spec.ts`, `src/lib/server/utilityapi.spec.ts`).
- Live TRMNL Recipe Liquid templates (`trmnl-recipe/`) and Bun TUI (`tui/`).

## Product Principles

1. **Reconcile truth across sources:** Never rely on a single vendor total when utility smart meter, inverter, battery, and bill PDFs can cross-check each other.
2. **Respect real tariff & timezone boundaries:** Compute TOU peak/off-peak windows, export credits, and daily rollups in the site's local timezone (`America/Detroit` default) rather than raw UTC.
3. **Self-hostable on free tiers:** Keep database batching, API throttling, and Worker subrequests lean so any homeowner can run their own instance on Cloudflare's free tier.
4. **Clear recovery on every failure:** Integrations, OAuth flows, and sync jobs must surface exact connection/token status and actionable recovery paths.
