import { describe, expect, it } from 'vite-plus/test';
import {
	aggregateSolarHours,
	aggregateSolarMonth,
	compareSolarHalfHours,
	compareSolarMonth
} from './solarIntervals';

describe('30-minute solar comparison', () => {
	it('combines two meter intervals and six Tesla intervals without filling gaps', () => {
		const start = Date.parse('2026-01-15T17:00:00Z');
		const enphase = [
			{ end_at: (start + 900_000) / 1000, production_wh: 210, devices_reporting: 1 },
			{ end_at: (start + 1_800_000) / 1000, production_wh: 290, devices_reporting: 1 },
			{ end_at: (start + 2_700_000) / 1000, production_wh: 300, devices_reporting: 1 }
		];
		const tesla = Array.from({ length: 6 }, (_, index) => ({
			timestamp: new Date(start + index * 300_000).toISOString(),
			solar_energy_exported: 75
		}));
		expect(compareSolarHalfHours(enphase, tesla, '2026-01-15', 'America/Detroit')).toEqual([
			{ start: '2026-01-15T17:00:00.000Z', enphaseKwh: 0.5, teslaKwh: 0.45 },
			{ start: '2026-01-15T17:30:00.000Z', enphaseKwh: null, teslaKwh: null }
		]);
		expect(
			compareSolarHalfHours(enphase, tesla.slice(0, 5), '2026-01-15', 'America/Detroit')[0].teslaKwh
		).toBeNull();
	});

	describe('hourly solar totals', () => {
		it('sums only complete half-hours independently for each source', () => {
			const hours = aggregateSolarHours(
				[
					{ start: '2026-01-15T17:00:00.000Z', enphaseKwh: 0.5, teslaKwh: 0.4 },
					{ start: '2026-01-15T17:30:00.000Z', enphaseKwh: 0.7, teslaKwh: null }
				],
				'2026-01-15',
				'America/Detroit'
			);
			expect(hours).toHaveLength(24);
			expect(hours.find((hour) => hour.start === '2026-01-15T17:00:00.000Z')).toEqual({
				start: '2026-01-15T17:00:00.000Z',
				enphaseKwh: 1.2,
				teslaKwh: null
			});

			expect(hours[0].enphaseKwh).toBeNull();
		});

		describe('monthly average solar profile', () => {
			it('averages complete hours for each source independently, including measured zeroes', () => {
				const hours = aggregateSolarMonth(
					[
						{ start: '2025-03-01T17:00:00.000Z', enphaseKwh: 0.5, teslaKwh: 0.2 },
						{ start: '2025-03-01T17:30:00.000Z', enphaseKwh: 0.5, teslaKwh: 0.4 },
						{ start: '2025-03-02T17:00:00.000Z', enphaseKwh: 0, teslaKwh: 0.1 },
						{ start: '2025-03-02T17:30:00.000Z', enphaseKwh: 0, teslaKwh: null },
						{ start: '2025-03-03T17:00:00.000Z', enphaseKwh: 5, teslaKwh: 5 }
					],
					'2025-03',
					'America/Detroit'
				);
				expect(hours).toHaveLength(24);
				expect(hours[12].enphaseKwh).toBe(0.5);
				expect(hours[12].teslaKwh).toBeCloseTo(0.6);
				expect(hours[12].enphaseSamples).toBe(2);
				expect(hours[12].teslaSamples).toBe(1);
				expect(hours[13].enphaseKwh).toBeNull();
				expect(hours[13].enphaseSamples).toBe(0);
			});

			it('uses local month boundaries instead of UTC boundaries', () => {
				const intervals = ['2025-03-01T03:00:00Z', '2025-04-01T03:00:00Z'].flatMap((start) => {
					const time = Date.parse(start);
					return [0, 1_800_000].map((offset) => ({
						start: new Date(time + offset).toISOString(),
						enphaseKwh: 0.5,
						teslaKwh: null
					}));
				});

				const hours = aggregateSolarMonth(intervals, '2025-03', 'America/Detroit');
				expect(hours[23].enphaseSamples).toBe(1);
				expect(hours[22].enphaseSamples).toBe(0);
			});

			it('assigns end-stamped meter intervals to the right local month, including midnight', () => {
				const enphase = [
					'2025-03-01T04:00:00Z',
					'2025-03-01T05:00:00Z',
					'2025-04-01T03:00:00Z',
					'2025-04-01T04:00:00Z'
				].flatMap((start) =>
					[1, 2, 3, 4].map((interval) => ({
						end_at: (Date.parse(start) + interval * 900_000) / 1000,
						production_wh: 100,
						devices_reporting: 1
					}))
				);
				const hours = compareSolarMonth(enphase, [], '2025-03', 'America/Detroit');
				expect(hours[0].enphaseKwh).toBe(0.4);
				expect(hours[0].enphaseSamples).toBe(1);
				expect(hours[23].enphaseKwh).toBe(0.4);
				expect(hours[23].enphaseSamples).toBe(1);
			});

			it('recognizes historical Tesla cadence independently for each day', () => {
				const tesla = ['2025-03-01T17:00:00Z', '2025-03-02T17:00:00Z'].flatMap((start, day) =>
					Array.from({ length: 4 }, (_, index) => ({
						timestamp: new Date(Date.parse(start) + index * 1_800_000).toISOString(),
						solar_energy_exported: day === 0 ? 200 : 400
					}))
				);
				const hours = compareSolarMonth([], tesla, '2025-03', 'America/Detroit');
				expect(hours[12].teslaKwh).toBeCloseTo(0.6);
				expect(hours[12].teslaSamples).toBe(2);
				expect(hours[13].teslaSamples).toBe(2);
			});

			it('counts both repeated local hours on the fall DST transition and skips the spring gap', () => {
				const intervals = ['05:00', '05:30', '06:00', '06:30'].map((time) => ({
					start: `2026-11-01T${time}:00.000Z`,
					enphaseKwh: 0.5,
					teslaKwh: null
				}));
				const hours = aggregateSolarMonth(intervals, '2026-11', 'America/Detroit');
				expect(hours[1].enphaseKwh).toBe(1);
				expect(hours[1].enphaseSamples).toBe(2);
				const spring = aggregateSolarMonth(
					['06:00', '06:30', '07:00', '07:30'].map((time) => ({
						start: `2026-03-08T${time}:00.000Z`,
						enphaseKwh: 0.5,
						teslaKwh: null
					})),
					'2026-03',
					'America/Detroit'
				);
				expect(spring[1].enphaseSamples).toBe(1);
				expect(spring[2].enphaseSamples).toBe(0);
				expect(spring[3].enphaseSamples).toBe(1);
			});
		});

		it('uses 23 or 25 distinct actual hours on daylight-saving transition days', () => {
			expect(aggregateSolarHours([], '2026-03-08', 'America/Detroit')).toHaveLength(23);
			const hours = aggregateSolarHours([], '2026-11-01', 'America/Detroit');
			expect(hours).toHaveLength(25);
			expect(hours.map((hour) => hour.start)).toContain('2026-11-01T05:00:00.000Z');
			expect(hours.map((hour) => hour.start)).toContain('2026-11-01T06:00:00.000Z');
		});
	});

	it('keeps repeated local hours distinct at the fall DST transition', () => {
		const enphase = ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'].flatMap((end) => {
			const t = Date.parse(end) / 1000;
			return [
				{ end_at: t - 900, production_wh: 100, devices_reporting: 1 },
				{ end_at: t, production_wh: 100, devices_reporting: 1 }
			];
		});
		const rows = compareSolarHalfHours(enphase, [], '2026-11-01', 'America/Detroit');
		expect(rows.map((row) => row.start)).toEqual([
			'2026-11-01T05:00:00.000Z',
			'2026-11-01T06:00:00.000Z'
		]);
		expect(rows.every((row) => row.enphaseKwh === 0.2)).toBe(true);
	});

	it('uses Tesla historical half-hour values without multiplying or dividing them', () => {
		const start = Date.parse('2025-03-01T17:00:00Z');
		const tesla = Array.from({ length: 4 }, (_, index) => ({
			timestamp: new Date(start + index * 1_800_000).toISOString(),
			solar_energy_exported: 400 + index
		}));
		const rows = compareSolarHalfHours([], tesla, '2025-03-01', 'America/Detroit');
		expect(rows.map((row) => row.teslaKwh)).toEqual([0.4, 0.401, 0.402, 0.403]);
	});

	it('does not interpret sparse five-minute data as half-hour readings', () => {
		const start = Date.parse('2025-03-01T17:00:00Z');
		const tesla = [0, 5, 30, 60, 90].map((minute) => ({
			timestamp: new Date(start + minute * 60_000).toISOString(),
			solar_energy_exported: 100
		}));
		const rows = compareSolarHalfHours([], tesla, '2025-03-01', 'America/Detroit');
		expect(rows.every((row) => row.teslaKwh === null)).toBe(true);
	});

	it('does not treat a non-reporting meter as a zero-energy reading', () => {
		const start = Date.parse('2026-01-15T17:00:00Z') / 1000;
		const rows = compareSolarHalfHours(
			[
				{ end_at: start + 900, production_wh: 0, devices_reporting: 0 },
				{ end_at: start + 1800, production_wh: 100, devices_reporting: 1 }
			],
			[],
			'2026-01-15',
			'America/Detroit'
		);
		expect(rows[0].enphaseKwh).toBeNull();
	});
});
