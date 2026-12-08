import { describe, it, expect } from 'vite-plus/test';
import {
	escapeHtml,
	normalizeViewMode,
	renderPowerwallMarkup,
	renderSavingsMarkup,
	renderSolarCompareMarkup
} from './trmnlMarkup.ts';

function assertAllValueSpansUseTnums(html: string) {
	const valueClasses = html.match(/class="[^"]*\bvalue\b[^"]*"/g) ?? [];
	expect(valueClasses.length).toBeGreaterThan(0);
	for (const cls of valueClasses) {
		expect(cls).toContain('value--tnums');
	}
}

function assertFrameworkV2Invariants(html: string) {
	expect(html.startsWith('<div class="layout ')).toBe(true);
	expect(html).not.toContain('class="view ');
	expect(html).not.toContain('profitwell');
	expect(html).not.toContain('<div class="meta"></div>');
	expect(html).not.toContain('value--medium');
	expect(html).not.toContain('flex--end');
	assertAllValueSpansUseTnums(html);
}

describe('TRMNL view modes and markup rendering', () => {
	it('normalizes unknown view modes to powerwall', () => {
		expect(normalizeViewMode('powerwall')).toBe('powerwall');
		expect(normalizeViewMode('solar_compare')).toBe('solar_compare');
		expect(normalizeViewMode('savings')).toBe('savings');
		expect(normalizeViewMode('unknown')).toBe('powerwall');
		expect(normalizeViewMode(null)).toBe('powerwall');
	});

	it('renders Framework v2 compliant classic powerwall markup with aligned icons and progress bars', () => {
		const result = renderPowerwallMarkup(
			{
				solarProducedKwh: 24.5,
				batteryPct: 82.3,
				energyUsedKwh: 18.1,
				gridImportedKwh: 1.2,
				gridExportedKwh: 6.4
			},
			'energy.example.com'
		);

		for (const slot of [
			result.markup,
			result.markup_half_horizontal,
			result.markup_half_vertical,
			result.markup_quadrant
		]) {
			assertFrameworkV2Invariants(slot);
			expect(slot).toContain('progress-bar');
			expect(slot).toContain('width: 82.3%');
			expect(slot).toContain('24.5');
			expect(slot).toContain('82.3%');
			expect(slot).toContain('18.1');
			expect(slot).toContain('1.2');
			expect(slot).toContain('6.4');
			expect(slot).toContain('energy.example.com');
		}
	});

	it('renders solar_compare markup comparing Enphase vs Tesla across all four slot sizes', () => {
		const result = renderSolarCompareMarkup(
			{
				todayEnphaseKwh: 31.2,
				todayTeslaKwh: 30.0,
				sevenDayEnphaseKwh: 205.4,
				sevenDayTeslaKwh: 200.0,
				variancePct: 2.7
			},
			'home.solar'
		);

		for (const slot of [
			result.markup,
			result.markup_half_horizontal,
			result.markup_half_vertical,
			result.markup_quadrant
		]) {
			assertFrameworkV2Invariants(slot);
			expect(slot).toContain('31.2');
			expect(slot).toContain('30.0');
			expect(slot).toContain('205.4');
			expect(slot).toContain('+2.7%');
			expect(slot).toContain('Solar Compare');
		}
	});

	it('renders savings markup with cumulative payback progress bar and escapes HTML', () => {
		const result = renderSavingsMarkup(
			{
				totalSaved: 4250,
				percentPaidOff: 21.3,
				averageMonthlySavings: 185,
				latestAvoidedCost: 140,
				latestExportCredit: 45,
				estimatedBreakEvenDate: 'Aug 2032'
			},
			'<script>alert(1)</script>'
		);

		for (const slot of [
			result.markup,
			result.markup_half_horizontal,
			result.markup_half_vertical,
			result.markup_quadrant
		]) {
			assertFrameworkV2Invariants(slot);
			expect(slot).toContain('$4,250');
			expect(slot).toContain('21.3%');
			expect(slot).toContain('$185/mo');
			expect(slot).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
			expect(slot).not.toContain('<script>');
		}

		expect(result.markup).toContain('progress-bar');
		expect(result.markup).toContain('width: 21.3%');
		expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
		expect(escapeHtml('{{ trmnl.user.email }}')).toBe('&#123;&#123; trmnl.user.email &#125;&#125;');
		expect(escapeHtml('{% assign x = 1 %}')).toBe('&#123;% assign x = 1 %&#125;');
	});

	it('clamps out-of-range and non-finite progress bar percentages safely to 0%..100%', () => {
		const lowPowerwall = renderPowerwallMarkup(
			{
				solarProducedKwh: 0,
				batteryPct: Number.NaN,
				energyUsedKwh: 0,
				gridImportedKwh: 0,
				gridExportedKwh: 0
			},
			'local.test'
		);
		expect(lowPowerwall.markup).toContain('0.0%');
		expect(lowPowerwall.markup).toContain('width: 0.0%');

		const overPaidSavings = renderSavingsMarkup(
			{
				totalSaved: 30000,
				percentPaidOff: 142.8,
				averageMonthlySavings: 250,
				latestAvoidedCost: 200,
				latestExportCredit: 50,
				estimatedBreakEvenDate: 'Paid Off'
			},
			'local.test'
		);
		expect(overPaidSavings.markup).toContain('100.0%');
		expect(overPaidSavings.markup).toContain('width: 100.0%');
	});
});
