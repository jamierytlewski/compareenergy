import { createChartScene } from '@tanstack/charts/scene';
import { focusGroupX } from '@tanstack/charts/focus';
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

describe('Interactive energy charts', () => {
	it('preserves original typed rows, measured zeros and missing-data gaps without duplicate focus points', () => {
		const definition = buildEnergyChart([series()], 'line', 'kWh', String);
		const scene = createChartScene(definition, { width: 800, height: 320 });
		expect(scene.points).toHaveLength(2);
		expect(scene.points[0].datum.row).toBe(readings[0]);
		expect(scene.points[0].yValue).toBe(0);
		expect(scene.points[1].datum.row).toBe(readings[2]);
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
});
