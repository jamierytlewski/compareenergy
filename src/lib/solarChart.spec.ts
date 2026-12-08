import { describe, expect, it } from 'vite-plus/test';
import { buildSolarChart } from './solarChart';

describe('hourly solar chart', () => {
	it('breaks lines at missing hours and retains real zeroes', () => {
		const chart = buildSolarChart([
			{ start: 'a', enphaseKwh: 0, teslaKwh: null },
			{ start: 'b', enphaseKwh: 1, teslaKwh: null },
			{ start: 'c', enphaseKwh: null, teslaKwh: null },
			{ start: 'd', enphaseKwh: 0.5, teslaKwh: null }
		]);
		expect(chart?.enphase.path).toBe('M125.00 200.00 L375.00 0.00 M875.00 100.00');
		expect(chart?.enphase.points).toHaveLength(3);
		expect(chart?.tesla.points).toHaveLength(0);
	});

	it('handles empty, zero-only, and negative readings', () => {
		expect(buildSolarChart([{ start: 'a', enphaseKwh: null, teslaKwh: null }])).toBeNull();
		const zero = buildSolarChart([{ start: 'a', enphaseKwh: 0, teslaKwh: null }]);
		expect(zero?.enphase.points[0].y).toBe(200);
		const negative = buildSolarChart([{ start: 'a', enphaseKwh: -0.5, teslaKwh: 0.5 }]);
		expect(negative?.ticks.at(-1)?.value).toBe(-0.5);
		expect(negative?.enphase.points[0].y).toBe(200);
	});
});
