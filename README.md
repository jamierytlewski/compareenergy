<div align="center">

# CompareEnergy

**Unified Self-Hosted Home Energy Hub & Solar Payback Platform on Cloudflare Free Tier**

[![CI & Deploy](https://github.com/jamierytlewski/compareenergy/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/jamierytlewski/compareenergy/actions/workflows/deploy.yml)

[Cloudflare Workers](https://workers.cloudflare.com) · [SvelteKit 3](https://svelte.dev/docs/kit) · [Svelte 5](https://svelte.dev) · [TypeScript 7](https://www.typescriptlang.org) · [Tailwind CSS v4](https://tailwindcss.com) · [Bun](https://bun.sh) · [Vite+](https://viteplus.dev) · [MIT License](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jamierytlewski/compareenergy)

</div>

---

## ⚡ What It Does

**CompareEnergy** is a comprehensive, self-hosted home energy management hub designed to run seamlessly on the **Cloudflare Free Tier**. It reconciles real-time telemetry from solar inverters, battery storage, smart meters, and smart thermostats with utility billing data to track payback and optimize energy usage.

### Core Modules

1. **4-Way Energy Comparison (`/compare`)**
   - Reconciles telemetry from **Tesla Powerwall** (5-minute CTs), **Enphase v4** (microinverters), **Consumers Energy / UtilityAPI** (revenue smart meter), and **Ecobee** (5-minute HVAC runtime calibrated to kWh).
   - Identifies drift, phantom loads, and instantaneous generation vs. grid draw.
   - Web charts use TanStack Charts' native Svelte adapter with responsive axes, grouped value tooltips, touch and keyboard focus, and toggleable series legends. HVAC weather uses a separate right-hand °F axis. Enphase uses teal, distinct from Tesla red, in both light and dark themes.
   - **Year-over-year (`/compare/year-over-year`)** overlays daily readings by calendar date across 2–10 years: December 1 matches December 1 in every year. Defaults to month-to-date through yesterday in the site's timezone; select a past month or custom dates for other windows. Switch the graph between solar, home usage, grid import/export, Ecobee estimated HVAC energy/runtime, outdoor temperature, and estimated 65°F-base heating/cooling degree days. Missing data leaves gaps, with exact daily values and source day coverage below. Summary changes use only matching days with data in both years; degree days use daily mean temperatures, not weather-station observations.
   - The Enphase solar audit (`/enphase/compare`) charts daily hourly production or a month's average production by local clock hour, with observation counts for each source. It compares complete 30-minute periods using 15-minute production-meter readings and Tesla's 5- or 30-minute history. Incomplete hours are excluded rather than filled with zero; repeated daylight-saving hours count as separate observations.

2. **Utility Bill Archive & Solar Payback (`/bills` & `/savings`)**
   - Upload utility bills as PDFs directly to **Cloudflare R2**.
   - Automatically extracts Time-of-Use (TOU) tiers, demand charges, and surcharges using fast regex parsers with a **Gemini / Workers AI** fallback.
   - Cross-checks billed kWh against smart meter telemetry and projects real solar + battery ROI break-even dates.
   - The savings chart stacks actual bills and net savings beside the estimated bill without solar and battery. Tooltips show the full billing period and dollar amounts; negative amounts stay signed and unavailable amounts are omitted.

3. **Ecobee HVAC Auto-Calibration (`/integrations/ecobee`)**
   - Syncs 5-minute `runtimeReport` intervals (or direct Ecobee CSV exports).
   - Auto-estimates real compressor/fan kW draw by correlating HVAC runtime with overlapping 5-minute Powerwall home load telemetry.

4. **TRMNL E-Ink Display Plugin (`/trmnl/*`)**
   - Dedicated webhook & markup endpoints powering custom TRMNL e-ink dashboards.
   - Supports 3 selectable layouts: `Classic Powerwall`, `Solar Compare`, and `Monthly Savings & Payback`.

5. **"Ask Energy" Natural Language Analyst (`/compare`, web drawer & Bun TUI)**
   - Conversational AI energy analyst over your local D1 database.
   - Query your energy stats directly in the web app or via the companion Bun terminal interface (`bun run tui`, `bun run tui -- --demo`, `bun run tui -- --ask "What was my solar generation yesterday?"`).

---

## 🛠️ Tech Stack

- **Framework**: SvelteKit 3 + Svelte 5 (Runes)
- **Language**: TypeScript 7 (`svelte-check --tsgo`, via `@typescript/native`), with TypeScript 6 kept for Svelte tooling that needs the JavaScript compiler API.
- **Deployment**: Cloudflare Workers (Static Assets, D1 SQLite, R2 Storage, Workers AI, Cron Triggers)
- **ORM & Migrations**: Drizzle ORM
- **Authentication**: Better Auth (Google & GitHub OAuth, session management)
- **Styling**: Tailwind CSS v4
- **Runtime & Tooling**: Bun, Vite+ (`vp`)

---

## 🚀 Self-Hosting on Cloudflare Free Tier

### One-Click Deploy (Recommended)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jamierytlewski/compareenergy)

Clicking **Deploy to Cloudflare** clones this repository to your GitHub or GitLab account, automatically provisions the required Cloudflare resources from [`cloudflare.config.ts`](cloudflare.config.ts), runs the D1 Drizzle migrations, and deploys the Worker:

- **Provisioned automatically:** D1 database (`compare_energy` + migrations in `drizzle/migrations`), R2 bucket (`BILLS_BUCKET`), Workers AI (`AI`), and hourly Cron Trigger (`15 * * * *`).
- **Prerequisites:** Ensure **R2** is enabled in your Cloudflare dashboard (free tier included; Cloudflare requires a payment method on file to activate R2), and supply `BETTER_AUTH_SECRET` + `CRON_SECRET` in the setup wizard.
- **Post-deploy setup:**
  1. Note your live Worker URL (`https://<worker>.<subdomain>.workers.dev`) and set `BETTER_AUTH_URL` and `TRUSTED_ORIGINS` to that origin in **Workers & Pages -> Settings -> Variables and Secrets** (if not known ahead of time).
  2. Configure at least one OAuth app (Google or GitHub) with callback URL `https://<worker>.<subdomain>.workers.dev/api/auth/callback/google` or `/api/auth/callback/github`, and add its client ID/secret as Worker secrets.
  3. Optionally add energy provider secrets (`TESLA_CLIENT_ID`, `ENPHASE_API_KEY`, `UTILITY_API_KEY`, `ECOBEE_API_KEY`, `TRMNL_CLIENT_ID`, etc. from [`.env.example`](.env.example)) in **Variables and Secrets** or connect providers in the app UI.

---

## 🔧 Manual Setup

Follow these step-by-step instructions to deploy your own instance of CompareEnergy manually.

### Prerequisites

- [Bun](https://bun.sh) and [Node.js](https://nodejs.org) (22.18+, required for the Cloudflare `cf` CLI) installed locally.
- A [Cloudflare Account](https://dash.cloudflare.com) (Free tier is fully supported).

### Step 1: Clone & Install Dependencies

```bash
# Fork this repository first, then replace `your-username` with your GitHub username
git clone https://github.com/your-username/compareenergy.git
cd compareenergy
cp .env.example .env
cp .dev.vars.example .dev.vars   # Used by local Vite/workerd dev & preview (`vp dev` / `bun run preview`); see .env.example for all optional provider/TUI/migration vars
bun install
```

### Step 2: Configure Cloudflare D1 & R2

1. [`cloudflare.config.ts`](cloudflare.config.ts) is committed at the repo root. For manual self-hosting, either update the D1 database `id` in `cloudflare.config.ts` with your new D1 database ID (and update or remove `domains`) or start fresh from `cloudflare.config.example.ts`:
   ```bash
   cp cloudflare.config.example.ts cloudflare.config.ts
   ```
2. Create a remote D1 SQLite database:
   ```bash
   ./node_modules/.bin/cf d1 create --name compare_energy
   ```
3. Update `cloudflare.config.ts` (and the D1 database ID in `package.json` / `.github/workflows/deploy.yml`) with your new database's ID.
4. Run database migrations:
   ```bash
   bun run d1:migrate:local
   # For production deployment:
   bun run d1:migrate
   ```
5. Create your Cloudflare R2 bucket for bill PDF uploads:
   ```bash
   ./node_modules/.bin/cf r2 buckets create --name compare-energy-bills
   ```

### Step 3: Configure Authentication & Secrets

Edit your `.env` (for Vite/Bun scripts) and `.dev.vars` (for local Cloudflare Workers dev/preview) files and set up your auth credentials:

- **Google OAuth**: Create credentials in the [Google Cloud Console](https://console.cloud.google.com/) with callback URL `https://your-domain.workers.dev/api/auth/callback/google` (or `http://localhost:5173/api/auth/callback/google` for local dev).
- **GitHub OAuth**: Create an OAuth App in GitHub Developer Settings with callback URL `https://your-domain.workers.dev/api/auth/callback/github`.
- **Better Auth Secret (`BETTER_AUTH_SECRET`)**: Generate a secure secret using `openssl rand -hex 32`.
- **Public URL (`BETTER_AUTH_URL`)**: Set to your public app origin (e.g., `https://your-domain.workers.dev` in production, or `http://localhost:5173` locally).
- **Trusted Origins (`TRUSTED_ORIGINS`)**: Comma-separated list of allowed origins for Better Auth and Vite CSRF/host checks (e.g., `https://your-domain.workers.dev`).
- **Allowed Household Emails (`ALLOWED_EMAILS`)**: **Strongly recommended for single-household deployments** — set a comma-separated list of authorized email addresses (e.g., `you@example.com,partner@example.com`) so unauthorized users cannot sign in or create accounts via OAuth.
- **Cron Secret (`CRON_SECRET`)**: Shared bearer secret required by `/api/cron/*` endpoints (`Authorization: Bearer <CRON_SECRET>`).

### Step 4: Connect Energy Providers

Configure your optional energy integrations in `.env`:

- **Tesla Fleet API**: `TESLA_CLIENT_ID`, `CLIENT_SECRET`.
- **Enphase API v4**: `ENPHASE_API_KEY`, `ENPHASE_CLIENT_ID`, `ENPHASE_CLIENT_SECRET` (callback endpoint at `/enphase/callback`).
- **UtilityAPI**: `UTILITY_API_KEY`, `UTILITY_API_WEBHOOK_SECRET` (webhook endpoint at `/utilityapi/webhook`).
- **Ecobee**: `ECOBEE_API_KEY` (or upload CSVs directly through the UI).
- **TRMNL**: `TRMNL_CLIENT_ID`, `TRMNL_CLIENT_SECRET`.

Tesla site and Enphase system selections must be verified against the connected provider account before they are saved. UtilityAPI's shared server key is available only when `ALLOWED_EMAILS` contains exactly one email and the caller matches it; other users must supply their own token. Blank tokens never implicitly resolve to server credentials, and automated sync rechecks the connection owner's eligibility for shared-key access.

Ecobee CSV identifiers are scoped to the household site unless they match a thermostat authorized by its connected Ecobee account. Runtime queries and recalculation require matching site ownership; unassigned legacy rows are excluded rather than claimed by thermostat ID. Reimport CSVs or resync the provider to restore such history to the correct site. Bills with an explicit owner remain private to that owner regardless of site associations. Unlinked TRMNL devices require a signed management link or an already-owned Tesla site before claiming, including self-hosted deployments; settings writes cannot claim devices.

Enphase's daily history and production-meter intervals are stored separately. Interval sync runs every six hours with a two-hour overlap for late readings; it requires a production meter and the corresponding Enphase API access. The Watt plan allows 1,000 calls per month: hourly daily-summary calls plus four interval calls per day use roughly 840–868 calls, before manual syncs or backfills. Enphase documents a two-year limit for interval telemetry; daily history can extend further.

### Step 5: Local Development & Testing

Run the development server using Vite+ (`vp`):

```bash
vp dev
# or:
bun run dev
```

Run code checks, linter, type-checker, and tests:

```bash
vp check          # Format, Oxlint & type-aware lint
bun run check     # SvelteKit sync & TypeScript 7 (tsgo) check
vp test --run     # Unit tests (Vitest)
```

### Step 6: Build & Deploy to Cloudflare Workers

#### Option A: Automatic Deploy on GitHub Push (Recommended)

This repository includes [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which runs `vp check`, `bun run check` (`svelte-check --tsgo`), unit tests, and a `cf deploy --prebuilt --dry-run` Worker check on pull requests, and applies remote D1 migrations plus `cf deploy --prebuilt` automatically whenever you push to `main`:

1. In the Cloudflare Dashboard (**My Profile -> API Tokens -> Create Token**), start from the **Edit Cloudflare Workers** template and ensure it includes:
   - **Account -> Workers Scripts -> Edit**
   - **Account -> D1 -> Edit**
   - **Account -> Workers R2 Storage -> Edit**
2. In your GitHub repo (**Settings -> Secrets and variables -> Actions**), add two repository secrets:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
3. One-time runtime secrets (`BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `ENPHASE_API_KEY`, etc.) live safely in **Cloudflare Workers -> `compareenergy` -> Settings -> Variables and Secrets** (not in GitHub). Once set, every `git push origin main` validates, migrates D1, and deploys automatically.

#### Option B: Manual Local Deploy

```bash
bun run build
bun run deploy   # Applies pending remote D1 migrations and deploys the prebuilt Worker via `cf deploy --prebuilt`
```

To set an individual secret from the CLI (until `cf` adds single-secret updates), use `npx wrangler secret put <SECRET_NAME> --name compareenergy`.

_(Optional)_ If migrating from an existing Supabase database:

```bash
bun run migrate:supabase -- --dry-run
```

---

## 📄 License

Distributed under the MIT License. See [LICENSE](LICENSE) for more information.
