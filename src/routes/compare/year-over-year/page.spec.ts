import { render } from 'svelte/server';
import { describe, expect, it } from 'vite-plus/test';
import Page from './+page.svelte';
import type { PageProps } from './$types';

describe('Year-over-year daily graph', () => {
	it('renders aligned year lines with gaps, point dates, and exact daily values', () => {
		const windows = [2026, 2025, 2024].map((year) => ({
			year,
			startDate: `${year}-12-01`,
			endDate: `${year}-12-03`,
			expectedDays: 3,
			daily: [1, 2, 3].map((day) => ({
				date: `2026-12-0${day}`,
				actualDate: day === 2 ? null : `${year}-12-0${day}`,
				values: [day === 2 ? null : day * (2027 - year)]
			})),
			metrics: [
				{
					key: 'enphase' as const,
					label: 'Solar · Enphase' as const,
					unit: 'kWh' as const,
					value: 4 * (2027 - year),
					days: 2,
					sharedDays: 2,
					delta: 0,
					changePct: 0
				}
			]
		}));
		const props: PageProps = {
			data: {
				user: null,
				authenticated: true,
				comparison: {
					start: '2026-12-01',
					end: '2026-12-03',
					years: 3,
					timezone: 'America/Detroit',
					latestCompletedDate: '2026-12-10',
					windows
				}
			},
			params: {},
			form: null
		};
		const { body } = render(Page, { props });
		expect(body).toContain(
			'aria-label="Daily Solar · Enphase by calendar date across years, in kWh"'
		);
		expect(body).toContain('aria-pressed="true"');
		expect(body).toContain('12-02');
		expect(body).toContain('No data');
		// TanStack renders one path per contiguous segment, preserving the missing December 2.
		const paths = [...body.matchAll(/<path[^>]* d="([^"]+)"/g)].map((match) => match[1]);
		expect(paths).toHaveLength(6);
		for (const path of paths) {
			expect(path.match(/M/g)).toHaveLength(1);
			expect(path).not.toContain('L');
		}
	});
});
