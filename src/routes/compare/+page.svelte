<script lang="ts">
	import { goto } from '$app/navigation';
	import EnergyChart from '#lib/components/EnergyChart.svelte';
	import type { EnergySeries } from '#lib/charts/energyChart.ts';
	import type { UnifiedDailyComparison } from '#lib/server/comparisonEngine.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type LensTab = 'solar' | 'grid' | 'hvac';
	type SortKey =
		| 'date'
		| 'enphaseSolarKwh'
		| 'teslaSolarKwh'
		| 'solarDeltaKwh'
		| 'utilityFwdKwh'
		| 'teslaGridImportKwh'
		| 'gridImportDeltaKwh'
		| 'homeLoadKwh'
		| 'ecobeeHvacKwh'
		| 'hvacSharePct'
		| 'avgOutdoorTempF';

	let activeLens = $state<LensTab>('solar');
	let sortKey = $state<SortKey>('date');
	let sortDir = $state<'asc' | 'desc'>('desc');
	let customStartOverride = $state<string | null>(null);
	let customEndOverride = $state<string | null>(null);
	let rangeError = $state<string | null>(null);

	let customStart = $derived(customStartOverride ?? data.comparison?.startDate ?? '');
	let customEnd = $derived(customEndOverride ?? data.comparison?.endDate ?? '');

	function setRange(nextRange: string) {
		rangeError = null;
		customStartOverride = null;
		customEndOverride = null;
		goto(`/compare?range=${encodeURIComponent(nextRange)}`);
	}

	function applyCustomRange(e: SubmitEvent) {
		e.preventDefault();
		if (!customStart) return;
		if (customEnd && customStart > customEnd) {
			rangeError = 'Start date must be on or before end date.';
			return;
		}
		rangeError = null;
		const params = new URLSearchParams({ range: 'custom', start: customStart });
		if (customEnd) params.set('end', customEnd);
		goto(`/compare?${params.toString()}`);
	}

	function toggleSort(key: SortKey) {
		if (sortKey === key) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortKey = key;
			sortDir = key === 'date' ? 'desc' : 'desc';
		}
	}

	let sortedRows = $derived.by(() => {
		const rows = [...(data.comparison?.daily ?? [])];
		rows.sort((a: UnifiedDailyComparison, b: UnifiedDailyComparison) => {
			if (sortKey === 'date') {
				return sortDir === 'asc' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
			}
			const av = a[sortKey] ?? -Infinity;
			const bv = b[sortKey] ?? -Infinity;
			return sortDir === 'asc' ? Number(av) - Number(bv) : Number(bv) - Number(av);
		});
		return rows;
	});

	// Keep the existing 60-day chart window; the full range remains in the table.
	let chartRows = $derived((data.comparison?.daily ?? []).slice(-60));

	let chartSeries = $derived.by((): EnergySeries<UnifiedDailyComparison>[] => {
		const make = (
			id: string,
			label: string,
			color: string,
			value: (day: UnifiedDailyComparison) => number | null,
			secondary = false
		): EnergySeries<UnifiedDailyComparison> => ({
			id,
			label,
			color,
			value,
			rows: chartRows,
			date: (day) => day.date,
			x: (day) => Date.parse(day.date) / 86_400_000,
			unit: secondary ? '°F' : 'kWh',
			secondary
		});
		if (activeLens === 'solar') {
			return [
				make('enphase', 'Enphase solar', 'var(--color-brand-enphase)', (day) =>
					day.hasEnphase ? day.enphaseSolarKwh : null
				),
				make('teslaSolar', 'Tesla solar', 'var(--color-brand-tesla)', (day) =>
					day.hasTesla ? day.teslaSolarKwh : null
				)
			];
		}
		if (activeLens === 'grid') {
			return [
				make('utilityImport', 'Utility import', 'var(--color-route-grid)', (day) =>
					day.hasUtilityApi ? day.utilityFwdKwh : null
				),
				make('teslaImport', 'Tesla import', 'var(--color-brand-tesla)', (day) =>
					day.hasTesla ? day.teslaGridImportKwh : null
				),
				make('utilityExport', 'Utility export', 'var(--color-route-battery)', (day) =>
					day.hasUtilityApi ? day.utilityRevKwh : null
				),
				make('teslaExport', 'Tesla export', 'var(--color-ink-muted)', (day) =>
					day.hasTesla ? day.teslaGridExportKwh : null
				)
			];
		}
		return [
			{
				...make('home', 'Total home load', 'var(--color-accent-text)', (day) =>
					day.homeLoadSource !== 'none' ? day.homeLoadKwh : null
				),
				line: true
			},
			make('hvac', 'Ecobee HVAC (estimated)', 'var(--color-brand-ecobee)', (day) =>
				day.hasEcobeeEnergy ? day.ecobeeHvacKwh : null
			),
			make('baseload', 'Non-HVAC baseload', 'var(--color-ink-muted)', (day) =>
				day.hasEcobeeEnergy ? day.nonHvacBaseloadKwh : null
			),
			make(
				'weather',
				'Outdoor temperature',
				'var(--color-route-solar)',
				(day) => day.avgOutdoorTempF,
				true
			)
		];
	});

	function formatChartDate(day: number) {
		return new Date(day * 86_400_000).toISOString().slice(5, 10);
	}
</script>

<svelte:head>
	<title>4-Way Compare — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">4-Way Energy Compare Hub</h1>
			<p class="gw-subtitle">
				Timezone-aligned cross-check across
				<strong class="text-[var(--color-ink)]">Tesla Powerwall</strong>,
				<strong class="text-[var(--color-ink)]">Enphase v4</strong>,
				<strong class="text-[var(--color-ink)]">UtilityAPI Smart Meter</strong>, and
				<strong class="text-[var(--color-ink)]">Ecobee HVAC</strong>.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/compare/year-over-year" class="gw-btn gw-btn-primary">Year-over-year</a>
			<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Integrations</a>
			<a href="/bills" class="gw-btn gw-btn-secondary">Bills</a>
			<a href="/savings" class="gw-btn gw-btn-primary">Savings</a>
		</div>
	</header>

	{#if !data.authenticated}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Sign In Required</h2>
				<span class="gw-badge gw-badge-warn">Auth</span>
			</div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Sign in to view your unified 4-way solar, utility meter, battery, and HVAC comparison.
				</p>
				<a href="/login?redirect=/compare" class="gw-btn gw-btn-primary">
					Continue to Sign In &rarr;
				</a>
			</div>
		</section>
	{:else if data.comparison}
		{const comp = $derived(data.comparison)}
		<!-- Range Filter & Source Coverage -->
		<section class="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
			<div class="flex flex-wrap items-center gap-3">
				<div class="gw-segmented" role="group" aria-label="Comparison range">
					{#each
						[
							{ id: '7d', label: '7D' },
							{ id: '30d', label: '30D' },
							{ id: '90d', label: '90D' },
							{ id: 'year', label: 'YTD' },
							{ id: 'all', label: 'All' }
						] as r (r.id)
					}
						<button
							type="button"
							aria-pressed={comp.range === r.id}
							onclick={() => setRange(r.id)}
							class="gw-segmented-item"
						>
							{r.label}
						</button>
					{/each}
				</div>

				<form onsubmit={applyCustomRange} class="flex flex-wrap items-center gap-2">
					<input
						type="date"
						value={customStart}
						oninput={(e) => {
							customStartOverride = e.currentTarget.value;
							rangeError = null;
						}}
						aria-label="Custom start date"
						aria-invalid={rangeError ? 'true' : undefined}
						class="gw-input w-auto px-2.5 py-1.5 text-xs"
					/>
					<span class="text-xs text-[var(--color-ink-faint)]">to</span>
					<input
						type="date"
						value={customEnd}
						oninput={(e) => {
							customEndOverride = e.currentTarget.value;
							rangeError = null;
						}}
						aria-label="Custom end date"
						aria-invalid={rangeError ? 'true' : undefined}
						class="gw-input w-auto px-2.5 py-1.5 text-xs"
					/>
					<button type="submit" class="gw-btn gw-btn-secondary gw-btn-sm">Apply</button>
					{#if rangeError}
						<span role="alert" class="text-xs font-medium text-[var(--color-status-danger)]">
							{rangeError}
						</span>
					{/if}
				</form>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<span class="gw-badge {comp.summary.sources.tesla ? 'gw-badge-tesla' : 'gw-badge-neutral'}">
					Tesla CT: {comp.summary.sources.tesla ? 'Active' : 'No Data'}
				</span>
				<span
					class="gw-badge {comp.summary.sources.enphase ? 'gw-badge-enphase' : 'gw-badge-neutral'}"
				>
					Enphase: {comp.summary.sources.enphase ? 'Active' : 'No Data'}
				</span>
				<span
					class="gw-badge {comp.summary.sources.utilityapi
						? 'gw-badge-utilityapi'
						: 'gw-badge-neutral'}"
				>
					UtilityAPI: {comp.summary.sources.utilityapi ? 'Active' : 'No Data'}
				</span>
				<span
					class="gw-badge {comp.summary.sources.ecobee ? 'gw-badge-ecobee' : 'gw-badge-neutral'}"
				>
					Ecobee: {comp.summary.sources.ecobee ? 'Active' : 'No Data'}
				</span>
			</div>
		</section>

		<!-- 3-Lens Discrepancy KPI Strip -->
		<section class="gw-kpi-strip gw-kpi-strip-3">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Lens 1 · Solar (Enphase vs Tesla)</span>
					<span
						class="gw-badge {Math.abs(comp.summary.solar.pctDiff) <= 4
							? 'gw-badge-ok'
							: 'gw-badge-warn'}"
					>
						{comp.summary.solar.pctDiff > 0 ? '+' : ''}{comp.summary.solar.pctDiff}%
					</span>
				</div>
				<div class="gw-kpi-value">
					{comp.summary.solar.deltaKwh > 0 ? '+' : ''}{comp.summary.solar.deltaKwh}
					<span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">
					Enphase
					<strong class="text-[var(--color-brand-enphase)]">
						{comp.summary.solar.totalEnphaseKwh}
					</strong>
					· Tesla CT
					<strong class="text-[var(--color-brand-tesla)]">
						{comp.summary.solar.totalTeslaKwh}
					</strong>
					({comp.summary.solar.sharedDays} shared days)
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Lens 2 · Grid (UtilityAPI vs Tesla)</span>
					<span class="gw-badge gw-badge-utilityapi">
						Import {comp.summary.grid.importPctDiff > 0 ? '+' : ''}{
							comp.summary.grid.importPctDiff
						}%
					</span>
				</div>
				<div class="gw-kpi-value">
					{comp.summary.grid.importDeltaKwh > 0 ? '+' : ''}{comp.summary.grid.importDeltaKwh}
					<span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">
					Fwd: Utility <strong>{comp.summary.grid.totalUtilityFwdKwh}</strong> vs Tesla
					<strong>{comp.summary.grid.totalTeslaImportKwh}</strong> · Rev: Utility
					<strong>{comp.summary.grid.totalUtilityRevKwh}</strong> vs Tesla
					<strong>{comp.summary.grid.totalTeslaExportKwh}</strong>
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Lens 3 · Home Load &amp; HVAC</span>
					<span class="gw-badge gw-badge-ecobee">
						{comp.summary.hvac.avgOutdoorTempF !== null
							? `Avg ${comp.summary.hvac.avgOutdoorTempF}°F`
							: 'No Temp'}
					</span>
				</div>
				<div class="gw-kpi-value">
					{comp.summary.hvac.hvacSharePct}% <span class="gw-kpi-unit">HVAC</span>
				</div>
				<p class="gw-kpi-meta">
					HVAC
					<strong class="text-[var(--color-brand-ecobee)]">
						{comp.summary.hvac.totalEcobeeHvacKwh} kWh
					</strong>
					· Baseload <strong>{comp.summary.hvac.totalNonHvacBaseloadKwh} kWh</strong> · Total
					<strong>{comp.summary.hvac.totalHomeLoadKwh} kWh</strong>
				</p>
			</div>
		</section>

		<!-- Interactive energy comparison -->
		<section class="gw-panel">
			<div class="gw-panel-header">
				<div class="gw-segmented flex-wrap" role="group" aria-label="Chart lens">
					<button
						type="button"
						aria-pressed={activeLens === 'solar'}
						onclick={() => (activeLens = 'solar')}
						class="gw-segmented-item"
					>
						Solar: Enphase vs Tesla
					</button>
					<button
						type="button"
						aria-pressed={activeLens === 'grid'}
						onclick={() => (activeLens = 'grid')}
						class="gw-segmented-item"
					>
						Grid: UtilityAPI vs Tesla
					</button>
					<button
						type="button"
						aria-pressed={activeLens === 'hvac'}
						onclick={() => (activeLens = 'hvac')}
						class="gw-segmented-item"
					>
						Home Load vs Ecobee HVAC
					</button>
				</div>
				<div class="gw-mono text-xs text-[var(--color-ink-faint)]">
					{chartRows.length} day(s) ({comp.timezone}){comp.daily.length > 60
						? ' · latest 60 days'
						: ''}
				</div>
			</div>

			<div class="gw-panel-body">
				{#if chartRows.length === 0}
					<div class="py-12 text-center text-sm text-[var(--color-ink-muted)]">
						No intervals found across the selected window. Connect providers or adjust your date
						range.
					</div>
				{:else}
					{#key activeLens}
						<EnergyChart
							series={chartSeries}
							mode={activeLens === 'hvac' ? 'stacked' : 'grouped'}
							unit="Energy (kWh)"
							formatX={formatChartDate}
							ariaLabel={`${activeLens === 'solar' ? 'Solar: Enphase vs Tesla' : activeLens === 'grid' ? 'Grid: UtilityAPI vs Tesla' : 'Home load vs Ecobee HVAC with outdoor temperature on the right axis'} comparison across ${chartRows.length} days`}
						/>
					{/key}
				{/if}
			</div>
		</section>

		<!-- Sortable Daily 4-Way Table -->
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 id="compare-table-title" class="gw-h2">Daily 4-Way Comparison Table</h2>
				<span class="hidden text-xs text-[var(--color-ink-faint)] sm:inline">
					Click column headers to sort
				</span>
			</div>

			{#if sortedRows.length === 0}
				<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
					No comparison rows available.
				</div>
			{:else}
				<div
					class="flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-4 py-2.5 sm:hidden"
				>
					<label
						for="compare-mobile-sort"
						class="text-xs font-semibold text-[var(--color-ink-muted)]"
					>
						Sort
					</label>
					<select
						id="compare-mobile-sort"
						aria-label="Sort comparison table"
						bind:value={sortKey}
						class="gw-select gw-select-sm flex-1"
					>
						<option value="date">Date</option>
						<option value="enphaseSolarKwh">Enphase (kWh)</option>
						<option value="teslaSolarKwh">Tesla Solar (kWh)</option>
						<option value="solarDeltaKwh">Solar Δ (kWh)</option>
						<option value="utilityFwdKwh">Util Fwd (kWh)</option>
						<option value="teslaGridImportKwh">Tesla Imp (kWh)</option>
						<option value="gridImportDeltaKwh">Grid Δ (kWh)</option>
						<option value="homeLoadKwh">Home Load (kWh)</option>
						<option value="ecobeeHvacKwh">HVAC (kWh)</option>
						<option value="hvacSharePct">HVAC %</option>
						<option value="avgOutdoorTempF">Outdoor Temp (°F)</option>
					</select>
					<button
						type="button"
						onclick={() => (sortDir = sortDir === 'asc' ? 'desc' : 'asc')}
						aria-label={sortDir === 'asc' ? 'Sort descending' : 'Sort ascending'}
						class="gw-btn gw-btn-secondary gw-btn-sm"
					>
						{sortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
					</button>
				</div>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap rounded-none border-0"
					tabindex="0"
					role="region"
					aria-labelledby="compare-table-title"
				>
					<table class="gw-table gw-table-stack gw-table-stack-sortable text-xs">
						<thead>
							<tr>
								<th
									scope="col"
									aria-sort={
										sortKey === 'date' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('date')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Date</span>
										<span aria-hidden="true">
											{sortKey === 'date' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'enphaseSolarKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('enphaseSolarKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Enphase</span>
										<span aria-hidden="true">
											{sortKey === 'enphaseSolarKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'teslaSolarKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('teslaSolarKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Tesla Solar</span>
										<span aria-hidden="true">
											{sortKey === 'teslaSolarKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'solarDeltaKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('solarDeltaKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Solar Δ</span>
										<span aria-hidden="true">
											{sortKey === 'solarDeltaKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'utilityFwdKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('utilityFwdKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Util Fwd</span>
										<span aria-hidden="true">
											{sortKey === 'utilityFwdKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'teslaGridImportKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('teslaGridImportKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Tesla Imp</span>
										<span aria-hidden="true">
											{sortKey === 'teslaGridImportKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'gridImportDeltaKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('gridImportDeltaKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Grid Δ</span>
										<span aria-hidden="true">
											{sortKey === 'gridImportDeltaKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'homeLoadKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('homeLoadKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Home Load</span>
										<span aria-hidden="true">
											{sortKey === 'homeLoadKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'ecobeeHvacKwh'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('ecobeeHvacKwh')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>HVAC kWh</span>
										<span aria-hidden="true">
											{sortKey === 'ecobeeHvacKwh' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'hvacSharePct'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('hvacSharePct')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>HVAC %</span>
										<span aria-hidden="true">
											{sortKey === 'hvacSharePct' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
								<th
									scope="col"
									class="text-right"
									aria-sort={
										sortKey === 'avgOutdoorTempF'
											? sortDir === 'asc'
												? 'ascending'
												: 'descending'
											: 'none'
									}
								>
									<button
										type="button"
										onclick={() => toggleSort('avgOutdoorTempF')}
										class="inline-flex min-h-8 items-center gap-1 hover:text-[var(--color-ink)]"
									>
										<span>Temp</span>
										<span aria-hidden="true">
											{sortKey === 'avgOutdoorTempF' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
										</span>
									</button>
								</th>
							</tr>
						</thead>
						<tbody>
							{#each sortedRows as row (row.date)}
								<tr>
									<th scope="row" class="gw-mono">{row.date}</th>
									<td
										data-label="Enphase"
										class="gw-mono text-right text-[var(--color-brand-enphase)]"
									>
										{row.hasEnphase ? row.enphaseSolarKwh : '—'}
									</td>
									<td
										data-label="Tesla Solar"
										class="gw-mono text-right text-[var(--color-brand-tesla)]"
									>
										{row.hasTesla ? row.teslaSolarKwh : '—'}
									</td>
									<td data-label="Solar Δ" class="gw-mono text-right">
										{#if row.solarDeltaKwh !== null}
											<span
												class={
													row.solarDeltaKwh >= 0
														? 'text-[var(--color-route-grid)]'
														: 'text-[var(--color-route-solar)]'
												}
											>
												{row.solarDeltaKwh > 0 ? '+' : ''}{row.solarDeltaKwh}
											</span>
										{:else}
											<span class="text-[var(--color-ink-faint)]">—</span>
										{/if}
									</td>
									<td
										data-label="Util Fwd"
										class="gw-mono text-right text-[var(--color-brand-utilityapi)]"
									>
										{row.hasUtilityApi ? row.utilityFwdKwh : '—'}
									</td>
									<td
										data-label="Tesla Imp"
										class="gw-mono text-right text-[var(--color-ink-muted)]"
									>
										{row.hasTesla ? row.teslaGridImportKwh : '—'}
									</td>
									<td data-label="Grid Δ" class="gw-mono text-right">
										{#if row.gridImportDeltaKwh !== null}
											<span
												class={
													Math.abs(row.gridImportDeltaKwh) <= 1
														? 'text-[var(--color-status-ok)]'
														: 'text-[var(--color-status-warn)]'
												}
											>
												{row.gridImportDeltaKwh > 0 ? '+' : ''}{row.gridImportDeltaKwh}
											</span>
										{:else}
											<span class="text-[var(--color-ink-faint)]">—</span>
										{/if}
									</td>
									<td data-label="Home Load" class="gw-mono text-right text-[var(--color-ink)]">
										{row.homeLoadSource !== 'none' ? row.homeLoadKwh : '—'}
									</td>
									<td
										data-label="HVAC kWh"
										class="gw-mono text-right text-[var(--color-brand-ecobee)]"
									>
										{row.hasEcobee ? row.ecobeeHvacKwh : '—'}
									</td>
									<td
										data-label="HVAC %"
										class="gw-mono text-right text-[var(--color-brand-ecobee)]"
									>
										{row.hvacSharePct !== null ? `${row.hvacSharePct}%` : '—'}
									</td>
									<td data-label="Temp" class="gw-mono text-right text-[var(--color-ink-muted)]">
										{row.avgOutdoorTempF !== null ? `${row.avgOutdoorTempF}°F` : '—'}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</section>
	{/if}
</div>
