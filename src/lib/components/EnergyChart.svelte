<script lang="ts" generics="T">
	import { Chart } from '@tanstack/charts/svelte';
	import {
		buildEnergyChart,
		isRecordedValue,
		type EnergyChartMode,
		type EnergySeries
	} from '#lib/charts/energyChart.ts';

	let {
		series,
		mode = 'line',
		unit,
		xLabel,
		countLabel = 'days',
		formatX,
		formatY,
		ariaLabel,
		onfocus
	}: {
		series: EnergySeries<T>[];
		mode?: EnergyChartMode;
		unit: string;
		xLabel?: string;
		countLabel?: string;
		formatX: (x: number) => string;
		formatY?: (y: number) => string;
		ariaLabel: string;
		onfocus?: (row: T | null) => void;
	} = $props();

	let hidden = $state<string[]>([]);
	let visible = $derived(series.filter((item) => !hidden.includes(item.id)));
	let hasData = $derived(
		visible.some((item) => item.rows.some((row) => isRecordedValue(item.value(row))))
	);
	let definition = $derived(buildEnergyChart(visible, mode, unit, formatX, { xLabel, formatY }));

	function toggle(id: string) {
		hidden = hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id];
		onfocus?.(null);
	}
</script>

<div class="energy-chart space-y-3">
	<div class="flex flex-wrap gap-2" role="group" aria-label="Visible chart series">
		{#each series as item (item.id)}
			<button
				type="button"
				class="gw-btn gw-btn-secondary gw-btn-sm"
				aria-pressed={!hidden.includes(item.id)}
				onclick={() => toggle(item.id)}
			>
				<span class="inline-block h-2.5 w-2.5 rounded-full" style:background={item.color}></span>
				{item.label}
				<span class="text-[var(--color-ink-muted)]">
					({item.rows.filter((row) => isRecordedValue(item.value(row))).length}
					{countLabel})
				</span>
			</button>
		{/each}
	</div>
	{#if hasData}
		<Chart
			{definition}
			{ariaLabel}
			height={320}
			onFocusChange={(point) => onfocus?.(point?.datum.row ?? null)}
		/>
	{:else}
		<p class="py-12 text-center text-sm text-[var(--color-ink-muted)]">
			{visible.length
				? 'No recorded data for the visible series.'
				: 'Select a series above to show its data.'}
		</p>
	{/if}
	<p class="text-xs text-[var(--color-ink-muted)]">
		Hover or tap for values. Tab into the chart and use the arrow keys to explore. Click a legend
		button to hide or show a series. Missing readings are not zeros.
	</p>
</div>

<style>
	.energy-chart {
		--ts-chart-tooltip-background: var(--color-surface);
		--ts-chart-tooltip-color: var(--color-ink);
		--ts-chart-tooltip-border: 1px solid var(--color-border);
		color: var(--color-ink);
	}
</style>
