<script lang="ts">
	import EnergyChart from '#lib/components/EnergyChart.svelte';
	import type { EnergySeries } from '#lib/charts/energyChart.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let monthOverride = $state<string | null>(null);
	let metricKey = $state('enphase');
	let selectedMonth = $derived(monthOverride ?? data.comparison?.end.slice(0, 7) ?? '');
	const colors = [
		'#2563eb',
		'#dc2626',
		'#16a34a',
		'#9333ea',
		'#d97706',
		'#0891b2',
		'#db2777',
		'#4f46e5',
		'#4d7c0f',
		'#475569'
	];
	let metrics = $derived(data.comparison?.windows[0].metrics ?? []);
	let metricIndex = $derived(
		Math.max(
			0,
			metrics.findIndex((metric) => metric.key === metricKey)
		)
	);
	let activeMetric = $derived(metrics[metricIndex]);
	let chartSeries = $derived.by(() => {
		const windows = data.comparison?.windows ?? [];
		return windows.map((window, index): EnergySeries<(typeof window.daily)[number]> => ({
			id: String(window.year),
			label: String(window.year),
			color: colors[index],
			rows: window.daily,
			x: (_day, dayIndex) => dayIndex,
			value: (day) => day.values[metricIndex],
			date: (day) => day.actualDate ?? day.date,
			unit: activeMetric?.unit ?? ''
		}));
	});

	function formatChartDate(index: number) {
		return data.comparison?.windows[0].daily[Math.round(index)]?.date.slice(5) ?? '';
	}
	function monthWindow() {
		if (!/^\d{4}-\d{2}$/.test(selectedMonth) || !data.comparison) return null;
		const [year, month] = selectedMonth.split('-').map(Number);
		const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
		const start = `${selectedMonth}-01`;
		const end =
			lastDay < data.comparison.latestCompletedDate ? lastDay : data.comparison.latestCompletedDate;
		return start <= end ? { start, end } : null;
	}

	let selectedWindow = $derived.by(monthWindow);

	function format(value: number | null) {
		return value === null ? 'No data' : value.toLocaleString('en-US', { maximumFractionDigits: 1 });
	}
</script>

<svelte:head>
	<title>Year-over-year — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Year-over-year</h1>
			<p class="gw-subtitle">
				Compare the same calendar dates across years, including energy, HVAC and outdoor weather.
			</p>
		</div>
		<a href="/compare" class="gw-btn gw-btn-secondary">4-Way Compare</a>
	</header>

	{#if !data.authenticated}
		<section class="gw-panel">
			<div class="gw-panel-body">
				<a href="/login?redirect=/compare/year-over-year" class="gw-btn gw-btn-primary">
					Sign in to compare years
				</a>
			</div>
		</section>
	{:else if data.comparison}
		{const comp = $derived(data.comparison)}
		<section class="gw-panel">
			<div class="gw-panel-header"><h2 class="gw-h2">Comparison window</h2></div>
			<div class="gw-panel-body space-y-4">
				<a href="/compare/year-over-year" class="gw-btn gw-btn-secondary">Month to date</a>
				<form method="GET" class="flex flex-wrap items-end gap-3">
					<label class="text-sm">
						Month
						<input
							type="month"
							value={selectedMonth}
							oninput={(event) => (monthOverride = event.currentTarget.value)}
							max={comp.latestCompletedDate.slice(0, 7)}
							required
							class="gw-input"
						/>
					</label>
					<input type="hidden" name="start" value={selectedWindow?.start ?? ''} />
					<input type="hidden" name="end" value={selectedWindow?.end ?? ''} />
					<input type="hidden" name="years" value={comp.years} />
					<button class="gw-btn gw-btn-primary" disabled={!selectedWindow}>Compare month</button>
				</form>
				<form method="GET" class="flex flex-wrap items-end gap-3">
					<label class="text-sm">
						From
						<input
							type="date"
							name="start"
							value={comp.start}
							max={comp.latestCompletedDate}
							required
							class="gw-input"
						/>
					</label>
					<label class="text-sm">
						Through (inclusive)
						<input
							type="date"
							name="end"
							value={comp.end}
							max={comp.latestCompletedDate}
							required
							class="gw-input"
						/>
					</label>
					<label class="text-sm">
						Years
						<select name="years" value={comp.years} class="gw-input">
							{#each [2, 3, 4, 5, 6, 7, 8, 9, 10] as years (years)}
								<option value={years}>{years}</option>
							{/each}
						</select>
					</label>
					<button class="gw-btn gw-btn-secondary">Compare dates</button>
				</form>
				<p class="text-sm text-[var(--color-ink-muted)]">
					{comp.start} through {comp.end} · {comp.timezone}. The current month ends yesterday; past
					months use the full month. Custom dates can span up to 366 days.
				</p>
			</div>
		</section>

		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Daily year-over-year comparison</h2>
				<label class="text-sm">
					Metric
					<select bind:value={metricKey} class="gw-input">
						{#each metrics as metric (metric.key)}
							<option value={metric.key}>{metric.label}</option>
						{/each}
					</select>
				</label>
			</div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Each line is one year. Dates align by month and day, not weekday: December 1 compares with
					December 1 in every year. Values are daily, not cumulative. Missing readings leave gaps.
					Explore the chart for its dates and values; exact values are below.
				</p>
				<EnergyChart
					series={chartSeries}
					unit={activeMetric?.unit ?? ''}
					formatX={formatChartDate}
					ariaLabel={`Daily ${activeMetric?.label} by calendar date across years, in ${activeMetric?.unit}`}
				/>
				<details>
					<summary class="cursor-pointer text-sm font-medium">
						Daily values — {activeMetric?.label} ({activeMetric?.unit})
					</summary>
					<div class="mt-3 overflow-x-auto">
						<table class="w-full text-sm">
							<thead>
								<tr>
									<th scope="col" class="p-2 text-left">Month / day</th>
									{#each comp.windows as window (window.year)}
										<th scope="col" class="p-2 text-right">{window.year}</th>
									{/each}
								</tr>
							</thead>
							<tbody>
								{#each comp.windows[0].daily as day, index (day.date)}
									<tr class="border-t border-[var(--color-border)]">
										<th scope="row" class="p-2 text-left">{day.date.slice(5)}</th>
										{#each comp.windows as window (window.year)}
											<td class="p-2 text-right">
												{format(window.daily[index].values[metricIndex])}
											</td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</details>
			</div>
		</section>

		<section class="gw-panel">
			<div class="gw-panel-header"><h2 class="gw-h2">Energy and weather by year</h2></div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Totals show recorded days only; outdoor temperature is the mean of daily averages. Each
					cell shows days with data / days in the window, not interval completeness. Changes show
					{comp.windows[0].year} minus the historical year using only matching calendar days with
					data in both years. February 29 is excluded from changes when the other year has no leap
					day.
				</p>
				<div class="overflow-x-auto">
					<table class="w-full text-sm">
						<thead>
							<tr class="border-b border-[var(--color-border)]">
								<th scope="col" class="p-3 text-left">Metric</th>
								{#each comp.windows as window (window.year)}
									<th scope="col" class="min-w-44 p-3 text-right">
										{window.year}
										<span class="block text-xs font-normal text-[var(--color-ink-muted)]">
											{window.startDate} – {window.endDate}
										</span>
									</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each comp.windows[0].metrics as metric, index (metric.key)}
								<tr class="border-b border-[var(--color-border)]">
									<th scope="row" class="p-3 text-left font-medium">
										{metric.label}<span class="block text-xs text-[var(--color-ink-muted)]">
											{metric.unit}
										</span>
									</th>
									{#each comp.windows as window (window.year)}
										{const result = $derived(window.metrics[index])}
										<td class="p-3 text-right align-top">
											<strong>{format(result.value)}</strong>
											<span class="block text-xs text-[var(--color-ink-muted)]">
												{result.days}/{window.expectedDays} days
											</span>
											{#if window.year !== comp.windows[0].year}
												{#if result.delta !== null}
													<span class="mt-1 block text-xs">
														Current change: {result.delta > 0 ? '+' : ''}{format(result.delta)}
														{metric.unit}
														{#if result.changePct !== null}
															({result.changePct > 0 ? '+' : ''}{format(result.changePct)}%)
														{/if}
													</span>
													<span class="block text-xs text-[var(--color-ink-muted)]">
														{result.sharedDays} matched days
													</span>
												{:else}
													<span class="block text-xs text-[var(--color-ink-muted)]">
														No matching data
													</span>
												{/if}
											{/if}
										</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="text-sm text-[var(--color-ink-muted)]">
					Heating/cooling degree days are estimated from Ecobee daily mean outdoor temperatures at a
					65°F base, not weather-station observations. More heating degree days indicate colder
					weather; more cooling degree days indicate hotter weather. HVAC kWh are estimates, not
					metered energy. Home usage uses Tesla when available, otherwise a solar + net grid
					estimate that does not account for battery storage. Home usage changes only match days
					using the same source.
				</p>
			</div>
		</section>
	{/if}
</div>
