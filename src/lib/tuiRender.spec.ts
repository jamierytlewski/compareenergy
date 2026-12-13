import { describe, expect, it } from 'vite-plus/test';
import {
	createDemoAskResponse,
	createDemoDashboardData,
	renderOnceSnapshot,
	renderProgressBar,
	renderSparkline,
	renderTab1Overview,
	renderTab2Compare,
	renderTab3PaybackBills,
	renderTab4AskEnergy,
	renderTable,
	sanitizeTerminalText
} from '../../tui/render';

describe('Bun TUI pure renderers', () => {
	it('renders Unicode sparklines across ascending, flat, and empty series', () => {
		expect(renderSparkline([])).toBe('(no data)');
		expect(renderSparkline([0, 0, 0])).toBe('▁▁▁');
		expect(renderSparkline([10, 10, 10])).toBe('▄▄▄');

		const spark = renderSparkline([0, 10, 20, 30, 40, 50, 60, 70]);
		expect(spark).toBe('▁▂▃▄▅▆▇█');
	});

	it('renders bounded Unicode progress bars', () => {
		expect(renderProgressBar(0, 10)).toBe('[░░░░░░░░░░] 0.0%');
		expect(renderProgressBar(50, 10)).toBe('[█████░░░░░] 50.0%');
		expect(renderProgressBar(135, 10)).toBe('[██████████] 100.0%');
		expect(renderProgressBar(-5, 10)).toBe('[░░░░░░░░░░] 0.0%');
	});

	it('renders aligned tables with right/left column alignment', () => {
		const out = renderTable(
			['Date', 'kWh'],
			[
				['2026-07-15', '42.0'],
				['2026-07-16', '8.5']
			],
			['left', 'right']
		);
		const lines = out.split('\n');
		expect(lines[0]).toBe('Date         kWh');
		expect(lines[1]).toBe('────────────────');
		expect(lines[2]).toBe('2026-07-15  42.0');
		expect(lines[3]).toBe('2026-07-16   8.5');
	});

	it('renders all 4 tabs and --once snapshot cleanly from demo data', () => {
		const demo = createDemoDashboardData();
		expect(demo.comparison.daily.length).toBe(14);

		const tab1 = renderTab1Overview(demo, false);
		expect(tab1).toContain('Demo Michigan Solar + Powerwall');
		expect(tab1).toContain('Tesla Powerwall');
		expect(tab1).toContain('Enphase v4');

		const tab2 = renderTab2Compare(demo, false);
		expect(tab2).toContain('4-Way Energy Sparklines');
		expect(tab2).toContain('Enphase Solar:');

		const tab3 = renderTab3PaybackBills(demo, false);
		expect(tab3).toContain('38.0%');
		expect(tab3).toContain('May 2030');

		const demoAnswer = createDemoAskResponse('When do my panels break even?', demo);
		const tab4 = renderTab4AskEnergy(
			[
				{ role: 'user', content: 'When do my panels break even?' },
				{
					role: 'assistant',
					content: demoAnswer.answer,
					provider: demoAnswer.provider,
					toolsUsed: demoAnswer.toolsUsed
				}
			],
			'next?',
			false,
			null,
			false
		);
		expect(tab4).toContain('38% paid off');
		expect(tab4).toContain('> next?_');

		const snapshot = renderOnceSnapshot(demo, true);
		expect(snapshot).toContain('[1] OVERVIEW');
		expect(snapshot).toContain('[2] 4-WAY COMPARE');
		expect(snapshot).toContain('[3] PAYBACK & BILLS');
	});

	it('strips ANSI CSI and OSC 52 escape sequences from untrusted API and LLM text', () => {
		const evil = '\x1b]52;c;cHdu\x07Hello \x1b[31mWorld\x1b[0m\x00!';
		expect(sanitizeTerminalText(evil)).toBe('Hello World!');

		const demo = createDemoDashboardData();
		demo.site.name = '\x1b]52;c;evil\x07Home Site';
		const tab1 = renderTab1Overview(demo, false);
		expect(tab1).not.toContain('\x1b]');
		expect(tab1).toContain('Home Site');
	});
});
