<script lang="ts">
	import { getContext } from 'svelte';
	import { goto } from '$app/navigation';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const openAskDrawer = getContext<((prompt?: string) => void) | undefined>('ask-energy');

	const QUICK_QUESTIONS = [
		'Compare Enphase vs Tesla solar over the last 30 days',
		'How much of my home load went to AC/heating?',
		'Does Consumers Energy match my Powerwall grid meter?',
		'When will my solar panels break even?'
	] as const;

	const OVERVIEW_RANGES = [
		{ id: 'all', label: 'All Time', prefix: 'All-Time' },
		{ id: 'year', label: 'YTD', prefix: 'YTD' },
		{ id: '90d', label: '90D', prefix: '90d' },
		{ id: '30d', label: '30D', prefix: '30d' },
		{ id: '7d', label: '7D', prefix: '7d' }
	] as const;

	function formatKwh(val: number | null | undefined): string {
		if (val === null || val === undefined || Number.isNaN(val)) return '—';
		return `${val.toLocaleString('en-US', { maximumFractionDigits: 1 })} kWh`;
	}

	function formatUsd(val: number | null | undefined): string {
		if (val === null || val === undefined || Number.isNaN(val)) return '—';
		return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	}

	let summary = $derived(data.comparisonSummary);
	let payback = $derived(data.payback);
	let overview = $derived(data.overview);
	let activeRange = $derived(data.range ?? 'all');
	let activeRangeMeta = $derived(
		OVERVIEW_RANGES.find((r) => r.id === activeRange) ?? OVERVIEW_RANGES[0]
	);

	function setOverviewRange(nextRange: string) {
		void goto(nextRange === 'all' ? '/' : `/?range=${encodeURIComponent(nextRange)}`);
	}
</script>

<svelte:head>
	<title>Overview — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">
				{data.user ? (data.site?.name ?? 'Grid Command Center') : 'CompareEnergy Terminal'}
			</h1>
			<p class="gw-subtitle">
				{#if data.user}
					Four-meter reconciliation, Consumers Energy TOU bill audit, and solar payback telemetry{data
						.site?.utilityName
						? ` · ${data.site.utilityName}`
						: ''}.
				{:else}
					Reconcile Enphase microinverters, Tesla Powerwall CTs, UtilityAPI revenue meters, and
					Ecobee HVAC runtime in one terminal.
				{/if}
			</p>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			{#if data.user}
				<a href="/compare" class="gw-btn gw-btn-primary">4-Way Compare</a>
				<a href="/bills" class="gw-btn gw-btn-secondary">Upload Bill</a>
				<button type="button" onclick={() => openAskDrawer?.()} class="gw-btn gw-btn-secondary">
					Ask AI Analyst
				</button>
			{:else}
				<a href="/login" class="gw-btn gw-btn-primary">Sign In to Workspace</a>
				<a href="/trmnl/settings" class="gw-btn gw-btn-secondary">TRMNL Setup</a>
			{/if}
		</div>
	</header>

	{#if !data.user}
		<!-- Public Unauthenticated Entry Overview -->
		<section aria-label="Meter Routes Overview" class="gw-kpi-strip">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Utility Route</span>
					<span class="gw-route-dot bg-[var(--color-route-grid)]" aria-hidden="true"></span>
				</div>
				<div class="text-sm font-semibold text-[var(--color-ink)]">UtilityAPI &amp; Bills</div>
				<p class="gw-kpi-meta">
					Cross-check Consumers Energy PDF statements and Smart Meter forward/reverse intervals.
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Solar Route</span>
					<span class="gw-route-dot bg-[var(--color-route-solar)]" aria-hidden="true"></span>
				</div>
				<div class="text-sm font-semibold text-[var(--color-ink)]">Enphase Microinverters</div>
				<p class="gw-kpi-meta">
					Track panel-level AC production against Powerwall CT clamps with throttle-safe sync.
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Storage Route</span>
					<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
				</div>
				<div class="text-sm font-semibold text-[var(--color-ink)]">Tesla Powerwall CTs</div>
				<p class="gw-kpi-meta">
					Verify grid import/export, home load, and peak TOU battery arbitrage savings.
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Thermal Route</span>
					<span class="gw-route-dot bg-[var(--color-route-hvac)]" aria-hidden="true"></span>
				</div>
				<div class="text-sm font-semibold text-[var(--color-ink)]">Ecobee HVAC</div>
				<p class="gw-kpi-meta">
					Calibrate 5-minute cooling and heating stages against home load and outdoor temperature.
				</p>
			</div>
		</section>

		<section class="gw-panel">
			<div class="gw-panel-header">
				<div>
					<h2 class="gw-h2">Authenticate to Access Full Site Telemetry</h2>
					<p class="text-xs text-[var(--color-ink-muted)]">
						Sign in with your household account to unlock complete historical telemetry across every
						meter, bill, and companion display.
					</p>
				</div>
				<a href="/login" class="gw-btn gw-btn-primary">Sign In</a>
			</div>

			<div class="grid grid-cols-1 gap-px bg-[var(--color-border)] sm:grid-cols-2">
				<div class="space-y-1 bg-[var(--color-surface)] p-4">
					<h3 class="gw-h3">Full-History 4-Way Reconciliation</h3>
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Reconcile all stored intervals (<code class="gw-mono">7D</code>,
						<code class="gw-mono">30D</code>,
						<code class="gw-mono">90D</code>, <code class="gw-mono">YTD</code>,
						<code class="gw-mono">All Time</code>, or custom ranges) across Enphase, Tesla CT,
						UtilityAPI, and Ecobee in your local timezone.
					</p>
				</div>

				<div class="space-y-1 bg-[var(--color-surface)] p-4">
					<h3 class="gw-h3">TOU Bill Parsing &amp; R2 Archives</h3>
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Extract Consumers Energy and other utility PDFs via regex + Gemini / Workers AI
						fallback, audit line items, and archive originals in Cloudflare R2.
					</p>
				</div>

				<div class="space-y-1 bg-[var(--color-surface)] p-4">
					<h3 class="gw-h3">Cumulative Payback &amp; Seasonal ROI</h3>
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Track avoided grid cost, export credits, Powerwall peak arbitrage, Summer vs. Non-Summer
						TOU uplift, and break-even progress across every statement.
					</p>
				</div>

				<div class="space-y-1 bg-[var(--color-surface)] p-4">
					<h3 class="gw-h3">Ask Energy AI, TRMNL &amp; Bun TUI</h3>
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Query your full D1 telemetry in plain language (<code class="gw-mono">⌘K</code>), power
						TRMNL e-ink displays, and issue scoped <code class="gw-mono">ce_...</code> bearer tokens for
						the terminal UI.
					</p>
				</div>
			</div>
		</section>
	{:else}
		<!-- 4-Route Live Telemetry Status Rail -->
		<section aria-label="Connected Meter Routes" class="gw-panel">
			<div
				class="grid grid-cols-1 divide-y divide-[var(--color-border)] sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4"
			>
				<a
					href="/integrations/utilityapi"
					class="flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-[var(--color-surface-subtle)]"
				>
					<div class="flex items-center gap-2.5">
						<span class="gw-route-dot bg-[var(--color-brand-utilityapi)]" aria-hidden="true"></span>
						<div>
							<div class="text-xs font-semibold text-[var(--color-ink)]">UtilityAPI Grid</div>
							<div class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
								{overview?.dateRanges.utilityapi.count ?? 0} intervals
							</div>
						</div>
					</div>
					<span
						class="gw-badge {overview?.providers.utilityapi?.connected
							? 'gw-badge-utilityapi'
							: 'gw-badge-neutral'}"
					>
						{overview?.providers.utilityapi?.connected ? 'Online' : 'Link'}
					</span>
				</a>

				<a
					href="/enphase"
					class="flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-[var(--color-surface-subtle)]"
				>
					<div class="flex items-center gap-2.5">
						<span class="gw-route-dot bg-[var(--color-brand-enphase)]" aria-hidden="true"></span>
						<div>
							<div class="text-xs font-semibold text-[var(--color-ink)]">Enphase Solar</div>
							<div class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
								{overview?.dateRanges.enphase.count ?? 0} days
							</div>
						</div>
					</div>
					<span
						class="gw-badge {overview?.providers.enphase?.connected
							? 'gw-badge-enphase'
							: 'gw-badge-neutral'}"
					>
						{overview?.providers.enphase?.connected ? 'Online' : 'Link'}
					</span>
				</a>

				<a
					href="/tesla/energy"
					class="flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-[var(--color-surface-subtle)]"
				>
					<div class="flex items-center gap-2.5">
						<span class="gw-route-dot bg-[var(--color-brand-tesla)]" aria-hidden="true"></span>
						<div>
							<div class="text-xs font-semibold text-[var(--color-ink)]">Tesla Powerwall</div>
							<div class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
								{overview?.dateRanges.tesla.count ?? 0} intervals
							</div>
						</div>
					</div>
					<span
						class="gw-badge {overview?.providers.tesla?.connected
							? 'gw-badge-tesla'
							: 'gw-badge-neutral'}"
					>
						{overview?.providers.tesla?.connected ? 'Online' : 'Link'}
					</span>
				</a>

				<a
					href="/integrations/ecobee"
					class="flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-[var(--color-surface-subtle)]"
				>
					<div class="flex items-center gap-2.5">
						<span class="gw-route-dot bg-[var(--color-brand-ecobee)]" aria-hidden="true"></span>
						<div>
							<div class="text-xs font-semibold text-[var(--color-ink)]">Ecobee HVAC</div>
							<div class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
								{overview?.dateRanges.ecobee.count ?? 0} intervals
							</div>
						</div>
					</div>
					<span
						class="gw-badge {overview?.providers.ecobee?.connected
							? 'gw-badge-ecobee'
							: 'gw-badge-neutral'}"
					>
						{overview?.providers.ecobee?.connected ? 'Online' : 'Link'}
					</span>
				</a>
			</div>
		</section>

		<!-- Telemetry Window Switcher + 4-Column Zero-Gap Hairline KPI Ledger -->
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="gw-segmented flex-wrap" role="group" aria-label="Overview telemetry window">
				{#each OVERVIEW_RANGES as r (r.id)}
					<button
						type="button"
						aria-pressed={activeRange === r.id}
						onclick={() => setOverviewRange(r.id)}
						class="gw-segmented-item"
					>
						{r.label}
					</button>
				{/each}
			</div>

			{#if summary && summary.totalDays > 0}
				<div class="gw-mono text-xs text-[var(--color-ink-faint)]">
					{summary.totalDays} days{summary.startDate && summary.endDate
						? ` · ${summary.startDate} → ${summary.endDate}`
						: ''}
				</div>
			{/if}
		</div>

		<section aria-label={`${activeRangeMeta.label} Telemetry Summary`} class="gw-kpi-strip">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>{activeRangeMeta.prefix} Solar Output</span>
					<span class="gw-route-dot bg-[var(--color-route-solar)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">
					{formatKwh(summary?.solar.totalEnphaseKwh || summary?.solar.totalTeslaKwh)}
				</div>
				<p class="gw-kpi-meta">
					{#if summary && summary.solar.sharedDays > 0}
						Enphase {summary.solar.totalEnphaseKwh} vs Tesla CT {summary.solar.totalTeslaKwh} ({summary
							.solar.pctDiff > 0
							? '+'
							: ''}{summary.solar.pctDiff}%)
					{:else}
						Sync Enphase or Tesla solar intervals
					{/if}
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>{activeRangeMeta.prefix} Grid Import / Export</span>
					<span class="gw-route-dot bg-[var(--color-route-grid)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">
					{formatKwh(summary?.grid.totalUtilityFwdKwh || summary?.grid.totalTeslaImportKwh)}
				</div>
				<p class="gw-kpi-meta">
					{#if summary}
						Exported {formatKwh(
							summary.grid.totalUtilityRevKwh || summary.grid.totalTeslaExportKwh
						)}
						{#if summary.grid.sharedImportDays > 0}
							· Meter Δ {summary.grid.importDeltaKwh > 0 ? '+' : ''}{summary.grid.importDeltaKwh} kWh
						{/if}
					{:else}
						No {activeRangeMeta.label.toLowerCase()} grid telemetry
					{/if}
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>{activeRangeMeta.prefix} HVAC Share</span>
					<span class="gw-route-dot bg-[var(--color-route-hvac)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">
					{summary?.hvac.hvacSharePct !== undefined ? `${summary.hvac.hvacSharePct}%` : '—'}
				</div>
				<p class="gw-kpi-meta">
					{#if summary && summary.hvac.totalEcobeeHvacKwh > 0}
						{summary.hvac.totalEcobeeHvacKwh} kWh HVAC of {summary.hvac.totalHomeLoadKwh} kWh load
					{:else}
						Calibrate Ecobee runtime in Integrations
					{/if}
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Cumulative Payback</span>
					<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value text-[var(--color-route-battery)]">
					{payback ? formatUsd(payback.totalSavingsToDate) : '—'}
				</div>
				<p class="gw-kpi-meta">
					{#if payback && payback.billCount > 0}
						{payback.percentPaidOff.toFixed(1)}% of {formatUsd(payback.netSystemCost)} paid off
					{:else}
						Upload utility bills to calculate ROI
					{/if}
				</p>
			</div>
		</section>

		<!-- Latest Day Snapshot & AI Analyst Panel -->
		<section
			aria-label="Workspace Modules and AI Analyst"
			class="grid grid-cols-1 gap-6 lg:grid-cols-3"
		>
			<div class="gw-panel lg:col-span-2">
				<div class="gw-panel-header">
					<div>
						<h2 class="gw-h2">Workspace Modules</h2>
						<p class="text-xs text-[var(--color-ink-muted)]">
							Direct routes for reconciliation, billing archives, sync consoles, and hardware.
						</p>
					</div>
				</div>
				<div
					class="grid grid-cols-1 divide-y divide-[var(--color-border)] sm:grid-cols-2 sm:divide-x sm:divide-y-0"
				>
					<div class="divide-y divide-[var(--color-border)]">
						<a
							href="/compare"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">4-Way Meter Compare</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Solar, grid meter, battery arbitrage, and Ecobee HVAC charts.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>

						<a
							href="/bills"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">
									Utility Bills &amp; R2 Archive
								</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Parse TOU PDFs ({overview?.dateRanges.bills.count ?? 0} bills stored) and inspect line
									items.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>

						<a
							href="/savings"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">
									Solar Payback &amp; Savings
								</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Break-even curve, seasonal TOU uplift, and counterfactual comparison.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>
					</div>

					<div class="divide-y divide-[var(--color-border)]">
						<a
							href="/tesla/energy"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">Tesla Sync Console</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Stream Powerwall energy intervals and backfill history via SSE.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>

						<a
							href="/enphase/compare"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">
									Enphase vs. Tesla Audit
								</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Benchmark microinverter production against main-panel CT readings.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>

						<a
							href="/settings/integrations"
							class="flex items-start justify-between gap-3 p-4 transition hover:bg-[var(--color-surface-subtle)]"
						>
							<div>
								<div class="text-sm font-semibold text-[var(--color-ink)]">
									Integrations, Theme &amp; API
								</div>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									Manage UtilityAPI, Ecobee, TRMNL displays, theme mode, and TUI tokens.
								</p>
							</div>
							<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true"
								>&rarr;</span
							>
						</a>
					</div>
				</div>
			</div>

			<div class="gw-panel flex flex-col justify-between">
				<div class="gw-panel-header">
					<h2 class="gw-h2">Ask Energy AI</h2>
					<span class="gw-badge gw-badge-grid">Live D1</span>
				</div>
				<div class="gw-panel-body flex flex-1 flex-col justify-between gap-4">
					<div class="space-y-2">
						<p class="text-xs text-[var(--color-ink-muted)]">
							Run natural-language telemetry audits directly against your D1 intervals and bill
							tables:
						</p>
						<div class="space-y-1.5">
							{#each QUICK_QUESTIONS as question (question)}
								<button
									type="button"
									onclick={() => openAskDrawer?.(question)}
									class="w-full rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-2 text-left text-xs font-medium text-[var(--color-ink)] transition hover:border-[var(--color-accent-text)] hover:bg-[var(--color-accent-tint)]"
								>
									{question}
								</button>
							{/each}
						</div>
					</div>

					{#if overview?.latestDaySnapshot}
						{@const snap = overview.latestDaySnapshot}
						<div
							class="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-xs"
						>
							<div class="flex items-center justify-between font-semibold text-[var(--color-ink)]">
								<span>Latest Telemetry ({snap.date})</span>
							</div>
							<div
								class="mt-1.5 grid grid-cols-2 gap-1.5 font-mono text-[11px] text-[var(--color-ink-muted)]"
							>
								<span>Solar: {snap.enphaseSolarKwh || snap.teslaSolarKwh} kWh</span>
								<span>Import: {snap.utilityFwdKwh || snap.teslaGridImportKwh} kWh</span>
								<span>Home: {snap.homeLoadKwh} kWh</span>
								<span>HVAC: {snap.ecobeeHvacKwh} kWh</span>
							</div>
						</div>
					{/if}
				</div>
			</div>
		</section>
	{/if}
</div>
