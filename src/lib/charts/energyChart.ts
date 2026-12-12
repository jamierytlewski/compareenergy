import { barY } from '@tanstack/charts/bar';
import { dot } from '@tanstack/charts/dot';
import { group } from '@tanstack/charts/group';
import { lineY } from '@tanstack/charts/line';
import { decorative } from '@tanstack/charts/mark/decorative';
import { defineChart } from '@tanstack/charts/scene';
import { scaleBand } from '@tanstack/charts/scales/band';
import { scaleLinear } from '@tanstack/charts/scales/linear';
import { stack } from '@tanstack/charts/stack';
import { tooltip } from '@tanstack/charts/tooltip';
import type { ChartPoint, ChartTooltipContent } from '@tanstack/charts';

export interface EnergySeries<T> {
	id: string;
	label: string;
	color: string;
	rows: readonly T[];
	value: (row: T) => number | null;
	date: (row: T) => string;
	x: (row: T, index: number) => number;
	unit: string;
	formatValue?: (value: number) => string;
	stackGroup?: string;
	secondary?: boolean;
	line?: boolean;
}

export interface EnergyChartDatum<T> {
	row: T;
	key: string;
	x: number;
	value: number | null;
	date: string;
	series: string;
	label: string;
	color: string;
	unit: string;
	formatValue?: (value: number) => string;
}

export type EnergyChartMode = 'line' | 'grouped' | 'stacked' | 'grouped-stacks';

interface AxisOptions {
	xLabel?: string;
	formatY?: (y: number) => string;
}

export function isRecordedValue(value: number | null): value is number {
	return value !== null && Number.isFinite(value);
}

export function energyTooltip<T>(
	points: readonly ChartPoint<EnergyChartDatum<T>, number, number>[]
): ChartTooltipContent {
	return {
		title: points[0]?.datum.date,
		rows: points.map((point) => ({
			label: `${point.datum.label} · ${point.datum.date}`,
			value:
				point.datum.value === null
					? 'No data'
					: (point.datum.formatValue?.(point.datum.value) ??
						`${point.datum.value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${point.datum.unit}`),
			color: point.datum.color
		}))
	};
}

function groupedStackBars<T>(
	series: readonly { item: EnergySeries<T>; rows: EnergyChartDatum<T>[] }[]
) {
	const slots = [...new Set(series.map(({ item }) => item.stackGroup ?? item.id))];
	const totals = new Map<string, Map<number, { positive: number; negative: number }>>();

	return series.map(({ item, rows }) => {
		const slot = item.stackGroup ?? item.id;
		let byX = totals.get(slot);
		if (!byX) {
			byX = new Map();
			totals.set(slot, byX);
		}
		const endpoints = rows.map((row) => {
			if (row.value === null) return { ...row, base: 0, end: null };
			const sums = byX.get(row.x) ?? { positive: 0, negative: 0 };
			const side = row.value < 0 ? 'negative' : 'positive';
			const base = sums[side];
			sums[side] += row.value;
			byX.set(row.x, sums);
			return { ...row, base, end: sums[side] };
		});

		return barY(endpoints, {
			id: `stack-bar-${item.id}`,
			x: 'x',
			y: 'value',
			y1: 'base',
			y2: 'end',
			z: 'series',
			key: 'key',
			color: 'series',
			// Share a visual slot without merging distinct series in grouped focus.
			layout: group({
				scale: scaleBand<string | number>()
					.domain(slots.map((group, index) => (group === slot ? item.id : index)))
					.padding(0.1)
			}),
			inset: 1,
			maxThickness: 36
		});
	});
}

export function buildEnergyChart<T>(
	series: readonly EnergySeries<T>[],
	mode: EnergyChartMode,
	unit: string,
	formatX: (x: number) => string,
	{ xLabel = 'Calendar day', formatY }: AxisOptions = {}
) {
	const prepared = series.map((item) => ({
		item,
		rows: item.rows.map((row, index): EnergyChartDatum<T> => {
			const x = item.x(row, index);
			const value = item.value(row);
			return {
				row,
				key: `${item.id}:${x}`,
				x,
				value: isRecordedValue(value) ? value : null,
				date: item.date(row),
				series: item.id,
				label: item.label,
				color: item.color,
				unit: item.unit,
				formatValue: item.formatValue
			};
		})
	}));
	const primary = prepared.filter(({ item }) => !item.secondary);
	const secondary = prepared.filter(({ item }) => item.secondary);
	const bars = primary.filter(({ item }) => !item.line);
	const positions = [...new Set(prepared.flatMap(({ rows }) => rows.map((row) => row.x)))].sort(
		(a, b) => a - b
	);
	const step = Math.max(1, Math.ceil(positions.length / 8));
	const ticks = positions.filter(
		(_position, index) => index % step === 0 || index === positions.length - 1
	);
	const lines = (rows: EnergyChartDatum<T>[], id: string, secondaryAxis: boolean) => [
		decorative(
			lineY(rows, {
				id: `${id}-lines`,
				x: 'x',
				y: 'value',
				z: 'series',
				key: 'key',
				color: 'series',
				strokeWidth: 2,
				yScale: secondaryAxis ? 'weather' : 'y'
			})
		),
		dot(
			rows.filter((datum) => datum.value !== null),
			{
				id: `${id}-points`,
				x: 'x',
				y: 'value',
				z: 'series',
				key: 'key',
				color: 'series',
				r: 3,
				yScale: secondaryAxis ? 'weather' : 'y'
			}
		)
	];
	return defineChart({
		marks: [
			...(mode === 'line'
				? lines(
						primary.flatMap(({ rows }) => rows),
						'energy',
						false
					)
				: [
						...(mode === 'grouped-stacks'
							? groupedStackBars(bars)
							: [
									barY(
										bars.flatMap(({ rows }) => rows),
										{
											id: 'energy-bars',
											x: 'x',
											y: 'value',
											z: 'series',
											key: 'key',
											color: 'series',
											layout: mode === 'grouped' ? group({ padding: 0.1 }) : stack(),
											inset: 1,
											radius: 2
										}
									)
								]),
						...lines(
							primary.filter(({ item }) => item.line).flatMap(({ rows }) => rows),
							'home',
							false
						)
					]),
			...lines(
				secondary.flatMap(({ rows }) => rows),
				'weather',
				true
			)
		],
		scales: {
			x: {
				scale: mode === 'line' ? scaleLinear : () => scaleBand<number>().padding(0.2),
				axis: { label: xLabel, ticks: { format: formatX, values: ticks } }
			},
			y: {
				scale: scaleLinear,
				nice: true,
				grid: true,
				axis: { label: unit, ...(formatY && { ticks: { format: formatY } }) }
			},
			weather: {
				channel: 'y',
				side: 'right',
				scale: scaleLinear,
				nice: true,
				axis: secondary.length ? { label: 'Outdoor temperature (°F)' } : false
			}
		},
		color: { domain: series.map((item) => item.id), range: series.map((item) => item.color) },
		focus: 'group-x',
		keyboard: true,
		tooltip: { use: tooltip, content: energyTooltip<T> }
	});
}
