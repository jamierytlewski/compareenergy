import { createChartScene } from '@tanstack/charts/scene';
import { focusGroupX } from '@tanstack/charts/focus';
import type { SceneNode } from '@tanstack/charts';
import { describe, expect, it } from 'vite-plus/test';
import { buildEnergyChart, energyTooltip, type EnergySeries } from './energyChart';

interface Reading {
	date: string;
	value: number | null;
	weather: number | null;
}

const readings: Reading[] = [
	{ date: '2026-12-01', value: 0, weather: 35 },
	{ date: '2026-12-02', value: null, weather: null },
	{ date: '2026-12-03', value: 10, weather: 40 }
];

function series(id = 'solar', rows = readings): EnergySeries<Reading> {
	return {
		id,
		label: id,
		color: '#0f766e',
		rows,
		value: (row) => row.value,
		date: (row) => row.date,
		x: (_row, index) => index,
		unit: 'kWh'
	};
}

function lineSegmentCount(nodes: readonly SceneNode[]): number {
	return nodes.reduce(
		(count, node) =>
			count +
			(node.kind === 'group' ? lineSegmentCount(node.children) : Number(node.kind === 'polyline')),
		0
	);
}

describe('Interactive energy charts', () => {
	it('preserves original typed rows, measured zeros and missing-data gaps without duplicate focus points', () => {
		const definition = buildEnergyChart([series()], 'line', 'kWh', String);
		const scene = createChartScene(definition, { width: 800, height: 320 });
		expect(scene.points).toHaveLength(2);
		expect(scene.points[0].datum.row).toBe(readings[0]);
		expect(scene.points[0].yValue).toBe(0);
		expect(scene.points[1].datum.row).toBe(readings[2]);
		expect(lineSegmentCount(scene.nodes)).toBe(2);
		expect(energyTooltip(scene.points)).toEqual({
			title: '2026-12-01',
			rows: [
				{ label: 'solar · 2026-12-01', value: '0 kWh', color: '#0f766e' },
				{ label: 'solar · 2026-12-03', value: '10 kWh', color: '#0f766e' }
			]
		});
	});

	it('groups year-over-year focus by aligned calendar day, keeping actual dates in tooltips', () => {
		const historical = readings.map((row) => ({ ...row, date: row.date.replace('2026', '2025') }));
		const definition = buildEnergyChart(
			[series('2026'), series('2025', historical)],
			'line',
			'kWh',
			String
		);
		const scene = createChartScene(definition, { width: 800, height: 320 });
		const matching = scene.points.filter((point) => point.xValue === 0);
		expect(matching).toHaveLength(2);
		expect(focusGroupX.group(scene.points, { point: matching[0] })).toHaveLength(2);
		expect(energyTooltip(matching).rows.map((row) => row.label)).toEqual([
			'2026 · 2026-12-01',
			'2025 · 2025-12-01'
		]);
		expect(matching[1].datum.row).toBe(historical[0]);
	});

	it('keeps weather on an independent right axis and bars in kWh', () => {
		const weather = {
			...series('weather'),
			secondary: true,
			unit: '°F',
			value: (row: Reading) => row.weather
		};
		const definition = buildEnergyChart([series(), weather], 'stacked', 'kWh', String);
		const scene = createChartScene(definition, { width: 800, height: 320 });
		expect(scene.points).toHaveLength(4);
		expect(
			scene.points.filter((point) => point.datum.series === 'weather').map((point) => point.yValue)
		).toEqual([35, 40]);
		expect(scene.scales.y.domain).not.toEqual(scene.scales.weather.domain);
		const tooltip = energyTooltip(scene.points.filter((point) => point.xValue === 0));
		expect(tooltip.rows.map((row) => row.value)).toEqual(['0 kWh', '35 °F']);
	});

	it('reinfers the domain from only visible series and skips missing grouped bars', () => {
		const high = readings.map((row) => ({ ...row, value: 1000 }));
		const both = createChartScene(
			buildEnergyChart([series(), series('high', high)], 'grouped', 'kWh', String),
			{ width: 800, height: 320 }
		);
		const visible = createChartScene(buildEnergyChart([series()], 'grouped', 'kWh', String), {
			width: 800,
			height: 320
		});
		expect(both.points).toHaveLength(5);
		expect(visible.points).toHaveLength(2);
		expect(both.scales.y.domain).not.toEqual(visible.scales.y.domain);
	});

	it('shows total home load without inventing an HVAC breakdown when estimates are missing', () => {
		const unavailable = readings.map((row) => ({ ...row, value: null }));
		const definition = buildEnergyChart(
			[series('hvac', unavailable), { ...series('home'), line: true }],
			'stacked',
			'kWh',
			String
		);
		const scene = createChartScene(definition, { width: 800, height: 320 });
		expect(scene.points).toHaveLength(2);
		expect(scene.points.every((point) => point.datum.series === 'home')).toBe(true);
	});

	it('keeps repeated local hours distinct and reports solar values to three decimal places', () => {
		const hours = [
			{ date: '1:00 AM GMT-4', value: 0.004, weather: null },
			{ date: '1:00 AM GMT-5', value: 0, weather: null },
			{ date: '2:00 AM GMT-5', value: Number.NaN, weather: null }
		];
		const plot = {
			...series('Enphase meter', hours),
			formatValue: (value: number) => `${value.toFixed(3)} kWh`
		};
		const scene = createChartScene(
			buildEnergyChart([plot], 'line', 'kWh', (x) => hours[x].date.slice(0, 7), {
				xLabel: 'Local time'
			}),
			{ width: 600, height: 320 }
		);
		expect(focusGroupX.navigation(scene.points)).toEqual(scene.points);
		expect(scene.points.map((point) => energyTooltip([point]).title)).toEqual([
			'1:00 AM GMT-4',
			'1:00 AM GMT-5'
		]);
		expect(scene.points.map((point) => energyTooltip([point]).rows[0].value)).toEqual([
			'0.004 kWh',
			'0.000 kWh'
		]);
	});

	it('groups adjacent bill stacks in focus while preserving signs, missing values and exact dollars', () => {
		const bills = [
			{ period: '2026-01-01 to 2026-01-15', actual: 90, saved: 40.21, estimate: 125 },
			{ period: '2026-01-16 to 2026-02-15', actual: -10, saved: -5, estimate: null },
			{ period: '2026-02-16 to 2026-03-15', actual: 0, saved: null, estimate: 80 }
		];
		type Bill = (typeof bills)[number];
		const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
		const billSeries = (
			id: 'actual' | 'saved' | 'estimate',
			stackGroup?: string
		): EnergySeries<Bill> => ({
			id,
			stackGroup,
			label: id,
			color: '#0f766e',
			rows: bills,
			value: (bill) => bill[id],
			date: (bill) => bill.period,
			x: (_bill, index) => index,
			unit: 'USD',
			formatValue: (value) => currency.format(value)
		});
		const actual = billSeries('actual', 'with-solar');
		const saved = billSeries('saved', 'with-solar');
		const estimate = billSeries('estimate');
		const renderBills = (series: EnergySeries<Bill>[]) =>
			createChartScene(
				buildEnergyChart(series, 'grouped-stacks', 'USD', (x) => bills[x].period.slice(0, 7), {
					xLabel: 'Billing period start',
					formatY: (value) => currency.format(value)
				}),
				{ width: 360, height: 320 }
			);

		const scene = renderBills([actual, saved, estimate]);
		const january = focusGroupX.group(scene.points, { point: scene.points[0] });
		expect(january).toHaveLength(3);
		expect(january.every((point) => point.datum.row === bills[0])).toBe(true);
		const stackedSavings = january.find((point) => point.datum.series === 'saved');
		const separateEstimate = january.find((point) => point.datum.series === 'estimate');
		expect(stackedSavings).toMatchObject({ x: january[0].x, y1Value: 90, y2Value: 130.21 });
		expect(separateEstimate!.x).toBeGreaterThan(january[0].x);
		expect(energyTooltip(january).rows.map((row) => row.value)).toEqual(
			expect.arrayContaining(['$90.00', '$40.21', '$125.00'])
		);

		const next = scene.points.filter((point) => point.xValue === 1);
		expect(next.map(({ y1Value, y2Value }) => [y1Value, y2Value])).toEqual([
			[0, -10],
			[-10, -15]
		]);
		expect(energyTooltip(next).title).toBe(bills[1].period);
		expect(scene.points.filter((point) => point.xValue === 2).map((point) => point.yValue)).toEqual(
			[0, 80]
		);
		expect(renderBills([saved, estimate]).points[0]).toMatchObject({ y1Value: 0, y2Value: 40.21 });
	});
});
