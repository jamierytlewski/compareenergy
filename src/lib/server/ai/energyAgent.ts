import {
	GoogleGenAI,
	ThinkingLevel,
	Type,
	createPartFromFunctionResponse,
	type Content,
	type FunctionDeclaration,
	type Part
} from '@google/genai';
import { and, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import {
	ecobeeRuntimeIntervalsTable,
	energyTable,
	enphaseEnergyTable,
	hvacEquipmentProfilesTable,
	providerConnectionsTable,
	sitesTable,
	systemFinancialSettingsTable,
	utilityBillsTable,
	utilityapiIntervalsTable,
	type Site
} from '../../../db/schema';
import {
	getPaybackSummary,
	reconcileBillPeriodMeters,
	type BillMeterReconciliation,
	type PaybackSummary
} from '../../savingsEngine';
import {
	getUnifiedComparison,
	type ComparisonRange,
	type UnifiedComparisonResult,
	type UnifiedDailyComparison
} from '../comparisonEngine';
import type { AppDb } from '../db';
import { logError } from '../log';
import { getOrCreateDefaultSite, type EnergyProvider } from '../sites';
import { formatDateInTimeZone, toSiteLocalDate } from '../timezone';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_TOOL_SPAN_DAYS = 366;
const MAX_GEMINI_UNIQUE_TOOL_EXECUTIONS = 6;
const MAX_TOOL_RESULT_CHARS = 24_000;

function clampDateSpan(
	startDate: string | undefined,
	endDate: string | undefined,
	fallbackEndDate: string,
	defaultDays = 29
): { startDate: string; endDate: string } {
	const resolvedEnd = endDate ?? fallbackEndDate;
	let resolvedStart = startDate ?? shiftDateDays(resolvedEnd, -defaultDays);
	if (resolvedStart > resolvedEnd) {
		resolvedStart = resolvedEnd;
	}
	const minAllowedStart = shiftDateDays(resolvedEnd, -(MAX_TOOL_SPAN_DAYS - 1));
	if (resolvedStart < minAllowedStart) {
		resolvedStart = minAllowedStart;
	}
	return { startDate: resolvedStart, endDate: resolvedEnd };
}

export type EnergyAgentProvider = 'gemini' | 'workers_ai';

export interface EnergyAgentHistoryMessage {
	role: 'user' | 'assistant';
	content: string;
}

export interface EnergyAgentUserContext {
	userId: string;
	email: string;
	name?: string | null;
	siteId?: string | null;
}

export interface AskEnergyAgentOptions {
	geminiApiKey?: string;
	aiBinding?: Ai;
	now?: Date;
}

export interface AskEnergyAgentResult {
	answer: string;
	toolsUsed: string[];
	provider: EnergyAgentProvider;
}

export type EnergyToolName =
	| 'getSiteOverview'
	| 'compareEnergySources'
	| 'getHvacInsights'
	| 'getBillsAndPayback'
	| 'findTopEnergyDays';

export type TopEnergyMetric =
	| 'solar_produced'
	| 'grid_imported'
	| 'grid_exported'
	| 'home_load'
	| 'hvac_kwh';

export interface SiteOverviewData {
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
	providers: Record<
		EnergyProvider,
		{
			connected: boolean;
			externalAccountId: string | null;
			lastSyncAt: string | null;
		}
	>;
	dateRanges: {
		tesla: { count: number; minTimestamp: string | null; maxTimestamp: string | null };
		enphase: { count: number; minDate: string | null; maxDate: string | null };
		utilityapi: { count: number; minStart: string | null; maxStart: string | null };
		ecobee: { count: number; minTimestamp: string | null; maxTimestamp: string | null };
		bills: { count: number; earliestStart: string | null; latestEnd: string | null };
	};
	latestDaySnapshot: UnifiedDailyComparison | null;
}

export interface HvacInsightsData {
	startDate: string;
	endDate: string;
	timezone: string;
	intervalCount: number;
	daysCovered: number;
	coolingStage1Hours: number;
	coolingStage2Hours: number;
	totalCoolingHours: number;
	heatingStage1Hours: number;
	heatingStage2Hours: number;
	auxHeatHours: number;
	totalHeatingHours: number;
	fanHours: number;
	estimatedHvacKwh: number;
	outdoorTempMinF: number | null;
	outdoorTempMaxF: number | null;
	outdoorTempAvgF: number | null;
	indoorTempMinF: number | null;
	indoorTempMaxF: number | null;
	indoorTempAvgF: number | null;
	equipmentProfile: {
		coolStage1Kw: number;
		coolStage2Kw: number;
		heatStage1Kw: number;
		heatStage2Kw: number;
		auxIsGas: boolean;
		auxElectricKw: number;
		fanKw: number;
		configured: boolean;
	};
}

export interface BillsAndPaybackData {
	billSiteId: string;
	payback: PaybackSummary;
	recentBills: Array<{
		id: number;
		startDate: string;
		endDate: string;
		season: string;
		totalElectricBilled: number;
		billedImportKwh: number | null;
		billedExportKwh: number | null;
		avoidedCost: number;
		exportCredit: number;
		netSavings: number;
		counterfactualBill: number;
		reconciliationStatus: BillMeterReconciliation['status'];
		batteryPeakArbitrageKwh: number;
		batteryPeakArbitrageSavings: number;
		discrepancies: BillMeterReconciliation['discrepancies'];
	}>;
}

const MAX_TOOL_TURNS = 4;

function buildAgentSystemPrompt(site: Site): string {
	const utilityLabel = site.utility_name?.trim() || 'UtilityAPI';
	return `You are CompareEnergy's AI Energy Analyst. You help homeowners understand their solar production, battery arbitrage, smart meter utility bills, and HVAC runtime using their actual site telemetry.

Rules:
- Always call the read-only tools to inspect real numbers before answering quantitative questions.
- Never invent or extrapolate figures that are not present in tool outputs.
- Do not call the same tool repeatedly or continue collecting data once enough evidence is available. Call tools when needed, then synthesize the answer.
- When comparing named periods, call tools with exact YYYY-MM-DD startDate/endDate values for each period.
- Clearly distinguish between data sources when relevant: Enphase (microinverter solar), Tesla Powerwall (CT solar, grid, battery, home load), UtilityAPI / ${utilityLabel} (revenue-grade smart meter fwd/rev), and Ecobee (HVAC runtime & calibrated kWh).
- Keep answers concise, well-structured in Markdown, with units (kWh, hrs, °F, USD $) clearly labeled.
- If a provider has no data in the requested range, state that clearly and suggest connecting or syncing it under /settings/integrations.`;
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
	{
		name: 'getSiteOverview',
		description:
			'Get connected energy providers (Tesla, Enphase, UtilityAPI, Ecobee), available date ranges in the database, and the latest day solar/grid/load/HVAC snapshot for the user site.',
		parameters: {
			type: Type.OBJECT,
			properties: {}
		}
	},
	{
		name: 'compareEnergySources',
		description:
			'Compare solar (Enphase vs Tesla), grid import/export (UtilityAPI vs Tesla), and Home Load vs Ecobee HVAC over a preset range or custom date window, including top outlier discrepancy days.',
		parameters: {
			type: Type.OBJECT,
			properties: {
				range: {
					type: Type.STRING,
					enum: ['7d', '30d', '90d', 'year', 'all', 'custom'],
					description:
						'Time range preset (default 30d) or custom when startDate/endDate are provided'
				},
				startDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD start date'
				},
				endDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD end date'
				}
			}
		}
	},
	{
		name: 'getHvacInsights',
		description:
			'Aggregate Ecobee 5-minute HVAC runtime intervals (cooling hours, heating hours, aux heat, fan hours, estimated HVAC kWh, indoor/outdoor temperature extremes) and equipment kW profile over a date range.',
		parameters: {
			type: Type.OBJECT,
			properties: {
				startDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD start date (defaults to last 30 days)'
				},
				endDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD end date (defaults to today)'
				}
			}
		}
	},
	{
		name: 'getBillsAndPayback',
		description:
			'Get solar ROI payback summary (net cost, savings to date, % paid off, break-even date) plus recent utility bills and meter reconciliation discrepancies across PDF, UtilityAPI, Tesla, and Enphase.',
		parameters: {
			type: Type.OBJECT,
			properties: {
				limit: {
					type: Type.NUMBER,
					description: 'Max number of recent utility bills to reconcile (1 to 12, default 6)'
				},
				startDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD start date for bills that overlap this period'
				},
				endDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD end date for bills that overlap this period'
				}
			}
		}
	},
	{
		name: 'findTopEnergyDays',
		description:
			'Find top N days ranked by solar_produced, grid_imported, grid_exported, home_load, or hvac_kwh, optionally filtered by startDate..endDate and a minimum kWh threshold.',
		parameters: {
			type: Type.OBJECT,
			properties: {
				metric: {
					type: Type.STRING,
					enum: ['solar_produced', 'grid_imported', 'grid_exported', 'home_load', 'hvac_kwh'],
					description: 'Metric to rank days by'
				},
				startDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD start date'
				},
				endDate: {
					type: Type.STRING,
					description: 'Optional YYYY-MM-DD end date'
				},
				minKwh: {
					type: Type.NUMBER,
					description: 'Optional minimum kWh threshold to filter matching days'
				},
				limit: {
					type: Type.NUMBER,
					description: 'Number of top days to return (1 to 25, default 5)'
				}
			},
			required: ['metric']
		}
	}
];

function round1(val: number): number {
	return Math.round(val * 10) / 10;
}

function round2(val: number): number {
	return Math.round(val * 100) / 100;
}

function shiftDateDays(dateStr: string, deltaDays: number): string {
	const d = new Date(`${dateStr}T12:00:00Z`);
	if (Number.isNaN(d.getTime())) return dateStr;
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

function sanitizeDateArg(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
	if (!match) return undefined;
	const candidate = match[1];
	const d = new Date(`${candidate}T12:00:00Z`);
	if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== candidate) {
		return undefined;
	}
	return candidate;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== 'number' && typeof value !== 'string') return fallback;
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Resolves the active site owned by the authenticated user.
 */
export async function resolveUserSite(
	db: AppDb,
	userContext: EnergyAgentUserContext
): Promise<Site> {
	const requestedSiteId = userContext.siteId?.trim();
	if (requestedSiteId) {
		const matched = await db
			.select()
			.from(sitesTable)
			.where(
				and(
					eq(sitesTable.user_id, userContext.userId),
					or(eq(sitesTable.id, requestedSiteId), eq(sitesTable.tesla_site_id, requestedSiteId))
				)
			)
			.limit(1);
		if (matched[0]) {
			return matched[0];
		}
	}

	return getOrCreateDefaultSite(db, {
		id: userContext.userId,
		email: userContext.email,
		name: userContext.name
	});
}

/**
 * Resolves the site_id key used by utility_bills and system_financial_settings
 * (`tesla_site_id` is canonical when present on legacy/bill routes, falling back to `site.id`).
 */
export async function resolveBillSiteId(db: AppDb, site: Site): Promise<string> {
	const candidates = [site.tesla_site_id, site.id].filter((v): v is string => Boolean(v));
	if (candidates.length <= 1) {
		return site.tesla_site_id || site.id;
	}

	for (const candidate of candidates) {
		const [billHit, settingsHit] = await Promise.all([
			db
				.select({ id: utilityBillsTable.id })
				.from(utilityBillsTable)
				.where(eq(utilityBillsTable.site_id, candidate))
				.limit(1),
			db
				.select({ id: systemFinancialSettingsTable.id })
				.from(systemFinancialSettingsTable)
				.where(eq(systemFinancialSettingsTable.site_id, candidate))
				.limit(1)
		]);
		if (billHit.length > 0 || settingsHit.length > 0) {
			return candidate;
		}
	}

	return site.tesla_site_id || site.id;
}

export async function runGetSiteOverview(
	db: AppDb,
	site: Site,
	userContext: EnergyAgentUserContext,
	now: Date = new Date(),
	prefetched?: {
		billSiteId?: string;
		comparison30d?: UnifiedComparisonResult;
	}
): Promise<SiteOverviewData> {
	const billSiteId = prefetched?.billSiteId ?? (await resolveBillSiteId(db, site));

	const [
		connections,
		teslaStats,
		enphaseStats,
		utilityStats,
		ecobeeStats,
		billStats,
		recentComparison
	] = await Promise.all([
		db
			.select()
			.from(providerConnectionsTable)
			.where(eq(providerConnectionsTable.user_id, userContext.userId)),
		site.tesla_site_id
			? db
					.select({
						count: sql<number>`COUNT(*)`,
						minTs: sql<string | null>`MIN(${energyTable.timestamp})`,
						maxTs: sql<string | null>`MAX(${energyTable.timestamp})`
					})
					.from(energyTable)
					.where(eq(energyTable.site_id, site.tesla_site_id))
			: Promise.resolve([{ count: 0, minTs: null, maxTs: null }]),
		site.enphase_system_id
			? db
					.select({
						count: sql<number>`COUNT(*)`,
						minDate: sql<string | null>`MIN(${enphaseEnergyTable.date})`,
						maxDate: sql<string | null>`MAX(${enphaseEnergyTable.date})`
					})
					.from(enphaseEnergyTable)
					.where(eq(enphaseEnergyTable.system_id, site.enphase_system_id))
			: Promise.resolve([{ count: 0, minDate: null, maxDate: null }]),
		site.utilityapi_meter_uid
			? db
					.select({
						count: sql<number>`COUNT(*)`,
						minStart: sql<string | null>`MIN(${utilityapiIntervalsTable.start})`,
						maxStart: sql<string | null>`MAX(${utilityapiIntervalsTable.start})`
					})
					.from(utilityapiIntervalsTable)
					.where(
						and(
							eq(utilityapiIntervalsTable.meter_uid, site.utilityapi_meter_uid),
							or(
								eq(utilityapiIntervalsTable.site_id, site.id),
								isNull(utilityapiIntervalsTable.site_id)
							)
						)
					)
			: Promise.resolve([{ count: 0, minStart: null, maxStart: null }]),
		site.ecobee_thermostat_id
			? db
					.select({
						count: sql<number>`COUNT(*)`,
						minTs: sql<string | null>`MIN(${ecobeeRuntimeIntervalsTable.timestamp})`,
						maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})`
					})
					.from(ecobeeRuntimeIntervalsTable)
					.where(
						and(
							eq(ecobeeRuntimeIntervalsTable.thermostat_id, site.ecobee_thermostat_id),
							eq(ecobeeRuntimeIntervalsTable.site_id, site.id)
						)
					)
			: db
					.select({
						count: sql<number>`COUNT(*)`,
						minTs: sql<string | null>`MIN(${ecobeeRuntimeIntervalsTable.timestamp})`,
						maxTs: sql<string | null>`MAX(${ecobeeRuntimeIntervalsTable.timestamp})`
					})
					.from(ecobeeRuntimeIntervalsTable)
					.where(eq(ecobeeRuntimeIntervalsTable.site_id, site.id)),
		db
			.select({
				count: sql<number>`COUNT(*)`,
				minStart: sql<string | null>`MIN(${utilityBillsTable.start_date})`,
				maxEnd: sql<string | null>`MAX(${utilityBillsTable.end_date})`
			})
			.from(utilityBillsTable)
			.where(
				and(
					eq(utilityBillsTable.site_id, billSiteId),
					or(
						eq(utilityBillsTable.user_email, userContext.email),
						sql`${utilityBillsTable.user_email} IS NULL`
					)
				)
			),
		prefetched?.comparison30d
			? Promise.resolve(prefetched.comparison30d)
			: getUnifiedComparison(db, { site, range: '30d', now })
	]);

	const connByProvider = new Map(connections.map((c) => [c.provider, c]));
	const teslaCount = Number(teslaStats[0]?.count ?? 0);
	const enphaseCount = Number(enphaseStats[0]?.count ?? 0);
	const utilityCount = Number(utilityStats[0]?.count ?? 0);
	const ecobeeCount = Number(ecobeeStats[0]?.count ?? 0);

	const latestDaySnapshot =
		recentComparison.daily.length > 0
			? recentComparison.daily[recentComparison.daily.length - 1]
			: null;

	return {
		site: {
			id: site.id,
			name: site.name,
			timezone: site.timezone || 'America/Detroit',
			utilityName: site.utility_name ?? null,
			teslaSiteId: site.tesla_site_id ?? null,
			enphaseSystemId: site.enphase_system_id ?? null,
			utilityapiMeterUid: site.utilityapi_meter_uid ?? null,
			ecobeeThermostatId: site.ecobee_thermostat_id ?? null
		},
		providers: {
			tesla: {
				connected: Boolean(connByProvider.get('tesla') || site.tesla_site_id || teslaCount > 0),
				externalAccountId:
					connByProvider.get('tesla')?.external_account_id ?? site.tesla_site_id ?? null,
				lastSyncAt: connByProvider.get('tesla')?.last_sync_at ?? null
			},
			enphase: {
				connected: Boolean(
					connByProvider.get('enphase') || site.enphase_system_id || enphaseCount > 0
				),
				externalAccountId:
					connByProvider.get('enphase')?.external_account_id ?? site.enphase_system_id ?? null,
				lastSyncAt: connByProvider.get('enphase')?.last_sync_at ?? null
			},
			utilityapi: {
				connected: Boolean(
					connByProvider.get('utilityapi') || site.utilityapi_meter_uid || utilityCount > 0
				),
				externalAccountId:
					connByProvider.get('utilityapi')?.external_account_id ??
					site.utilityapi_meter_uid ??
					null,
				lastSyncAt: connByProvider.get('utilityapi')?.last_sync_at ?? null
			},
			ecobee: {
				connected: Boolean(
					connByProvider.get('ecobee') || site.ecobee_thermostat_id || ecobeeCount > 0
				),
				externalAccountId:
					connByProvider.get('ecobee')?.external_account_id ?? site.ecobee_thermostat_id ?? null,
				lastSyncAt: connByProvider.get('ecobee')?.last_sync_at ?? null
			}
		},
		dateRanges: {
			tesla: {
				count: teslaCount,
				minTimestamp: teslaStats[0]?.minTs ?? null,
				maxTimestamp: teslaStats[0]?.maxTs ?? null
			},
			enphase: {
				count: enphaseCount,
				minDate: enphaseStats[0]?.minDate ?? null,
				maxDate: enphaseStats[0]?.maxDate ?? null
			},
			utilityapi: {
				count: utilityCount,
				minStart: utilityStats[0]?.minStart ?? null,
				maxStart: utilityStats[0]?.maxStart ?? null
			},
			ecobee: {
				count: ecobeeCount,
				minTimestamp: ecobeeStats[0]?.minTs ?? null,
				maxTimestamp: ecobeeStats[0]?.maxTs ?? null
			},
			bills: {
				count: Number(billStats[0]?.count ?? 0),
				earliestStart: billStats[0]?.minStart ?? null,
				latestEnd: billStats[0]?.maxEnd ?? null
			}
		},
		latestDaySnapshot
	};
}

export async function runCompareEnergySources(
	db: AppDb,
	site: Site,
	args: Record<string, unknown>,
	now: Date = new Date()
) {
	const timeZone = site.timezone || 'America/Detroit';
	const todayStr = formatDateInTimeZone(now, timeZone);
	const validRanges = new Set<ComparisonRange>(['7d', '30d', '90d', 'year', 'custom']);
	const rawStartDate = sanitizeDateArg(args.startDate);
	const rawEndDate = sanitizeDateArg(args.endDate);
	let range: ComparisonRange =
		typeof args.range === 'string' && validRanges.has(args.range as ComparisonRange)
			? (args.range as ComparisonRange)
			: args.range === 'all'
				? 'year'
				: '30d';
	let startDate = rawStartDate;
	let endDate = rawEndDate;
	if (startDate || range === 'custom') {
		range = 'custom';
		const clamped = clampDateSpan(startDate, endDate, todayStr, 29);
		startDate = clamped.startDate;
		endDate = clamped.endDate;
	}

	const comparison: UnifiedComparisonResult = await getUnifiedComparison(db, {
		site,
		range,
		startDate,
		endDate,
		now
	});

	const topSolarDiscrepancyDays = [...comparison.daily]
		.filter((d) => d.solarDeltaKwh !== null)
		.sort((a, b) => Math.abs(b.solarDeltaKwh ?? 0) - Math.abs(a.solarDeltaKwh ?? 0))
		.slice(0, 5)
		.map((d) => ({
			date: d.date,
			enphaseSolarKwh: d.enphaseSolarKwh,
			teslaSolarKwh: d.teslaSolarKwh,
			solarDeltaKwh: d.solarDeltaKwh,
			solarPctDiff: d.solarPctDiff
		}));

	const topGridImportDiscrepancyDays = [...comparison.daily]
		.filter((d) => d.gridImportDeltaKwh !== null)
		.sort((a, b) => Math.abs(b.gridImportDeltaKwh ?? 0) - Math.abs(a.gridImportDeltaKwh ?? 0))
		.slice(0, 5)
		.map((d) => ({
			date: d.date,
			utilityFwdKwh: d.utilityFwdKwh,
			teslaGridImportKwh: d.teslaGridImportKwh,
			gridImportDeltaKwh: d.gridImportDeltaKwh,
			gridImportPctDiff: d.gridImportPctDiff
		}));

	const topHomeLoadDays = [...comparison.daily]
		.filter((d) => d.homeLoadSource !== 'none')
		.sort((a, b) => b.homeLoadKwh - a.homeLoadKwh)
		.slice(0, 5)
		.map((d) => ({
			date: d.date,
			homeLoadKwh: d.homeLoadKwh,
			ecobeeHvacKwh: d.ecobeeHvacKwh,
			hvacSharePct: d.hvacSharePct,
			avgOutdoorTempF: d.avgOutdoorTempF
		}));

	return {
		range: comparison.range,
		startDate: comparison.startDate,
		endDate: comparison.endDate,
		timezone: comparison.timezone,
		summary: comparison.summary,
		outliers: {
			topSolarDiscrepancyDays,
			topGridImportDiscrepancyDays,
			topHomeLoadDays
		}
	};
}

export async function runGetHvacInsights(
	db: AppDb,
	site: Site,
	args: Record<string, unknown>,
	now: Date = new Date()
): Promise<HvacInsightsData> {
	const timeZone = site.timezone || 'America/Detroit';
	const todayStr = formatDateInTimeZone(now, timeZone);
	const { startDate, endDate } = clampDateSpan(
		sanitizeDateArg(args.startDate),
		sanitizeDateArg(args.endDate),
		todayStr,
		29
	);

	const sqlStart = `${shiftDateDays(startDate, -1)}T00:00:00`;
	const sqlEnd = `${shiftDateDays(endDate, 1)}T23:59:59Z`;

	const scopeCond = site.ecobee_thermostat_id
		? and(
				eq(ecobeeRuntimeIntervalsTable.thermostat_id, site.ecobee_thermostat_id),
				eq(ecobeeRuntimeIntervalsTable.site_id, site.id)
			)
		: eq(ecobeeRuntimeIntervalsTable.site_id, site.id);

	const [rows, profileRows] = await Promise.all([
		db
			.select()
			.from(ecobeeRuntimeIntervalsTable)
			.where(
				and(
					scopeCond,
					gte(ecobeeRuntimeIntervalsTable.timestamp, sqlStart),
					lte(ecobeeRuntimeIntervalsTable.timestamp, sqlEnd)
				)
			),
		db
			.select()
			.from(hvacEquipmentProfilesTable)
			.where(eq(hvacEquipmentProfilesTable.site_id, site.id))
			.limit(1)
	]);

	let cool1Sec = 0;
	let cool2Sec = 0;
	let heat1Sec = 0;
	let heat2Sec = 0;
	let auxSec = 0;
	let fanSec = 0;
	let estKwh = 0;
	let intervalCount = 0;
	const days = new Set<string>();

	let outMin: number | null = null;
	let outMax: number | null = null;
	let outSum = 0;
	let outCount = 0;

	let inMin: number | null = null;
	let inMax: number | null = null;
	let inSum = 0;
	let inCount = 0;

	for (const row of rows) {
		const localDate = toSiteLocalDate(row.timestamp, timeZone);
		if (!localDate || localDate < startDate || localDate > endDate) continue;

		intervalCount += 1;
		days.add(localDate);
		const effCool1 = Math.min(row.comp_cool_1_sec, Math.max(0, 300 - row.comp_cool_2_sec));
		const effHeat1 = Math.min(row.comp_heat_1_sec, Math.max(0, 300 - row.comp_heat_2_sec));
		cool1Sec += effCool1;
		cool2Sec += row.comp_cool_2_sec;
		heat1Sec += effHeat1;
		heat2Sec += row.comp_heat_2_sec;
		auxSec += row.aux_heat_1_sec;
		fanSec += row.fan_sec;
		estKwh += row.estimated_kwh ?? 0;

		if (row.outdoor_temp_f !== null && row.outdoor_temp_f !== undefined) {
			outMin = outMin === null ? row.outdoor_temp_f : Math.min(outMin, row.outdoor_temp_f);
			outMax = outMax === null ? row.outdoor_temp_f : Math.max(outMax, row.outdoor_temp_f);
			outSum += row.outdoor_temp_f;
			outCount += 1;
		}
		if (row.indoor_temp_f !== null && row.indoor_temp_f !== undefined) {
			inMin = inMin === null ? row.indoor_temp_f : Math.min(inMin, row.indoor_temp_f);
			inMax = inMax === null ? row.indoor_temp_f : Math.max(inMax, row.indoor_temp_f);
			inSum += row.indoor_temp_f;
			inCount += 1;
		}
	}

	const profile = profileRows[0];

	return {
		startDate,
		endDate,
		timezone: timeZone,
		intervalCount,
		daysCovered: days.size,
		coolingStage1Hours: round2(cool1Sec / 3600),
		coolingStage2Hours: round2(cool2Sec / 3600),
		totalCoolingHours: round2((cool1Sec + cool2Sec) / 3600),
		heatingStage1Hours: round2(heat1Sec / 3600),
		heatingStage2Hours: round2(heat2Sec / 3600),
		auxHeatHours: round2(auxSec / 3600),
		totalHeatingHours: round2((heat1Sec + heat2Sec + auxSec) / 3600),
		fanHours: round2(fanSec / 3600),
		estimatedHvacKwh: round2(estKwh),
		outdoorTempMinF: outMin !== null ? round1(outMin) : null,
		outdoorTempMaxF: outMax !== null ? round1(outMax) : null,
		outdoorTempAvgF: outCount > 0 ? round1(outSum / outCount) : null,
		indoorTempMinF: inMin !== null ? round1(inMin) : null,
		indoorTempMaxF: inMax !== null ? round1(inMax) : null,
		indoorTempAvgF: inCount > 0 ? round1(inSum / inCount) : null,
		equipmentProfile: {
			coolStage1Kw: profile?.cool_stage1_kw ?? 3.5,
			coolStage2Kw: profile?.cool_stage2_kw ?? 4.5,
			heatStage1Kw: profile?.heat_stage1_kw ?? 3.0,
			heatStage2Kw: profile?.heat_stage2_kw ?? 4.0,
			auxIsGas: (profile?.aux_is_gas ?? 1) === 1,
			auxElectricKw: profile?.aux_electric_kw ?? 0,
			fanKw: profile?.fan_kw ?? 0.4,
			configured: Boolean(profile)
		}
	};
}

export async function runGetBillsAndPayback(
	db: AppDb,
	site: Site,
	userContext: EnergyAgentUserContext,
	args: Record<string, unknown>,
	prefetchedBillSiteId?: string
): Promise<BillsAndPaybackData> {
	const limit = clampNumber(args.limit, 1, 12, 6);
	const startDate = sanitizeDateArg(args.startDate);
	const endDate = sanitizeDateArg(args.endDate);
	const billSiteId = prefetchedBillSiteId ?? (await resolveBillSiteId(db, site));

	const billScope = [
		eq(utilityBillsTable.site_id, billSiteId),
		or(
			eq(utilityBillsTable.user_email, userContext.email),
			sql`${utilityBillsTable.user_email} IS NULL`
		)
	];
	if (startDate && endDate) {
		billScope.push(
			lte(utilityBillsTable.start_date, endDate),
			gte(utilityBillsTable.end_date, startDate)
		);
	} else if (startDate) {
		billScope.push(gte(utilityBillsTable.end_date, startDate));
	} else if (endDate) {
		billScope.push(lte(utilityBillsTable.start_date, endDate));
	}

	const [payback, bills] = await Promise.all([
		getPaybackSummary(db, billSiteId, userContext.email),
		db
			.select()
			.from(utilityBillsTable)
			.where(and(...billScope))
			.orderBy(desc(utilityBillsTable.start_date))
			.limit(limit)
	]);

	const reconciliations = await Promise.all(
		bills.map((bill) =>
			reconcileBillPeriodMeters(db, bill, {
				siteId: billSiteId,
				enphaseSystemId: site.enphase_system_id,
				utilityapiMeterUid: site.utilityapi_meter_uid,
				timezone: site.timezone || 'America/Detroit'
			})
		)
	);

	return {
		billSiteId,
		payback,
		recentBills: bills.map((bill, idx) => {
			const rec = reconciliations[idx];
			return {
				id: bill.id,
				startDate: bill.start_date,
				endDate: bill.end_date,
				season: bill.season,
				totalElectricBilled: round2(bill.total_electric_billed ?? 0),
				billedImportKwh: rec?.billed.importKwh ?? bill.interval_usage_kwh ?? null,
				billedExportKwh: rec?.billed.exportKwh ?? bill.generated_usage_kwh ?? null,
				avoidedCost: round2(bill.calculated_avoided_cost ?? 0),
				exportCredit: round2(bill.calculated_export_credit ?? 0),
				netSavings: round2(bill.calculated_net_savings ?? 0),
				counterfactualBill: round2(bill.counterfactual_bill ?? 0),
				reconciliationStatus: rec?.status ?? 'incomplete',
				batteryPeakArbitrageKwh: rec?.tesla.batteryPeakArbitrageKwh ?? 0,
				batteryPeakArbitrageSavings: rec?.tesla.batteryPeakArbitrageSavings ?? 0,
				discrepancies: rec?.discrepancies ?? []
			};
		})
	};
}

function getMetricValue(day: UnifiedDailyComparison, metric: TopEnergyMetric): number {
	switch (metric) {
		case 'solar_produced':
			return day.hasEnphase ? day.enphaseSolarKwh : day.teslaSolarKwh;
		case 'grid_imported':
			return day.hasUtilityApi ? day.utilityFwdKwh : day.teslaGridImportKwh;
		case 'grid_exported':
			return day.hasUtilityApi ? day.utilityRevKwh : day.teslaGridExportKwh;
		case 'home_load':
			return day.homeLoadKwh;
		case 'hvac_kwh':
			return day.ecobeeHvacKwh;
	}
}

export async function runFindTopEnergyDays(
	db: AppDb,
	site: Site,
	args: Record<string, unknown>,
	now: Date = new Date()
) {
	const validMetrics = new Set<TopEnergyMetric>([
		'solar_produced',
		'grid_imported',
		'grid_exported',
		'home_load',
		'hvac_kwh'
	]);
	const metric: TopEnergyMetric =
		typeof args.metric === 'string' && validMetrics.has(args.metric as TopEnergyMetric)
			? (args.metric as TopEnergyMetric)
			: 'solar_produced';
	const timeZone = site.timezone || 'America/Detroit';
	const todayStr = formatDateInTimeZone(now, timeZone);
	const rawStartDate = sanitizeDateArg(args.startDate);
	const rawEndDate = sanitizeDateArg(args.endDate);
	const clampedRange = rawStartDate ? clampDateSpan(rawStartDate, rawEndDate, todayStr, 365) : null;
	const limit = clampNumber(args.limit, 1, 25, 5);
	const rawMinKwh = args.minKwh;
	const minKwh =
		typeof rawMinKwh === 'number' && Number.isFinite(rawMinKwh)
			? rawMinKwh
			: typeof rawMinKwh === 'string' && Number.isFinite(Number(rawMinKwh)) && rawMinKwh !== ''
				? Number(rawMinKwh)
				: undefined;

	const comparison = await getUnifiedComparison(db, {
		site,
		range: clampedRange ? 'custom' : 'year',
		startDate: clampedRange?.startDate,
		endDate: clampedRange?.endDate,
		now
	});

	const filtered = comparison.daily
		.map((day) => ({
			day,
			valueKwh: round2(getMetricValue(day, metric))
		}))
		.filter((entry) => (minKwh !== undefined ? entry.valueKwh >= minKwh : entry.valueKwh > 0))
		.sort((a, b) => b.valueKwh - a.valueKwh);

	return {
		metric,
		startDate: comparison.startDate,
		endDate: comparison.endDate,
		minKwh: minKwh ?? null,
		matchingDayCount: filtered.length,
		days: filtered.slice(0, limit).map(({ day, valueKwh }) => ({
			date: day.date,
			valueKwh,
			enphaseSolarKwh: day.enphaseSolarKwh,
			teslaSolarKwh: day.teslaSolarKwh,
			utilityFwdKwh: day.utilityFwdKwh,
			teslaGridImportKwh: day.teslaGridImportKwh,
			utilityRevKwh: day.utilityRevKwh,
			teslaGridExportKwh: day.teslaGridExportKwh,
			homeLoadKwh: day.homeLoadKwh,
			ecobeeHvacKwh: day.ecobeeHvacKwh,
			avgOutdoorTempF: day.avgOutdoorTempF
		}))
	};
}

export async function executeEnergyTool(
	toolName: EnergyToolName,
	args: Record<string, unknown>,
	context: { db: AppDb; site: Site; userContext: EnergyAgentUserContext; now: Date }
): Promise<unknown> {
	switch (toolName) {
		case 'getSiteOverview':
			return runGetSiteOverview(context.db, context.site, context.userContext, context.now);
		case 'compareEnergySources':
			return runCompareEnergySources(context.db, context.site, args, context.now);
		case 'getHvacInsights':
			return runGetHvacInsights(context.db, context.site, args, context.now);
		case 'getBillsAndPayback':
			return runGetBillsAndPayback(context.db, context.site, context.userContext, args);
		case 'findTopEnergyDays':
			return runFindTopEnergyDays(context.db, context.site, args, context.now);
	}
}

function isValidToolName(name: string): name is EnergyToolName {
	return (
		name === 'getSiteOverview' ||
		name === 'compareEnergySources' ||
		name === 'getHvacInsights' ||
		name === 'getBillsAndPayback' ||
		name === 'findTopEnergyDays'
	);
}

function selectHeuristicTools(
	question: string
): Array<{ name: EnergyToolName; args: Record<string, unknown> }> {
	const q = question.toLowerCase();
	const plan: Array<{ name: EnergyToolName; args: Record<string, unknown> }> = [
		{ name: 'getSiteOverview', args: {} }
	];

	const monthMap: Record<string, number> = {
		january: 1,
		february: 2,
		march: 3,
		april: 4,
		may: 5,
		june: 6,
		july: 7,
		august: 8,
		september: 9,
		october: 10,
		november: 11,
		december: 12
	};
	const namedMonthYears = new Set<string>();
	for (const match of q.matchAll(
		/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(20\d{2})(?:\s+(?:and|to|-)\s+(20\d{2}))?/g
	)) {
		namedMonthYears.add(`${match[2]}-${String(monthMap[match[1]]).padStart(2, '0')}`);
		if (match[3]) {
			namedMonthYears.add(`${match[3]}-${String(monthMap[match[1]]).padStart(2, '0')}`);
		}
	}

	if (
		/compare|enphase|tesla|utility|consumers|meter|solar|grid|export|import|load|30 day|7 day|90 day|last month|week|year/.test(
			q
		)
	) {
		if (namedMonthYears.size > 0) {
			for (const yearMonth of namedMonthYears) {
				const [year, month] = yearMonth.split('-').map(Number);
				const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
				plan.push({
					name: 'compareEnergySources',
					args: {
						range: 'custom',
						startDate: `${yearMonth}-01`,
						endDate: `${yearMonth}-${String(lastDay).padStart(2, '0')}`
					}
				});
			}
		} else {
			const range: ComparisonRange = /90|quarter/.test(q)
				? '90d'
				: /year|annual|ytd/.test(q)
					? 'year'
					: /7 day|week/.test(q)
						? '7d'
						: /all time|ever/.test(q)
							? 'all'
							: '30d';
			plan.push({ name: 'compareEnergySources', args: { range } });
		}
	}

	if (/hvac|ecobee|ac\b|air conditioning|cool|heat|furnace|thermostat|temp/.test(q)) {
		if (namedMonthYears.size > 0) {
			for (const yearMonth of namedMonthYears) {
				const [year, month] = yearMonth.split('-').map(Number);
				const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
				plan.push({
					name: 'getHvacInsights',
					args: {
						startDate: `${yearMonth}-01`,
						endDate: `${yearMonth}-${String(lastDay).padStart(2, '0')}`
					}
				});
			}
		} else {
			plan.push({ name: 'getHvacInsights', args: {} });
		}
	}

	if (
		/bill|payback|roi|break[- ]?even|saving|credit|tou|peak|arbitrage|discrepanc|reconcil|cost|\$/.test(
			q
		)
	) {
		if (namedMonthYears.size > 0) {
			for (const yearMonth of namedMonthYears) {
				const [year, month] = yearMonth.split('-').map(Number);
				const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
				plan.push({
					name: 'getBillsAndPayback',
					args: {
						limit: 12,
						startDate: `${yearMonth}-01`,
						endDate: `${yearMonth}-${String(lastDay).padStart(2, '0')}`
					}
				});
			}
		} else {
			plan.push({ name: 'getBillsAndPayback', args: { limit: 6 } });
		}
	}

	if (/top|highest|most|best|worst|more than|above|exceed|peak day|which day/.test(q)) {
		const metric: TopEnergyMetric = /export/.test(q)
			? 'grid_exported'
			: /import/.test(q)
				? 'grid_imported'
				: /hvac|ac|heat/.test(q)
					? 'hvac_kwh'
					: /load|usage|consum/.test(q)
						? 'home_load'
						: 'solar_produced';
		plan.push({ name: 'findTopEnergyDays', args: { metric, limit: 5 } });
	}

	if (plan.length === 1) {
		plan.push({ name: 'compareEnergySources', args: { range: '30d' } });
		plan.push({ name: 'getBillsAndPayback', args: { limit: 4 } });
	}

	return plan;
}

function extractWorkersAiText(aiResponse: unknown): string {
	if (typeof aiResponse === 'string') return aiResponse;
	if (aiResponse && typeof aiResponse === 'object' && 'response' in aiResponse) {
		const inner = (aiResponse as { response: unknown }).response;
		if (typeof inner === 'string') return inner;
		if (inner && typeof inner === 'object') return JSON.stringify(inner);
	}
	return '';
}

function parseToolPlanFromWorkersAi(
	rawText: string
): Array<{ name: EnergyToolName; args: Record<string, unknown> }> {
	const cleaned = rawText
		.trim()
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/\s*```$/i, '')
		.trim();
	const start = cleaned.indexOf('{');
	const end = cleaned.lastIndexOf('}');
	if (start === -1 || end <= start) return [];

	try {
		const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
			tools?: Array<{ name?: unknown; args?: unknown }>;
		};
		if (!Array.isArray(parsed.tools)) return [];
		const result: Array<{ name: EnergyToolName; args: Record<string, unknown> }> = [];
		for (const item of parsed.tools) {
			if (item && typeof item.name === 'string' && isValidToolName(item.name)) {
				const args =
					item.args && typeof item.args === 'object' && !Array.isArray(item.args)
						? (item.args as Record<string, unknown>)
						: {};
				result.push({ name: item.name, args });
			}
		}
		return result;
	} catch {
		return [];
	}
}

async function runGeminiAgent(
	geminiApiKey: string,
	question: string,
	history: EnergyAgentHistoryMessage[],
	toolContext: { db: AppDb; site: Site; userContext: EnergyAgentUserContext; now: Date }
): Promise<AskEnergyAgentResult> {
	const ai = new GoogleGenAI({ apiKey: geminiApiKey });
	const systemInstruction = buildAgentSystemPrompt(toolContext.site);
	const toolsUsed = new Set<string>();
	const cachedResults = new Map<string, unknown>();

	const contents: Content[] = history.slice(-8).map((msg) => ({
		role: msg.role === 'assistant' ? 'model' : 'user',
		parts: [{ text: msg.content }]
	}));
	contents.push({
		role: 'user',
		parts: [{ text: question }]
	});

	for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
		const response = await ai.models.generateContent({
			model: GEMINI_MODEL,
			contents,
			config: {
				systemInstruction,
				tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
				thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
			}
		});

		const rawCalls = response.functionCalls;
		if (!rawCalls || rawCalls.length === 0) {
			const answer = response.text?.trim();
			if (!answer) {
				throw new Error('Gemini returned no answer after evaluating the request.');
			}
			return {
				answer,
				toolsUsed: Array.from(toolsUsed),
				provider: 'gemini'
			};
		}

		const calls = rawCalls.slice(0, 5);
		const candidateContent = response.candidates?.[0]?.content;
		const modelContent: Content = candidateContent
			? rawCalls.length <= 5
				? candidateContent
				: {
						...candidateContent,
						parts: (() => {
							let keptCalls = 0;
							return (candidateContent.parts ?? []).filter((part) => {
								if (!part.functionCall) return true;
								if (keptCalls < 5) {
									keptCalls++;
									return true;
								}
								return false;
							});
						})()
					}
			: {
					role: 'model',
					parts: calls.map((fc) => ({ functionCall: fc }))
				};
		contents.push(modelContent);

		const responseParts: Part[] = await Promise.all(
			calls.map(async (fc, index) => {
				const toolName = fc.name ?? '';
				const callId = fc.id ?? `${toolName || 'tool'}_${turn}_${index}`;
				if (!isValidToolName(toolName)) {
					return createPartFromFunctionResponse(callId, toolName || 'unknown', {
						error: `Unknown tool: ${toolName}`
					});
				}
				const args = (fc.args ?? {}) as Record<string, unknown>;
				const cacheKey = `${toolName}:${JSON.stringify(args)}`;
				toolsUsed.add(toolName);

				if (cachedResults.has(cacheKey)) {
					return createPartFromFunctionResponse(callId, toolName, {
						result: cachedResults.get(cacheKey)
					});
				}
				if (cachedResults.size >= MAX_GEMINI_UNIQUE_TOOL_EXECUTIONS) {
					return createPartFromFunctionResponse(callId, toolName, {
						error: 'Tool call budget reached for this question.'
					});
				}

				try {
					const rawResult = await executeEnergyTool(toolName, args, toolContext);
					const serialized = JSON.stringify(rawResult);
					const boundedResult =
						serialized.length > MAX_TOOL_RESULT_CHARS
							? {
									truncated: true,
									preview: serialized.slice(0, MAX_TOOL_RESULT_CHARS)
								}
							: rawResult;
					cachedResults.set(cacheKey, boundedResult);
					return createPartFromFunctionResponse(callId, toolName, { result: boundedResult });
				} catch (err: unknown) {
					logError('energy_agent_tool_failed', { toolName }, err);
					return createPartFromFunctionResponse(callId, toolName, {
						error: 'Tool execution failed'
					});
				}
			})
		);

		contents.push({
			role: 'user',
			parts: responseParts
		});
	}

	// Final synthesis turn without tools if MAX_TOOL_TURNS was reached
	contents.push({
		role: 'user',
		parts: [
			{
				text: 'Use the tool results already collected to answer the original question now. Do not request additional tools.'
			}
		]
	});
	const finalResponse = await ai.models.generateContent({
		model: GEMINI_MODEL,
		contents,
		config: {
			systemInstruction,
			thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
		}
	});

	const finalAnswer = finalResponse.text?.trim();
	if (!finalAnswer) {
		throw new Error('Gemini returned no final synthesis after tool calls.');
	}

	return {
		answer: finalAnswer,
		toolsUsed: Array.from(toolsUsed),
		provider: 'gemini'
	};
}

async function runWorkersAiAgent(
	aiBinding: Ai,
	question: string,
	history: EnergyAgentHistoryMessage[],
	toolContext: { db: AppDb; site: Site; userContext: EnergyAgentUserContext; now: Date }
): Promise<AskEnergyAgentResult> {
	const model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast' as Parameters<Ai['run']>[0];
	const plannerPrompt = `Select which read-only tools to run to answer the user's energy question.
Available tools:
- getSiteOverview()
- compareEnergySources({ "range": "7d"|"30d"|"90d"|"year"|"all"|"custom", "startDate"?: "YYYY-MM-DD", "endDate"?: "YYYY-MM-DD" })
- getHvacInsights({ "startDate"?: "YYYY-MM-DD", "endDate"?: "YYYY-MM-DD" })
- getBillsAndPayback({ "limit"?: number })
- findTopEnergyDays({ "metric": "solar_produced"|"grid_imported"|"grid_exported"|"home_load"|"hvac_kwh", "startDate"?: "YYYY-MM-DD", "endDate"?: "YYYY-MM-DD", "minKwh"?: number, "limit"?: number })

Return ONLY valid JSON: {"tools":[{"name":"...","args":{...}}]}`;

	let selectedTools: Array<{ name: EnergyToolName; args: Record<string, unknown> }> = [];
	try {
		const planResp = await aiBinding.run(model, {
			messages: [
				{ role: 'system', content: plannerPrompt },
				{ role: 'user', content: question }
			],
			temperature: 0,
			max_tokens: 400
		} as Record<string, unknown>);
		selectedTools = parseToolPlanFromWorkersAi(extractWorkersAiText(planResp));
	} catch {
		// Fall back to deterministic tool selection below
	}

	if (selectedTools.length === 0) {
		selectedTools = selectHeuristicTools(question);
	} else if (!selectedTools.some((t) => t.name === 'getSiteOverview')) {
		selectedTools.unshift({ name: 'getSiteOverview', args: {} });
	}

	const uniqueTools = selectedTools.slice(0, 5);
	const seenCounts = new Map<string, number>();
	const plannedTools = uniqueTools.map((item, index) => {
		const count = seenCounts.get(item.name) ?? 0;
		seenCounts.set(item.name, count + 1);
		const key = count === 0 ? item.name : `${item.name}_${index}`;
		return { ...item, key };
	});
	const toolsUsed = Array.from(new Set(plannedTools.map((t) => t.name)));
	const toolResults: Record<string, unknown> = {};

	await Promise.all(
		plannedTools.map(async (item) => {
			try {
				toolResults[item.key] = await executeEnergyTool(item.name, item.args, toolContext);
			} catch (err: unknown) {
				logError('energy_agent_workers_tool_failed', { toolName: item.name }, err);
				toolResults[item.key] = {
					error: 'Tool execution failed'
				};
			}
		})
	);

	const rawContextJson = JSON.stringify(toolResults);
	const MAX_CONTEXT_CHARS = 24000;
	const contextJson =
		rawContextJson.length > MAX_CONTEXT_CHARS
			? `${rawContextJson.slice(0, MAX_CONTEXT_CHARS)}\n... [truncated ${rawContextJson.length - MAX_CONTEXT_CHARS} chars]`
			: rawContextJson;
	const systemPrompt = buildAgentSystemPrompt(toolContext.site);
	const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
		{ role: 'system', content: systemPrompt },
		...history.slice(-6).map((m) => ({
			role: m.role,
			content: m.content.slice(0, 2000)
		})),
		{
			role: 'user',
			content: `Site Telemetry Context (JSON):\n${contextJson}\n\nQuestion: ${question}`
		}
	];

	const answerResp = await aiBinding.run(model, {
		messages,
		temperature: 0.2,
		max_tokens: 1024
	} as Record<string, unknown>);

	const answer = extractWorkersAiText(answerResp).trim();
	if (!answer) {
		throw new Error('Workers AI returned an empty response.');
	}

	return {
		answer,
		toolsUsed,
		provider: 'workers_ai'
	};
}

/**
 * Answers natural-language energy questions over the user's strictly scoped D1 telemetry.
 * Uses Google Gemini (`gemini-4-hydrogen`) with multi-step function calling when `geminiApiKey`
 * is provided, and falls back to Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
 */
export async function askEnergyAgent(
	db: AppDb,
	userContext: EnergyAgentUserContext,
	question: string,
	history: EnergyAgentHistoryMessage[] = [],
	options: AskEnergyAgentOptions = {}
): Promise<AskEnergyAgentResult> {
	const trimmedQuestion = question.trim();
	if (!trimmedQuestion) {
		throw new Error('Question cannot be empty.');
	}
	if (trimmedQuestion.length > 4000) {
		throw new Error('Question must be 4000 characters or fewer.');
	}

	const now = options.now ?? new Date();
	const site = await resolveUserSite(db, userContext);
	const toolContext = { db, site, userContext, now };

	const sanitizedHistory = history
		.filter(
			(m): m is EnergyAgentHistoryMessage =>
				Boolean(m) &&
				(m.role === 'user' || m.role === 'assistant') &&
				typeof m.content === 'string' &&
				m.content.trim().length > 0
		)
		.slice(-10)
		.map((m) => ({ role: m.role, content: m.content.trim().slice(0, 2000) }));

	const geminiApiKey = options.geminiApiKey?.trim();
	if (geminiApiKey) {
		try {
			return await runGeminiAgent(geminiApiKey, trimmedQuestion, sanitizedHistory, toolContext);
		} catch (geminiError: unknown) {
			if (!options.aiBinding) {
				logError('energy_agent_gemini_failed', undefined, geminiError);
				throw new Error('AI Energy Agent failed to answer the question.');
			}
			try {
				return await runWorkersAiAgent(
					options.aiBinding,
					trimmedQuestion,
					sanitizedHistory,
					toolContext
				);
			} catch (workersError: unknown) {
				logError('energy_agent_gemini_primary_failed', undefined, geminiError);
				logError('energy_agent_workers_fallback_failed', undefined, workersError);
				throw new Error('AI Energy Agent failed across both Gemini and Workers AI.');
			}
		}
	}

	if (options.aiBinding) {
		return runWorkersAiAgent(options.aiBinding, trimmedQuestion, sanitizedHistory, toolContext);
	}

	throw new Error(
		'AI Energy Agent unavailable: neither GEMINI_API_KEY nor Workers AI binding is configured.'
	);
}
