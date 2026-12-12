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
}

export type EnergyChartMode = 'line' | 'grouped' | 'stacked';

export function energyTooltip<T>(
	points: readonly ChartPoint<EnergyChartDatum<T>, number, number>[]
): ChartTooltipContent {
	return {
		title: points[0]?.datum.date,
		rows: points.map((point) => ({
			label: `${point.datum.label} · ${point.datum.date}`,
			value: `${point.datum.value?.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${point.datum.unit}`,
			color: point.datum.color
		}))
	};
}

export function buildEnergyChart<T>(
	series: readonly EnergySeries<T>[],
	mode: EnergyChartMode,
	unit: string,
	formatX: (x: number) => string
) {
	const materialize = (item: EnergySeries<T>): EnergyChartDatum<T>[] =>
		item.rows.map((row, index) => ({
			row,
			key: `${item.id}:${item.x(row, index)}`,
			x: item.x(row, index),
			value: item.value(row),
			date: item.date(row),
			series: item.id,
			label: item.label,
			color: item.color,
			unit: item.unit
		}));
	const primary = series.filter((item) => !item.secondary);
	const secondary = series.filter((item) => item.secondary);
	const primaryRows = primary.flatMap(materialize);
	const barRows = primary.filter((item) => !item.line).flatMap(materialize);
	const lineRows = primary.filter((item) => item.line).flatMap(materialize);
	const secondaryRows = secondary.flatMap(materialize);
	const days = [...new Set([...primaryRows, ...secondaryRows].map((row) => row.x))].sort(
		(a, b) => a - b
	);
	const step = Math.max(1, Math.ceil(days.length / 8));
	const ticks = days.filter((_day, index) => index % step === 0 || index === days.length - 1);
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
				? lines(primaryRows, 'energy', false)
				: [
						barY(barRows, {
							id: 'energy-bars',
							x: 'x',
							y: 'value',
							z: 'series',
							key: 'key',
							color: 'series',
							layout: mode === 'grouped' ? group({ padding: 0.1 }) : stack(),
							inset: 1,
							radius: 2
						}),
						...lines(lineRows, 'home', false)
					]),
			...lines(secondaryRows, 'weather', true)
		],
		scales: {
			x: {
				scale: mode === 'line' ? scaleLinear : () => scaleBand<number>().padding(0.2),
				axis: { label: 'Calendar day', ticks: { format: formatX, values: ticks } }
			},
			y: { scale: scaleLinear, nice: true, grid: true, axis: { label: unit } },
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
