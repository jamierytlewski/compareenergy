<script lang="ts">
	import type { PageProps } from './$types';
	import { goto } from '$app/navigation';
	import { buildSolarChart } from '#lib/solarChart.ts';

	let { data }: PageProps = $props();
	let chart = $derived(buildSolarChart(data.hourly));
	let hourLabels = $derived(
		data.hourly.filter((_, index) => index % 6 === 0 || index === data.hourly.length - 1)
	);

	function setRange(newRange: string) {
		const params = new URLSearchParams({ range: newRange });
		if (data.intervalDate) params.set('date', data.intervalDate);
		if (data.profileMonth) params.set('month', data.profileMonth);
		params.set('profile', data.profile);
		goto(`/enphase/compare?${params}`);
	}

	function intervalTime(start: string): string {
		if (data.profile === 'month') return hourLabel(start);
		return new Intl.DateTimeFormat('en-US', {
			timeZone: data.timezone,
			hour: 'numeric',
			minute: '2-digit',
			timeZoneName: 'shortOffset'
		}).format(new Date(start));
	}

	function hourLabel(start: string): string {
		return new Intl.DateTimeFormat('en-US', {
			timeZone: data.profile === 'month' ? 'UTC' : data.timezone,
			hour: 'numeric'
		}).format(new Date(start));
	}
</script>

<svelte:head>
	<title>Solar Production Audit — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Solar Production Audit</h1>
			<p class="gw-subtitle">
				Side-by-side daily variance between Enphase microinverters (roof AC) and Tesla Powerwall CT
				clamps (main panel).
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/enphase" class="gw-btn gw-btn-secondary">Enphase Settings</a>
			<a href="/tesla/energy" class="gw-btn gw-btn-secondary">Tesla Sync</a>
			<a href="/compare" class="gw-btn gw-btn-primary">4-Way Compare</a>
		</div>
	</header>

	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="gw-segmented max-w-full overflow-x-auto" role="group" aria-label="Date window">
			{#each [{ id: '7d', label: '7 Days' }, { id: '30d', label: '30 Days' }, { id: '90d', label: '90 Days' }, { id: 'year', label: 'Year to Date' }, { id: 'all', label: 'All History' }] as opt (opt.id)}
				<button
					type="button"
					aria-pressed={data.range === opt.id}
					onclick={() => setRange(opt.id)}
					class="gw-segmented-item"
				>
					{opt.label}
				</button>
			{/each}
		</div>

		<div class="text-xs text-[var(--color-ink-muted)]">
			Comparing <strong class="text-[var(--color-ink)]">{data.enphaseSystemName}</strong> vs.
			<strong class="text-[var(--color-ink)]">{data.teslaSiteName}</strong>
		</div>
	</div>

	{#if data.summary}
		<section class="gw-kpi-strip">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Enphase Production</span>
					<span class="gw-route-dot bg-[var(--color-route-solar)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value text-[var(--color-route-solar)]">
					{data.summary.totalEnphaseKwh} <span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">Reported at roof microinverters</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Tesla CT Production</span>
					<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value text-[var(--color-route-battery)]">
					{data.summary.totalTeslaKwh} <span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">Reported via Powerwall Gateway CTs</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Net Difference</span>
					<span class="gw-route-dot bg-[var(--color-route-grid)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">
					{data.summary.sharedNetDiffKwh > 0 ? '+' : ''}{data.summary.sharedNetDiffKwh}
					<span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">Across {data.summary.sharedDaysCount} shared days</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Average Variance</span>
					<span
						class="gw-route-dot {Math.abs(data.summary.sharedAveragePctDiff) <= 4
							? 'bg-[var(--color-status-ok)]'
							: 'bg-[var(--color-status-warn)]'}"
						aria-hidden="true"
					></span>
				</div>
				<div
					class="gw-kpi-value {Math.abs(data.summary.sharedAveragePctDiff) <= 4
						? 'text-[var(--color-status-ok)]'
						: 'text-[var(--color-status-warn)]'}"
				>
					{data.summary.sharedAveragePctDiff > 0 ? '+' : ''}{data.summary.sharedAveragePctDiff}%
				</div>
				<p class="gw-kpi-meta">
					{data.summary.enphaseHigher ? 'Enphase reads higher' : 'Tesla reads higher'}
				</p>
			</div>
		</section>
	{/if}

	<div class="gw-alert gw-alert-info text-xs">
		<div class="space-y-1">
			<div class="font-semibold">Why roof Enphase and panel Tesla CTs differ by 1–4%</div>
			<p class="text-[var(--color-ink-muted)]">
				Enphase measures AC energy at each rooftop microinverter before conduit wire loss; Tesla
				measures total solar downstream at CT coils in your main panel or Backup Gateway with ±1–2%
				clamp tolerance.
			</p>
		</div>
	</div>

	<section class="gw-panel">
		<div class="gw-panel-header flex flex-wrap items-center justify-between gap-3">
			<div>
				<h2 id="solar-interval-title" class="gw-h2">Solar Production by Time of Day</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Enphase production meter and Tesla solar, in {data.timezone}. Times mark the start of each
					interval.
				</p>
			</div>
			<div class="flex flex-wrap items-center gap-3">
				<form method="GET" class="gw-segmented" role="group" aria-label="Production profile">
					<input type="hidden" name="range" value={data.range} />
					<input type="hidden" name="date" value={data.intervalDate ?? ''} />
					<input type="hidden" name="month" value={data.profileMonth ?? ''} />
					<button
						type="submit"
						name="profile"
						value="day"
						aria-pressed={data.profile === 'day'}
						class="gw-segmented-item">Day</button
					>
					<button
						type="submit"
						name="profile"
						value="month"
						aria-pressed={data.profile === 'month'}
						class="gw-segmented-item">Month</button
					>
				</form>
				<form method="GET" class="flex flex-wrap items-center gap-2">
					<input type="hidden" name="range" value={data.range} />
					<input type="hidden" name="profile" value={data.profile} />
					{#if data.profile === 'month'}
						<input type="hidden" name="date" value={data.intervalDate ?? ''} />
						<label for="interval-month" class="text-xs font-semibold">Month</label>
						<input
							id="interval-month"
							class="gw-input gw-input-sm"
							type="month"
							name="month"
							value={data.profileMonth ?? ''}
							required
						/>
					{:else}
						<label for="interval-date" class="text-xs font-semibold">Date</label>
						<input
							id="interval-date"
							class="gw-input gw-input-sm"
							type="date"
							name="date"
							value={data.intervalDate ?? ''}
							required
						/>
					{/if}
					<button type="submit" class="gw-btn gw-btn-secondary gw-btn-sm">Show</button>
				</form>
			</div>
		</div>
		<div class="gw-panel-body space-y-4">
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h3 id="hourly-solar-title" class="gw-h3">
						{data.profile === 'month' ? 'Average hourly production' : 'Hourly production'}
					</h3>
					<p class="text-xs text-[var(--color-ink-muted)]">
						{data.profile === 'month'
							? 'Average energy per observed hour (kWh)'
							: 'Energy produced each hour (kWh)'}
						&middot; {data.profile === 'month' ? data.profileMonth : data.intervalDate}
					</p>
					{#if data.profile === 'month'}
						<p class="mt-1 text-xs text-[var(--color-ink-muted)]">
							Each source averages its complete hours independently; missing hours are excluded.
							Repeated daylight-saving hours count as separate observations.
						</p>
					{/if}
				</div>
				<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold">
					<span class="flex items-center gap-2">
						<span class="h-0.5 w-5 bg-[var(--color-route-solar)]" aria-hidden="true"></span>
						Enphase meter
					</span>
					<span class="flex items-center gap-2">
						<span
							class="w-5 border-t-2 border-dashed border-[var(--color-route-battery)]"
							aria-hidden="true"
						></span>
						Tesla
					</span>
				</div>
			</div>

			{#if chart}
				<div
					role="img"
					aria-labelledby="hourly-solar-title"
					aria-describedby="hourly-solar-description"
				>
					<p id="hourly-solar-description" class="sr-only">
						Line chart of Enphase and Tesla {data.profile === 'month'
							? 'average energy per local clock hour'
							: 'energy produced in each complete hour'}. Missing readings create gaps. The hourly
						values are listed in the table below.
					</p>
					<div class="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2">
						<div
							class="flex h-[200px] flex-col justify-between text-right text-xs text-[var(--color-ink-muted)]"
						>
							{#each chart.ticks as tick (tick.value)}
								<span class="gw-mono leading-none">{Number(tick.value.toPrecision(3))}</span>
							{/each}
						</div>
						<svg
							viewBox="0 0 1000 200"
							preserveAspectRatio="none"
							class="h-[200px] w-full overflow-visible"
							aria-hidden="true"
						>
							{#each chart.ticks as tick (tick.value)}
								<line
									x1="0"
									x2="1000"
									y1={tick.y}
									y2={tick.y}
									stroke="var(--color-border)"
									stroke-width="1"
									vector-effect="non-scaling-stroke"
								/>
							{/each}
							<path
								d={chart.enphase.path}
								fill="none"
								stroke="var(--color-route-solar)"
								stroke-width="2.5"
								stroke-linejoin="round"
								vector-effect="non-scaling-stroke"
							/>
							<path
								d={chart.tesla.path}
								fill="none"
								stroke="var(--color-route-battery)"
								stroke-width="2.5"
								stroke-dasharray="6 4"
								stroke-linejoin="round"
								vector-effect="non-scaling-stroke"
							/>
							{#each chart.enphase.points as point (point.start)}
								<circle cx={point.x} cy={point.y} r="3" fill="var(--color-route-solar)">
									<title>Enphase, {intervalTime(point.start)}: {point.value.toFixed(3)} kWh</title>
								</circle>
							{/each}
							{#each chart.tesla.points as point (point.start)}
								<circle cx={point.x} cy={point.y} r="3" fill="var(--color-route-battery)">
									<title>Tesla, {intervalTime(point.start)}: {point.value.toFixed(3)} kWh</title>
								</circle>
							{/each}
						</svg>
						<div></div>
						<div class="mt-2 flex justify-between gap-1 text-xs text-[var(--color-ink-muted)]">
							{#each hourLabels as hour (hour.start)}
								<span class="gw-mono">{hourLabel(hour.start)}</span>
							{/each}
						</div>
					</div>
				</div>
				<details class="text-sm">
					<summary class="cursor-pointer font-semibold text-[var(--color-accent-text)]">
						View hourly values
					</summary>
					<div class="gw-table-wrap mt-3 rounded-none border-0">
						<table class="gw-table gw-table-stack">
							<thead>
								<tr>
									<th scope="col">Hour starting</th>
									<th scope="col" class="text-right">Enphase meter (kWh)</th>
									{#if data.profile === 'month'}<th scope="col" class="text-right">Enphase hours</th
										>{/if}
									<th scope="col" class="text-right">Tesla (kWh)</th>
									{#if data.profile === 'month'}<th scope="col" class="text-right">Tesla hours</th
										>{/if}
								</tr>
							</thead>
							<tbody>
								{#each data.hourly as hour (hour.start)}
									<tr>
										<th scope="row" class="gw-mono">{intervalTime(hour.start)}</th>
										<td data-label="Enphase meter (kWh)" class="gw-mono text-right">
											{hour.enphaseKwh === null ? '—' : hour.enphaseKwh.toFixed(3)}
										</td>
										{#if data.profile === 'month'}<td
												data-label="Enphase hours"
												class="gw-mono text-right">{hour.enphaseSamples}</td
											>{/if}
										<td data-label="Tesla (kWh)" class="gw-mono text-right">
											{hour.teslaKwh === null ? '—' : hour.teslaKwh.toFixed(3)}
										</td>
										{#if data.profile === 'month'}<td
												data-label="Tesla hours"
												class="gw-mono text-right">{hour.teslaSamples}</td
											>{/if}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</details>
			{:else}
				<p class="text-sm text-[var(--color-ink-muted)]">
					No complete hourly production readings are available for this {data.profile === 'month'
						? 'month'
						: 'date'}.
				</p>
			{/if}
		</div>
		{#if data.profile === 'day'}
			<div class="border-t border-[var(--color-border)] px-4 pt-4">
				<h3 class="gw-h3">30-minute readings</h3>
			</div>
			<p class="px-4 pt-3 text-xs text-[var(--color-ink-muted)]">
				Each Enphase value combines two 15-minute readings. Tesla uses six 5-minute readings or one
				historical 30-minute reading when the day&rsquo;s cadence supports it. Incomplete periods
				are shown as missing, not zero.
			</p>
			{#if data.intervals.length === 0}
				<p class="gw-panel-body text-sm text-[var(--color-ink-muted)]">
					No interval readings found for this date. Daily history may still be available below.
				</p>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap rounded-none border-0"
					tabindex="0"
					role="region"
					aria-labelledby="solar-interval-title"
				>
					<table class="gw-table gw-table-stack">
						<thead>
							<tr>
								<th scope="col">Start time</th>
								<th scope="col" class="text-right">Enphase meter (kWh)</th>
								<th scope="col" class="text-right">Tesla (kWh)</th>
								<th scope="col" class="text-right">Difference (kWh)</th>
							</tr>
						</thead>
						<tbody>
							{#each data.intervals as row (row.start)}
								<tr>
									<th scope="row" class="gw-mono">{intervalTime(row.start)}</th>
									<td data-label="Enphase meter (kWh)" class="gw-mono text-right">
										{row.enphaseKwh === null ? '—' : row.enphaseKwh.toFixed(3)}
									</td>
									<td data-label="Tesla (kWh)" class="gw-mono text-right">
										{row.teslaKwh === null ? '—' : row.teslaKwh.toFixed(3)}
									</td>
									<td data-label="Difference (kWh)" class="gw-mono text-right">
										{row.enphaseKwh === null || row.teslaKwh === null
											? '—'
											: (row.enphaseKwh - row.teslaKwh).toFixed(3)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		{/if}
	</section>

	<section class="gw-panel">
		<div class="gw-panel-header">
			<h2 id="enphase-log-title" class="gw-h2">Daily Production Log</h2>
			<span class="gw-mono text-xs text-[var(--color-ink-faint)]">
				{data.comparisons.length} days listed
			</span>
		</div>

		{#if data.comparisons.length === 0}
			<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
				No solar production data found for this window.
				<a
					href="/enphase"
					class="ml-1 font-semibold text-[var(--color-accent-text)] hover:underline"
				>
					Open Enphase Settings to backfill &rarr;
				</a>
			</div>
		{:else}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="gw-table-wrap rounded-none border-0"
				tabindex="0"
				role="region"
				aria-labelledby="enphase-log-title"
			>
				<table class="gw-table gw-table-stack">
					<thead>
						<tr>
							<th scope="col">Date</th>
							<th scope="col" class="text-right">Enphase (kWh)</th>
							<th scope="col" class="text-right">Tesla (kWh)</th>
							<th scope="col" class="text-right">Diff (kWh)</th>
							<th scope="col" class="text-right">Variance (%)</th>
							<th scope="col" class="text-right">Status</th>
						</tr>
					</thead>
					<tbody>
						{#each data.comparisons as row (row.date)}
							<tr>
								<th scope="row" class="gw-mono">{row.date}</th>
								<td data-label="Enphase (kWh)" class="gw-mono text-right">
									{#if row.hasEnphase}
										<span class="font-semibold text-[var(--color-route-solar)]">
											{row.enphaseKwh}
										</span>
									{:else}
										<span class="text-xs text-[var(--color-ink-faint)]">—</span>
									{/if}
								</td>
								<td data-label="Tesla (kWh)" class="gw-mono text-right">
									{#if row.hasTesla}
										<span class="font-semibold text-[var(--color-route-battery)]">
											{row.teslaKwh}
										</span>
									{:else}
										<span class="text-xs text-[var(--color-ink-faint)]">—</span>
									{/if}
								</td>
								<td data-label="Diff (kWh)" class="gw-mono text-right">
									{#if row.hasEnphase && row.hasTesla}
										<span class="font-semibold text-[var(--color-route-grid)]">
											{row.diffKwh > 0 ? '+' : ''}{row.diffKwh}
										</span>
									{:else}
										<span class="text-[var(--color-ink-faint)]">—</span>
									{/if}
								</td>
								<td data-label="Variance (%)" class="gw-mono text-right">
									{#if row.hasEnphase && row.hasTesla && row.teslaKwh > 0}
										<span
											class="gw-badge {Math.abs(row.pctDiff) <= 3
												? 'gw-badge-ok'
												: Math.abs(row.pctDiff) <= 6
													? 'gw-badge-grid'
													: 'gw-badge-warn'}"
										>
											{row.pctDiff > 0 ? '+' : ''}{row.pctDiff}%
										</span>
									{:else}
										<span class="text-[var(--color-ink-faint)]">—</span>
									{/if}
								</td>
								<td data-label="Status" class="text-right">
									{#if row.hasEnphase && row.hasTesla}
										<span class="gw-badge gw-badge-ok">Matched</span>
									{:else if row.hasEnphase}
										<span class="gw-badge gw-badge-solar">Enphase only</span>
									{:else}
										<span class="gw-badge gw-badge-battery">Tesla only</span>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</div>
