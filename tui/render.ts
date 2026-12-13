export interface TuiDailyPoint {
	date: string;
	hasEnphase: boolean;
	hasTesla: boolean;
	hasUtilityApi: boolean;
	hasEcobee: boolean;
	enphaseSolarKwh: number;
	teslaSolarKwh: number;
	solarDeltaKwh: number | null;
	solarPctDiff: number | null;
	utilityFwdKwh: number;
	teslaGridImportKwh: number;
	gridImportDeltaKwh: number | null;
	gridImportPctDiff: number | null;
	utilityRevKwh: number;
	teslaGridExportKwh: number;
	gridExportDeltaKwh: number | null;
	gridExportPctDiff: number | null;
	homeLoadKwh: number;
	ecobeeHvacKwh: number;
	nonHvacBaseloadKwh: number | null;
	hvacSharePct: number | null;
	hvacRuntimeMinutes: number;
	avgOutdoorTempF: number | null;
}

export interface TuiDashboardPayload {
	user: {
		id: string;
		name: string | null;
		email: string;
	};
	site: {
		id: string;
		name: string;
		timezone: string;
		utilityName: string | null;
		teslaSiteId: string | null;
		enphaseSystemId: string | null;
		utilityapiMeterUid: string | null;
		ecobeeThermostatId: string | null;
	};
	overview: {
		providers: Record<
			'tesla' | 'enphase' | 'utilityapi' | 'ecobee',
			{
				connected: boolean;
				externalAccountId: string | null;
				lastSyncAt: string | null;
			}
		>;
		latestDaySnapshot: TuiDailyPoint | null;
	};
	comparison: {
		range: string;
		startDate: string | null;
		endDate: string | null;
		timezone: string;
		daily: TuiDailyPoint[];
		summary: {
			totalDays: number;
			sources: {
				enphase: boolean;
				tesla: boolean;
				utilityapi: boolean;
				ecobee: boolean;
			};
			solar: {
				totalEnphaseKwh: number;
				totalTeslaKwh: number;
				deltaKwh: number;
				pctDiff: number;
			};
			grid: {
				totalUtilityFwdKwh: number;
				totalTeslaImportKwh: number;
				importDeltaKwh: number;
				importPctDiff: number;
				totalUtilityRevKwh: number;
				totalTeslaExportKwh: number;
				exportDeltaKwh: number;
				exportPctDiff: number;
			};
			hvac: {
				totalHomeLoadKwh: number;
				totalEcobeeHvacKwh: number;
				totalNonHvacBaseloadKwh: number;
				hvacSharePct: number;
				avgOutdoorTempF: number | null;
			};
		};
	};
	payback: {
		netSystemCost: number;
		totalSavingsToDate: number;
		cumulativeAvoidedCost: number;
		cumulativeExportCredits: number;
		remainingBalance: number;
		percentPaidOff: number;
		billCount: number;
		averageMonthlySavings: number;
		projectedAnnualSavings: number;
		projectedYearsToBreakEven?: number;
		estimatedBreakEvenDate?: string;
	};
	recentBills: Array<{
		id: number;
		startDate: string;
		endDate: string;
		season: string;
		totalElectricBilled: number;
		billedImportKwh: number | null;
		billedExportKwh: number | null;
		netSavings: number;
		reconciliationStatus: string;
	}>;
}

export interface TuiAskMessage {
	role: 'user' | 'assistant';
	content: string;
	provider?: string;
	toolsUsed?: string[];
}

export type TuiTab = 1 | 2 | 3 | 4;

const SPARK_BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

export const ANSI = {
	reset: '\x1b[0m',
	bold: '\x1b[1m',
	dim: '\x1b[2m',
	cyan: '\x1b[36m',
	green: '\x1b[32m',
	yellow: '\x1b[33m',
	blue: '\x1b[34m',
	magenta: '\x1b[35m',
	red: '\x1b[31m',
	white: '\x1b[37m',
	bgSlate: '\x1b[48;5;236m',
	clearScreen: '\x1b[2J\x1b[H',
	hideCursor: '\x1b[?25l',
	showCursor: '\x1b[?25h',
	altScreenOn: '\x1b[?1049h',
	altScreenOff: '\x1b[?1049l'
} as const;

/**
 * Maps numeric series values into Unicode block sparklines `▁▂▃▄▅▆▇█`.
 */
export function renderSparkline(values: number[]): string {
	if (values.length === 0) return '(no data)';
	const finite = values.map((v) => (Number.isFinite(v) ? v : 0));
	const min = Math.min(...finite);
	const max = Math.max(...finite);
	if (max === min) {
		return (max === 0 ? SPARK_BLOCKS[0] : SPARK_BLOCKS[3]).repeat(finite.length);
	}
	const span = max - min;
	return finite
		.map((val) => {
			const idx = Math.min(
				SPARK_BLOCKS.length - 1,
				Math.max(0, Math.round(((val - min) / span) * (SPARK_BLOCKS.length - 1)))
			);
			return SPARK_BLOCKS[idx];
		})
		.join('');
}

/**
 * Renders a fixed-width Unicode progress bar `[██████░░░░] 62.5%`.
 */
export function renderProgressBar(percent: number, width = 28): string {
	const safeWidth = Math.max(4, width);
	const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
	const filled = Math.round((clamped / 100) * safeWidth);
	const empty = Math.max(0, safeWidth - filled);
	return `[${'█'.repeat(filled)}${'░'.repeat(empty)}] ${clamped.toFixed(1)}%`;
}

/**
 * Formats an ASCII/Unicode aligned table for terminal output.
 */
export function renderTable(
	headers: string[],
	rows: string[][],
	alignments: Array<'left' | 'right'> = []
): string {
	const colCount = headers.length;
	const widths = headers.map((h, col) => {
		const maxCell = rows.reduce((m, row) => Math.max(m, (row[col] ?? '').length), 0);
		return Math.max(h.length, maxCell);
	});

	const formatRow = (cells: string[]) =>
		cells
			.slice(0, colCount)
			.map((cell, idx) => {
				const text = cell ?? '';
				return alignments[idx] === 'right'
					? text.padStart(widths[idx], ' ')
					: text.padEnd(widths[idx], ' ');
			})
			.join('  ');

	const separator = widths.map((w) => '─'.repeat(w)).join('──');
	return [formatRow(headers), separator, ...rows.map(formatRow)].join('\n');
}

export function createDemoDashboardData(): TuiDashboardPayload {
	const daily: TuiDailyPoint[] = [];
	const baseDate = new Date('2026-07-07T12:00:00Z');
	for (let i = 0; i < 14; i++) {
		const d = new Date(baseDate.getTime() + i * 86_400_000);
		const date = d.toISOString().slice(0, 10);
		const enphaseSolarKwh = Number((28 + Math.sin(i * 0.7) * 9 + (i % 3) * 1.4).toFixed(2));
		const teslaSolarKwh = Number((enphaseSolarKwh * 0.965).toFixed(2));
		const utilityFwdKwh = Number((8 + (i % 4) * 3.1).toFixed(2));
		const teslaGridImportKwh = Number((utilityFwdKwh - 0.35).toFixed(2));
		const utilityRevKwh = Number(Math.max(4, enphaseSolarKwh - 14.5).toFixed(2));
		const teslaGridExportKwh = Number((utilityRevKwh - 0.25).toFixed(2));
		const ecobeeHvacKwh = Number((9.5 + (i % 5) * 2.2).toFixed(2));
		const homeLoadKwh = Number((ecobeeHvacKwh + 13.8).toFixed(2));

		daily.push({
			date,
			hasEnphase: true,
			hasTesla: true,
			hasUtilityApi: true,
			hasEcobee: true,
			enphaseSolarKwh,
			teslaSolarKwh,
			solarDeltaKwh: Number((enphaseSolarKwh - teslaSolarKwh).toFixed(2)),
			solarPctDiff: Number((((enphaseSolarKwh - teslaSolarKwh) / teslaSolarKwh) * 100).toFixed(1)),
			utilityFwdKwh,
			teslaGridImportKwh,
			gridImportDeltaKwh: Number((utilityFwdKwh - teslaGridImportKwh).toFixed(2)),
			gridImportPctDiff: Number(
				(((utilityFwdKwh - teslaGridImportKwh) / teslaGridImportKwh) * 100).toFixed(1)
			),
			utilityRevKwh,
			teslaGridExportKwh,
			gridExportDeltaKwh: Number((utilityRevKwh - teslaGridExportKwh).toFixed(2)),
			gridExportPctDiff: Number(
				(((utilityRevKwh - teslaGridExportKwh) / teslaGridExportKwh) * 100).toFixed(1)
			),
			homeLoadKwh,
			ecobeeHvacKwh,
			nonHvacBaseloadKwh: Number((homeLoadKwh - ecobeeHvacKwh).toFixed(2)),
			hvacSharePct: Number(((ecobeeHvacKwh / homeLoadKwh) * 100).toFixed(1)),
			hvacRuntimeMinutes: Math.round(ecobeeHvacKwh * 17),
			avgOutdoorTempF: Number((79 + (i % 6) * 2.5).toFixed(1))
		});
	}

	const sum = (fn: (p: TuiDailyPoint) => number) =>
		Number(daily.reduce((acc, p) => acc + fn(p), 0).toFixed(1));

	const totalEnphaseKwh = sum((p) => p.enphaseSolarKwh);
	const totalTeslaKwh = sum((p) => p.teslaSolarKwh);
	const totalUtilityFwdKwh = sum((p) => p.utilityFwdKwh);
	const totalTeslaImportKwh = sum((p) => p.teslaGridImportKwh);
	const totalUtilityRevKwh = sum((p) => p.utilityRevKwh);
	const totalTeslaExportKwh = sum((p) => p.teslaGridExportKwh);
	const totalHomeLoadKwh = sum((p) => p.homeLoadKwh);
	const totalEcobeeHvacKwh = sum((p) => p.ecobeeHvacKwh);

	return {
		user: {
			id: 'demo_user',
			name: 'Demo Homeowner',
			email: 'demo@compareenergy.local'
		},
		site: {
			id: 'demo_site',
			name: 'Demo Michigan Solar + Powerwall',
			timezone: 'America/Detroit',
			utilityName: 'Consumers Energy',
			teslaSiteId: 'PW-DEMO-01',
			enphaseSystemId: 'ENP-DEMO-01',
			utilityapiMeterUid: 'CE-994182',
			ecobeeThermostatId: 'ECO-44210'
		},
		overview: {
			providers: {
				tesla: {
					connected: true,
					externalAccountId: 'PW-DEMO-01',
					lastSyncAt: '2026-07-20T15:55:00Z'
				},
				enphase: {
					connected: true,
					externalAccountId: 'ENP-DEMO-01',
					lastSyncAt: '2026-07-20T15:15:00Z'
				},
				utilityapi: {
					connected: true,
					externalAccountId: 'CE-994182',
					lastSyncAt: '2026-07-20T14:00:00Z'
				},
				ecobee: {
					connected: true,
					externalAccountId: 'ECO-44210',
					lastSyncAt: '2026-07-20T15:50:00Z'
				}
			},
			latestDaySnapshot: daily[daily.length - 1]
		},
		comparison: {
			range: '30d',
			startDate: daily[0].date,
			endDate: daily[daily.length - 1].date,
			timezone: 'America/Detroit',
			daily,
			summary: {
				totalDays: daily.length,
				sources: { enphase: true, tesla: true, utilityapi: true, ecobee: true },
				solar: {
					totalEnphaseKwh,
					totalTeslaKwh,
					deltaKwh: Number((totalEnphaseKwh - totalTeslaKwh).toFixed(1)),
					pctDiff: Number((((totalEnphaseKwh - totalTeslaKwh) / totalTeslaKwh) * 100).toFixed(1))
				},
				grid: {
					totalUtilityFwdKwh,
					totalTeslaImportKwh,
					importDeltaKwh: Number((totalUtilityFwdKwh - totalTeslaImportKwh).toFixed(1)),
					importPctDiff: Number(
						(((totalUtilityFwdKwh - totalTeslaImportKwh) / totalTeslaImportKwh) * 100).toFixed(1)
					),
					totalUtilityRevKwh,
					totalTeslaExportKwh,
					exportDeltaKwh: Number((totalUtilityRevKwh - totalTeslaExportKwh).toFixed(1)),
					exportPctDiff: Number(
						(((totalUtilityRevKwh - totalTeslaExportKwh) / totalTeslaExportKwh) * 100).toFixed(1)
					)
				},
				hvac: {
					totalHomeLoadKwh,
					totalEcobeeHvacKwh,
					totalNonHvacBaseloadKwh: Number((totalHomeLoadKwh - totalEcobeeHvacKwh).toFixed(1)),
					hvacSharePct: Number(((totalEcobeeHvacKwh / totalHomeLoadKwh) * 100).toFixed(1)),
					avgOutdoorTempF: 84.8
				}
			}
		},
		payback: {
			netSystemCost: 22400,
			totalSavingsToDate: 8512.4,
			cumulativeAvoidedCost: 6280.15,
			cumulativeExportCredits: 2232.25,
			remainingBalance: 13887.6,
			percentPaidOff: 38.0,
			billCount: 28,
			averageMonthlySavings: 304.01,
			projectedAnnualSavings: 3648.12,
			projectedYearsToBreakEven: 3.8,
			estimatedBreakEvenDate: 'May 2030'
		},
		recentBills: [
			{
				id: 3,
				startDate: '2026-06-01',
				endDate: '2026-06-30',
				season: 'Summer',
				totalElectricBilled: 34.18,
				billedImportKwh: 212.4,
				billedExportKwh: 388.2,
				netSavings: 248.65,
				reconciliationStatus: 'matched'
			},
			{
				id: 2,
				startDate: '2026-05-01',
				endDate: '2026-05-31',
				season: 'Non-Summer',
				totalElectricBilled: 49.9,
				billedImportKwh: 295.0,
				billedExportKwh: 290.5,
				netSavings: 194.2,
				reconciliationStatus: 'matched'
			},
			{
				id: 1,
				startDate: '2026-04-01',
				endDate: '2026-04-30',
				season: 'Non-Summer',
				totalElectricBilled: 68.42,
				billedImportKwh: 410.1,
				billedExportKwh: 185.0,
				netSavings: 152.1,
				reconciliationStatus: 'warning'
			}
		]
	};
}

export function createDemoAskResponse(
	question: string,
	data: TuiDashboardPayload
): { answer: string; toolsUsed: string[]; provider: string } {
	const q = question.toLowerCase();
	const s = data.comparison.summary;
	if (/break even|payback|pay off|roi|bill/.test(q)) {
		return {
			answer: `[DEMO] Your solar + Powerwall system is ${data.payback.percentPaidOff}% paid off ($${data.payback.totalSavingsToDate.toFixed(2)} saved of $${data.payback.netSystemCost.toFixed(2)} net cost). Projected break-even: ${data.payback.estimatedBreakEvenDate ?? 'N/A'}.`,
			toolsUsed: ['getBillsAndPayback'],
			provider: 'demo'
		};
	}
	if (/hvac|ac|heat|ecobee/.test(q)) {
		return {
			answer: `[DEMO] Ecobee HVAC accounted for ${s.hvac.totalEcobeeHvacKwh} kWh (${s.hvac.hvacSharePct}% of ${s.hvac.totalHomeLoadKwh} kWh total home load) across ${s.totalDays} days.`,
			toolsUsed: ['compareEnergySources', 'getHvacInsights'],
			provider: 'demo'
		};
	}
	return {
		answer: `[DEMO] Over ${s.totalDays} days: Enphase produced ${s.solar.totalEnphaseKwh} kWh vs Tesla ${s.solar.totalTeslaKwh} kWh (${s.solar.pctDiff}% variance). UtilityAPI imported ${s.grid.totalUtilityFwdKwh} kWh vs Tesla ${s.grid.totalTeslaImportKwh} kWh.`,
		toolsUsed: ['getSiteOverview', 'compareEnergySources'],
		provider: 'demo'
	};
}

/* oxlint-disable no-control-regex */
const ANSI_ESCAPE_SEQUENCE_RE =
	/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const CONTROL_CHARS_NO_NEWLINE_RE = /[\x00-\x1f\x7f-\x9f]/g;
const CONTROL_CHARS_KEEP_NEWLINE_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;
/* oxlint-enable no-control-regex */

/**
 * Strips ANSI/OSC escape sequences and C0/C1 control characters from untrusted text
 * before writing it to the terminal emulator.
 */
export function sanitizeTerminalText(
	input: string | null | undefined,
	allowNewlines = false
): string {
	if (!input) return '';
	const withoutAnsi = input.replace(ANSI_ESCAPE_SEQUENCE_RE, '');
	return withoutAnsi.replace(
		allowNewlines ? CONTROL_CHARS_KEEP_NEWLINE_RE : CONTROL_CHARS_NO_NEWLINE_RE,
		''
	);
}

function statusDot(connected: boolean, color: boolean): string {
	if (!color) return connected ? '[ON ]' : '[OFF]';
	return connected ? `${ANSI.green}● ON ${ANSI.reset}` : `${ANSI.dim}○ OFF${ANSI.reset}`;
}

export function renderTab1Overview(data: TuiDashboardPayload, color = true): string {
	const b = color ? ANSI.bold : '';
	const r = color ? ANSI.reset : '';
	const c = color ? ANSI.cyan : '';
	const y = color ? ANSI.yellow : '';
	const g = color ? ANSI.green : '';
	const d = color ? ANSI.dim : '';

	const s = data.comparison.summary;
	const latest = data.overview.latestDaySnapshot;
	const p = data.overview.providers;

	const lines: string[] = [];
	lines.push(
		`${b}${c}Site:${r} ${sanitizeTerminalText(data.site.name)} (${sanitizeTerminalText(data.site.timezone)})`
	);
	lines.push(
		`${b}${c}User:${r} ${sanitizeTerminalText(data.user.email)}  ${d}|  Utility: ${sanitizeTerminalText(data.site.utilityName) || 'Not set'}${r}`
	);
	lines.push('');
	lines.push(`${b}Connected Providers${r}`);
	lines.push(
		`  Tesla Powerwall ${statusDot(p.tesla.connected, color)} (${sanitizeTerminalText(p.tesla.externalAccountId) || '—'})`
	);
	lines.push(
		`  Enphase v4      ${statusDot(p.enphase.connected, color)} (${sanitizeTerminalText(p.enphase.externalAccountId) || '—'})`
	);
	lines.push(
		`  UtilityAPI      ${statusDot(p.utilityapi.connected, color)} (${sanitizeTerminalText(p.utilityapi.externalAccountId) || '—'})`
	);
	lines.push(
		`  Ecobee HVAC     ${statusDot(p.ecobee.connected, color)} (${sanitizeTerminalText(p.ecobee.externalAccountId) || '—'})`
	);
	lines.push('');

	lines.push(
		`${b}Window Summary (${data.comparison.startDate ?? '—'} .. ${data.comparison.endDate ?? '—'}, ${s.totalDays}d)${r}`
	);
	lines.push(
		`  ${y}Solar:${r}  Enphase ${s.solar.totalEnphaseKwh} kWh  |  Tesla ${s.solar.totalTeslaKwh} kWh  (Δ ${s.solar.deltaKwh >= 0 ? '+' : ''}${s.solar.deltaKwh} kWh / ${s.solar.pctDiff}%)`
	);
	lines.push(
		`  ${c}Grid:${r}   UtilityAPI In ${s.grid.totalUtilityFwdKwh} / Out ${s.grid.totalUtilityRevKwh} kWh  |  Tesla In ${s.grid.totalTeslaImportKwh} / Out ${s.grid.totalTeslaExportKwh} kWh`
	);
	lines.push(
		`  ${g}Load:${r}   Total ${s.hvac.totalHomeLoadKwh} kWh  |  Ecobee HVAC ${s.hvac.totalEcobeeHvacKwh} kWh (${s.hvac.hvacSharePct}%)`
	);
	lines.push('');

	lines.push(`${b}Latest Day Snapshot (${latest?.date ?? 'No recent data'})${r}`);
	if (latest) {
		lines.push(
			`  Solar: Enphase ${latest.enphaseSolarKwh} kWh / Tesla ${latest.teslaSolarKwh} kWh`
		);
		lines.push(
			`  Grid:  Import ${latest.utilityFwdKwh} kWh (Tesla ${latest.teslaGridImportKwh})  |  Export ${latest.utilityRevKwh} kWh (Tesla ${latest.teslaGridExportKwh})`
		);
		lines.push(
			`  HVAC:  ${latest.ecobeeHvacKwh} kWh (${latest.hvacRuntimeMinutes} min) of ${latest.homeLoadKwh} kWh load  |  Avg Outdoor: ${latest.avgOutdoorTempF ?? '—'}°F`
		);
	} else {
		lines.push('  No telemetry intervals found in the selected window.');
	}

	return lines.join('\n');
}

export function renderTab2Compare(data: TuiDashboardPayload, color = true): string {
	const b = color ? ANSI.bold : '';
	const r = color ? ANSI.reset : '';
	const y = color ? ANSI.yellow : '';
	const c = color ? ANSI.cyan : '';

	const days = data.comparison.daily.slice(-24);
	const s = data.comparison.summary;

	const enphaseSpark = renderSparkline(days.map((d) => d.enphaseSolarKwh));
	const teslaSpark = renderSparkline(days.map((d) => d.teslaSolarKwh));
	const utilityImportSpark = renderSparkline(days.map((d) => d.utilityFwdKwh));
	const hvacSpark = renderSparkline(days.map((d) => d.ecobeeHvacKwh));

	const recentRows = data.comparison.daily
		.slice(-8)
		.reverse()
		.map((d) => [
			d.date,
			d.enphaseSolarKwh.toFixed(1),
			d.teslaSolarKwh.toFixed(1),
			d.solarDeltaKwh !== null
				? `${d.solarDeltaKwh >= 0 ? '+' : ''}${d.solarDeltaKwh.toFixed(1)}`
				: '—',
			d.utilityFwdKwh.toFixed(1),
			d.teslaGridImportKwh.toFixed(1),
			d.homeLoadKwh.toFixed(1),
			d.ecobeeHvacKwh.toFixed(1)
		]);

	const table = renderTable(
		['Date', 'Enp kWh', 'Tes kWh', 'Sol Δ', 'Util In', 'Tes In', 'Load', 'HVAC'],
		recentRows,
		['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right']
	);

	return [
		`${b}4-Way Energy Sparklines (last ${days.length} days)${r}`,
		`  ${y}Enphase Solar:${r}    ${enphaseSpark}  (Total ${s.solar.totalEnphaseKwh} kWh)`,
		`  ${y}Tesla Solar CT:${r}   ${teslaSpark}  (Total ${s.solar.totalTeslaKwh} kWh)`,
		`  ${c}UtilityAPI In:${r}    ${utilityImportSpark}  (Total ${s.grid.totalUtilityFwdKwh} kWh)`,
		`  ${c}Ecobee HVAC:${r}      ${hvacSpark}  (Total ${s.hvac.totalEcobeeHvacKwh} kWh / ${s.hvac.hvacSharePct}% load)`,
		'',
		`${b}Recent Daily Alignment${r}`,
		recentRows.length > 0 ? table : '  No daily records in window.'
	].join('\n');
}

export function renderTab3PaybackBills(data: TuiDashboardPayload, color = true): string {
	const b = color ? ANSI.bold : '';
	const r = color ? ANSI.reset : '';
	const g = color ? ANSI.green : '';
	const p = data.payback;

	const bar = renderProgressBar(p.percentPaidOff, 30);
	const billRows = data.recentBills.map((bill) => [
		`${sanitizeTerminalText(bill.startDate)}..${sanitizeTerminalText(bill.endDate)}`,
		sanitizeTerminalText(bill.season),
		`$${bill.totalElectricBilled.toFixed(2)}`,
		bill.billedImportKwh !== null ? `${bill.billedImportKwh.toFixed(1)}` : '—',
		bill.billedExportKwh !== null ? `${bill.billedExportKwh.toFixed(1)}` : '—',
		`$${bill.netSavings.toFixed(2)}`,
		sanitizeTerminalText(bill.reconciliationStatus)
	]);

	const table = renderTable(
		['Billing Period', 'Season', 'Billed', 'Imp kWh', 'Exp kWh', 'Saved', 'Meters'],
		billRows,
		['left', 'left', 'right', 'right', 'right', 'right', 'left']
	);

	return [
		`${b}Solar & Battery Payback Progress${r}`,
		`  ${g}${bar}${r}`,
		`  Net System Cost:      $${p.netSystemCost.toFixed(2)}`,
		`  Total Saved to Date:  $${p.totalSavingsToDate.toFixed(2)} (Avoided: $${p.cumulativeAvoidedCost.toFixed(2)} + Exports: $${p.cumulativeExportCredits.toFixed(2)})`,
		`  Remaining Balance:    $${p.remainingBalance.toFixed(2)}`,
		`  Avg Monthly Savings:  $${p.averageMonthlySavings.toFixed(2)}  |  Projected Break-Even: ${sanitizeTerminalText(p.estimatedBreakEvenDate) || 'N/A'}`,
		'',
		`${b}Recent Utility Bills (${data.recentBills.length})${r}`,
		billRows.length > 0 ? table : '  No utility bills saved yet.'
	].join('\n');
}

export function renderTab4AskEnergy(
	messages: TuiAskMessage[],
	inputBuffer: string,
	isLoading: boolean,
	errorMessage: string | null,
	color = true
): string {
	const b = color ? ANSI.bold : '';
	const r = color ? ANSI.reset : '';
	const c = color ? ANSI.cyan : '';
	const y = color ? ANSI.yellow : '';
	const d = color ? ANSI.dim : '';
	const red = color ? ANSI.red : '';

	const lines: string[] = [];
	lines.push(`${b}Ask Energy NLP (Gemini / Workers AI)${r}`);
	lines.push(
		`${d}Examples: "Compare Enphase vs Tesla solar" | "When do my panels break even?"${r}`
	);
	lines.push('');

	if (messages.length === 0) {
		lines.push(`${d}Type a question below and press Enter to query your energy telemetry.${r}`);
	} else {
		for (const msg of messages.slice(-6)) {
			if (msg.role === 'user') {
				lines.push(`${b}${c}You:${r} ${sanitizeTerminalText(msg.content, true)}`);
			} else {
				lines.push(`${b}${y}Energy AI:${r} ${sanitizeTerminalText(msg.content, true)}`);
				if (msg.provider || (msg.toolsUsed && msg.toolsUsed.length > 0)) {
					lines.push(
						`  ${d}[${sanitizeTerminalText(msg.provider) || 'ai'} | tools: ${(msg.toolsUsed ?? []).map((t) => sanitizeTerminalText(t)).join(', ') || 'none'}]${r}`
					);
				}
			}
			lines.push('');
		}
	}

	if (isLoading) {
		lines.push(`${y}Thinking & querying D1 meters...${r}`);
	}
	if (errorMessage) {
		lines.push(`${red}Error: ${sanitizeTerminalText(errorMessage)}${r}`);
	}

	lines.push('');
	lines.push(`${b}> ${sanitizeTerminalText(inputBuffer)}_${r}`);
	return lines.join('\n');
}

export function renderFullScreen(params: {
	activeTab: TuiTab;
	data: TuiDashboardPayload;
	demoMode: boolean;
	messages: TuiAskMessage[];
	inputBuffer: string;
	isAsking: boolean;
	statusLine: string | null;
}): string {
	const { activeTab, data, demoMode, messages, inputBuffer, isAsking, statusLine } = params;
	const tabs: Array<{ id: TuiTab; label: string }> = [
		{ id: 1, label: '1:Overview' },
		{ id: 2, label: '2:4-Way Compare' },
		{ id: 3, label: '3:Payback & Bills' },
		{ id: 4, label: '4:Ask Energy' }
	];

	const tabBar = tabs
		.map((t) =>
			t.id === activeTab
				? `${ANSI.bold}${ANSI.bgSlate}${ANSI.yellow} [${t.label}] ${ANSI.reset}`
				: `${ANSI.dim}  ${t.label}  ${ANSI.reset}`
		)
		.join(' ');

	let body = '';
	if (activeTab === 1) body = renderTab1Overview(data, true);
	else if (activeTab === 2) body = renderTab2Compare(data, true);
	else if (activeTab === 3) body = renderTab3PaybackBills(data, true);
	else body = renderTab4AskEnergy(messages, inputBuffer, isAsking, statusLine, true);

	const footerHelp =
		activeTab === 4
			? 'Enter: Send  |  Tab: Next Tab  |  Esc: Back to Overview  |  Ctrl+C: Quit'
			: '1-4: Switch Tab  |  Tab: Next  |  r: Refresh  |  q / Ctrl+C: Quit';

	return [
		ANSI.clearScreen,
		`${ANSI.bold}${ANSI.cyan}⚡ CompareEnergy TUI${ANSI.reset}${demoMode ? ` ${ANSI.yellow}[DEMO MODE]${ANSI.reset}` : ''}`,
		tabBar,
		'─'.repeat(78),
		body,
		'',
		'─'.repeat(78),
		`${ANSI.dim}${footerHelp}${statusLine && activeTab !== 4 ? `  |  ${sanitizeTerminalText(statusLine)}` : ''}${ANSI.reset}`
	].join('\n');
}

export function renderOnceSnapshot(data: TuiDashboardPayload, demoMode: boolean): string {
	const header = `⚡ CompareEnergy Snapshot${demoMode ? ' [DEMO MODE]' : ''}`;
	return [
		header,
		'='.repeat(78),
		'[1] OVERVIEW',
		renderTab1Overview(data, false),
		'',
		'='.repeat(78),
		'[2] 4-WAY COMPARE',
		renderTab2Compare(data, false),
		'',
		'='.repeat(78),
		'[3] PAYBACK & BILLS',
		renderTab3PaybackBills(data, false)
	].join('\n');
}
