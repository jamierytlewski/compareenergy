import { and, eq, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { extractOutflowSummaryFromText } from './billParser';
import { toSiteLocalDate } from './server/timezone';
import {
	energyTable,
	enphaseEnergyTable,
	sitesTable,
	systemFinancialSettingsTable,
	utilityBillChargesTable,
	utilityBillsTable,
	utilityapiIntervalsTable,
	type UtilityBill,
	type UtilityBillCharge
} from '../db/schema';

export interface SavingsBreakdown {
	peakAvoidedCost: number;
	peakSelfConsumedKwh: number;
	offPeakAvoidedCost: number;
	offPeakSelfConsumedKwh: number;
	totalAvoidedCost: number;
	totalExportCredits: number;
	totalExportedKwh: number;
	totalNetSavings: number;
	counterfactualBill: number;
	actualBill: number;
}

export interface PaybackSummary {
	siteId: string;
	netSystemCost: number;
	installDate?: string;
	notes?: string;
	totalSavingsToDate: number;
	cumulativeAvoidedCost: number;
	cumulativeExportCredits: number;
	remainingBalance: number;
	percentPaidOff: number;
	billCount: number;
	summerBillCount: number;
	nonSummerBillCount: number;
	averageMonthlySavings: number;
	averageSummerMonthlySavings: number;
	averageNonSummerMonthlySavings: number;
	projectedAnnualSavings: number;
	projectedYearsToBreakEven?: number;
	estimatedBreakEvenDate?: string;
}

export interface MeterDiscrepancyFlag {
	code:
		| 'billed_vs_utilityapi_import'
		| 'billed_vs_tesla_import'
		| 'billed_vs_utilityapi_export'
		| 'billed_vs_tesla_export'
		| 'utilityapi_vs_tesla_import'
		| 'enphase_vs_tesla_solar';
	severity: 'info' | 'warning' | 'alert';
	title: string;
	message: string;
	deltaKwh: number;
	percentDiff: number;
}

export interface BillMeterReconciliation {
	billId: number;
	siteId: string;
	startDate: string;
	endDate: string;
	billed: {
		importKwh: number | null;
		exportKwh: number | null;
		totalBilled: number;
	};
	utilityApi: {
		hasData: boolean;
		intervalCount: number;
		fwdKwh: number;
		revKwh: number;
		netKwh: number;
	};
	tesla: {
		hasData: boolean;
		intervalCount: number;
		gridImportKwh: number;
		gridExportKwh: number;
		solarProductionKwh: number;
		batteryPeakDischargeKwh: number;
		batteryGridChargeKwh: number;
		batteryPeakArbitrageKwh: number;
		batteryPeakArbitrageSavings: number;
	};
	enphase: {
		hasData: boolean;
		dayCount: number;
		solarProductionKwh: number;
	};
	discrepancies: MeterDiscrepancyFlag[];
	status: 'matched' | 'warning' | 'alert' | 'incomplete';
}

export interface ReconcileBillOptions {
	siteId?: string;
	enphaseSystemId?: string | null;
	utilityapiMeterUid?: string | null;
	timezone?: string;
}

export interface PeakTimeWindow {
	startTime?: string | null;
	endTime?: string | null;
	daysOfWeek?: string | null;
}

const DEFAULT_TIMEZONE = 'America/Detroit';

function shiftIsoDate(dateStr: string, deltaDays: number): string {
	const parsed = new Date(`${dateStr}T12:00:00.000Z`);
	if (isNaN(parsed.getTime())) return dateStr;
	parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
	return parsed.toISOString().slice(0, 10);
}

function parseTimeToMinutes(timeStr: string | null | undefined, fallbackMinutes: number): number {
	if (!timeStr) return fallbackMinutes;
	const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
	if (!match) return fallbackMinutes;
	const h = parseInt(match[1], 10);
	const m = parseInt(match[2], 10);
	if (isNaN(h) || isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
	return h * 60 + m;
}

const TIMEZONE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
	const key = timezone.trim() || DEFAULT_TIMEZONE;
	const cached = TIMEZONE_FORMATTERS.get(key);
	if (cached) return cached;

	let formatter: Intl.DateTimeFormat;
	try {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: key,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			weekday: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		});
	} catch {
		const fallback = TIMEZONE_FORMATTERS.get('UTC');
		if (fallback) return fallback;
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: 'UTC',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			weekday: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		});
		TIMEZONE_FORMATTERS.set('UTC', formatter);
		return formatter;
	}

	TIMEZONE_FORMATTERS.set(key, formatter);
	return formatter;
}

function getLocalParts(timestamp: string, timezone = DEFAULT_TIMEZONE) {
	const date = new Date(timestamp);
	if (isNaN(date.getTime())) return null;

	const parts = getTimezoneFormatter(timezone).formatToParts(date);
	let year = 0;
	let month = 0;
	let day = 0;
	let weekday = '';
	let hour = 0;
	let minute = 0;
	for (const part of parts) {
		if (part.type === 'year') year = parseInt(part.value, 10) || 0;
		else if (part.type === 'month') month = parseInt(part.value, 10) || 0;
		else if (part.type === 'day') day = parseInt(part.value, 10) || 0;
		else if (part.type === 'weekday') weekday = part.value;
		else if (part.type === 'hour') hour = parseInt(part.value, 10) % 24;
		else if (part.type === 'minute') minute = parseInt(part.value, 10) || 0;
	}

	return { year, month, day, hour, minute, weekday };
}

/**
 * Standard US electric utility holidays (Memorial Day, Independence Day + observed,
 * Labor Day, Thanksgiving, Christmas, New Year's Day) treated as Off-Peak on weekday TOU tariffs.
 */
function isUtilityHoliday(month: number, day: number, weekday: string): boolean {
	// Memorial Day: last Monday of May
	if (month === 5 && weekday === 'Mon' && day >= 25 && day <= 31) return true;
	// Independence Day: July 4 (Fri July 3 when July 4 is Sat; Mon July 5 when July 4 is Sun)
	if (month === 7) {
		if (day === 4 && weekday !== 'Sat' && weekday !== 'Sun') return true;
		if (day === 3 && weekday === 'Fri') return true;
		if (day === 5 && weekday === 'Mon') return true;
	}
	// Labor Day: first Monday of September
	if (month === 9 && weekday === 'Mon' && day >= 1 && day <= 7) return true;
	// New Year's Day (with observed Fri Dec 31 / Mon Jan 2)
	if (month === 1 && day === 1 && weekday !== 'Sat' && weekday !== 'Sun') return true;
	if (month === 1 && day === 2 && weekday === 'Mon') return true;
	if (month === 12 && day === 31 && weekday === 'Fri') return true;
	// Thanksgiving: fourth Thursday of November
	if (month === 11 && weekday === 'Thu' && day >= 22 && day <= 28) return true;
	// Christmas Day (with observed Fri Dec 24 / Mon Dec 26)
	if (month === 12 && day === 25 && weekday !== 'Sat' && weekday !== 'Sun') return true;
	if (month === 12 && day === 24 && weekday === 'Fri') return true;
	if (month === 12 && day === 26 && weekday === 'Mon') return true;
	return false;
}

export function isPeakTime(
	timestamp: string,
	season: 'Summer' | 'Non-Summer',
	timezone = DEFAULT_TIMEZONE,
	peakWindow?: PeakTimeWindow
): boolean {
	const hasExplicitWindow = Boolean(peakWindow?.startTime && peakWindow?.endTime);
	if (season !== 'Summer' && !hasExplicitWindow) return false;

	const parts = getLocalParts(timestamp, timezone);
	if (!parts) return false;

	const daysOfWeek = peakWindow?.daysOfWeek?.toLowerCase() ?? 'mon-fri';
	const isValidDay =
		daysOfWeek === 'all'
			? true
			: parts.weekday !== 'Sat' &&
				parts.weekday !== 'Sun' &&
				!isUtilityHoliday(parts.month, parts.day, parts.weekday);

	const startMinutes = parseTimeToMinutes(peakWindow?.startTime, 14 * 60);
	const endMinutes = parseTimeToMinutes(peakWindow?.endTime, 19 * 60);
	const currentMinutes = parts.hour * 60 + parts.minute;
	const isPeakHour = currentMinutes >= startMinutes && currentMinutes < endMinutes;

	return isValidDay && isPeakHour;
}

function seasonForDate(date: string, fallback: string): 'Summer' | 'Non-Summer' {
	const month = Number.parseInt(date.slice(5, 7), 10);
	if (!Number.isFinite(month)) {
		return fallback === 'Non-Summer' ? 'Non-Summer' : 'Summer';
	}
	return month >= 6 && month <= 9 ? 'Summer' : 'Non-Summer';
}

function chargeAppliesOn(charge: UtilityBillCharge, date: string): boolean {
	return (
		(!charge.start_date || charge.start_date <= date) &&
		(!charge.end_date || charge.end_date >= date)
	);
}

function computeWeightedChargeRate(rows: UtilityBillCharge[]): number | undefined {
	const withRate = rows.filter((r) => r.rate != null && Number.isFinite(r.rate));
	if (withRate.length === 0) return undefined;
	if (withRate.length === 1) return withRate[0].rate ?? undefined;

	let weightedSum = 0;
	let kwhTotal = 0;
	for (const r of withRate) {
		const kwh = r.billed_kwh ?? 0;
		if (kwh > 0) {
			weightedSum += (r.rate ?? 0) * kwh;
			kwhTotal += kwh;
		}
	}
	if (kwhTotal > 0) {
		return weightedSum / kwhTotal;
	}
	return withRate.reduce((sum, r) => sum + (r.rate ?? 0), 0) / withRate.length;
}

function sumGroupedRatesByName(rows: UtilityBillCharge[]): number {
	const groups = new Map<string, UtilityBillCharge[]>();
	for (const row of rows) {
		if (row.rate == null || !Number.isFinite(row.rate)) continue;
		const key = row.charge_name.trim().toLowerCase();
		const list = groups.get(key);
		if (list) list.push(row);
		else groups.set(key, [row]);
	}
	let total = 0;
	for (const group of groups.values()) {
		total += computeWeightedChargeRate(group) ?? 0;
	}
	return total;
}

function resolveBillRates(
	bill: UtilityBill,
	charges: UtilityBillCharge[],
	date: string,
	timestamp: string,
	timezone: string
) {
	const applicableCharges = charges.filter((charge) => chargeAppliesOn(charge, date));
	const season = seasonForDate(date, bill.season);

	// Group same-named surcharges so mid-bill rate changes average by kWh instead of double-summing,
	// while preserving negative surcharge/refund rates.
	const surchargeRows = applicableCharges.filter(
		(c) => c.charge_category === 'surcharge' && c.rate != null && !c.is_credit
	);
	const volumetricSurchargesPerKwh = sumGroupedRatesByName(surchargeRows);

	const onPeakCharges = applicableCharges.filter(
		(c) => c.charge_category === 'energy' && !c.is_credit && !c.is_all_day && c.rate != null
	);
	const offPeakCharges = applicableCharges.filter(
		(c) => c.charge_category === 'energy' && !c.is_credit && c.is_all_day && c.rate != null
	);

	const activeCredits = applicableCharges.filter(
		(c) => (c.charge_category === 'credit' || c.is_credit === 1) && c.rate != null
	);
	const pscrCreditCharges = activeCredits.filter((c) =>
		/pscr|rider|surcharge/i.test(c.charge_name)
	);
	const creditBaseCharges = activeCredits.filter(
		(c) => !/pscr|rider|surcharge/i.test(c.charge_name)
	);
	const onPeakCreditCharges = creditBaseCharges.filter((c) => !c.is_all_day);
	const offPeakCreditCharges = creditBaseCharges.filter((c) => c.is_all_day);

	const defaultPeakRate = season === 'Summer' ? 0.151904 : 0.085252;
	const defaultOffPeakRate = season === 'Summer' ? 0.10397 : 0.085252;

	const parsedOnPeakRate = computeWeightedChargeRate(onPeakCharges);
	const parsedOffPeakRate = computeWeightedChargeRate(offPeakCharges);
	const parsedOnPeakCreditRate = computeWeightedChargeRate(onPeakCreditCharges);

	// Only activate Summer TOU peak pricing when the bill actually uses TOU (explicit on-peak line,
	// explicit Off-Peak energy line, or bare Summer bill with no energy line items).
	const hasExplicitOnPeak = onPeakCharges.length > 0 || onPeakCreditCharges.length > 0;
	const hasExplicitOffPeakLabel = offPeakCharges.some((c) => /off[- ]?peak/i.test(c.charge_name));
	const hasNoEnergyLines = onPeakCharges.length === 0 && offPeakCharges.length === 0;
	const isTouSchedule =
		hasExplicitOnPeak || (season === 'Summer' && (hasExplicitOffPeakLabel || hasNoEnergyLines));

	const offPeakBaseRate = parsedOffPeakRate ?? defaultOffPeakRate;
	const peakBaseRate = isTouSchedule
		? (parsedOnPeakRate ?? parsedOnPeakCreditRate ?? defaultPeakRate)
		: offPeakBaseRate;

	const effectivePeakRate = peakBaseRate + volumetricSurchargesPerKwh;
	const effectiveOffPeakRate = offPeakBaseRate + volumetricSurchargesPerKwh;

	const onPeakTemplate = onPeakCharges[0] ?? onPeakCreditCharges[0];
	const peakWindow: PeakTimeWindow | undefined = onPeakTemplate
		? {
				startTime: onPeakTemplate.start_time,
				endTime: onPeakTemplate.end_time,
				daysOfWeek: onPeakTemplate.days_of_week
			}
		: undefined;

	const isPeak = isTouSchedule ? isPeakTime(timestamp, season, timezone, peakWindow) : false;

	const creditPscrRate = sumGroupedRatesByName(pscrCreditCharges);
	const parsedOffPeakCreditRate = computeWeightedChargeRate(offPeakCreditCharges);
	const hasAllDayGenericCredit =
		offPeakCreditCharges.length > 0 &&
		!offPeakCreditCharges.every((c) => /off[- ]?peak/i.test(c.charge_name));

	let outflowCreditRate: number;
	if (isPeak) {
		if (parsedOnPeakCreditRate !== undefined) {
			outflowCreditRate = parsedOnPeakCreditRate + creditPscrRate;
		} else if (hasAllDayGenericCredit && parsedOffPeakCreditRate !== undefined) {
			outflowCreditRate = parsedOffPeakCreditRate + creditPscrRate;
		} else {
			outflowCreditRate = peakBaseRate + (pscrCreditCharges.length > 0 ? creditPscrRate : 0.01456);
		}
	} else {
		const baseCredit = parsedOffPeakCreditRate ?? computeWeightedChargeRate(creditBaseCharges);
		if (baseCredit !== undefined) {
			outflowCreditRate = baseCredit + creditPscrRate;
		} else {
			outflowCreditRate =
				offPeakBaseRate + (pscrCreditCharges.length > 0 ? creditPscrRate : 0.01456);
		}
	}

	return {
		effectivePeakRate,
		effectiveOffPeakRate,
		outflowCreditRate,
		peakWindow,
		season,
		isPeak
	};
}

function round1(val: number): number {
	return Math.round(val * 10) / 10;
}

function round2(val: number): number {
	return Math.round(val * 100) / 100;
}

function checkMeterDiscrepancy(params: {
	code: MeterDiscrepancyFlag['code'];
	title: string;
	sourceALabel: string;
	sourceAKwh: number;
	sourceBLabel: string;
	sourceBKwh: number;
}): MeterDiscrepancyFlag | null {
	const { code, title, sourceALabel, sourceAKwh, sourceBLabel, sourceBKwh } = params;
	const maxMagnitude = Math.max(Math.abs(sourceAKwh), Math.abs(sourceBKwh));
	if (maxMagnitude < 5) return null;

	const deltaKwh = round2(sourceAKwh - sourceBKwh);
	const percentDiff = round1((Math.abs(deltaKwh) / maxMagnitude) * 100);
	if (percentDiff <= 5) return null;

	const severity: 'warning' | 'alert' = percentDiff > 15 ? 'alert' : 'warning';
	const sign = deltaKwh > 0 ? '+' : '';

	return {
		code,
		severity,
		title,
		message: `${sourceALabel} (${round1(sourceAKwh)} kWh) differs from ${sourceBLabel} (${round1(sourceBKwh)} kWh) by ${percentDiff}% (${sign}${round1(deltaKwh)} kWh).`,
		deltaKwh,
		percentDiff
	};
}

function extractStoredBillOutflowMeta(rawExtractedJson: string | null | undefined): {
	totalGenerationCredit?: number;
	generationCreditApplied?: number;
	carryForwardCredit?: number;
} {
	if (!rawExtractedJson) return {};
	try {
		const parsed = JSON.parse(rawExtractedJson) as { raw_text?: unknown };
		if (typeof parsed?.raw_text === 'string' && parsed.raw_text.trim()) {
			return extractOutflowSummaryFromText(parsed.raw_text);
		}
	} catch {
		// Ignore malformed historical JSON
	}
	return {};
}

async function resolveSiteFallbackFromDb(
	db: BaseSQLiteDatabase<'async' | 'sync', unknown, Record<string, unknown>>,
	siteId: string
): Promise<{ teslaSiteId?: string; timezone?: string }> {
	try {
		const rows = await db
			.select({
				tesla_site_id: sitesTable.tesla_site_id,
				timezone: sitesTable.timezone
			})
			.from(sitesTable)
			.where(or(eq(sitesTable.id, siteId), eq(sitesTable.tesla_site_id, siteId)))
			.limit(1);
		return {
			teslaSiteId: rows[0]?.tesla_site_id ?? undefined,
			timezone: rows[0]?.timezone ?? undefined
		};
	} catch {
		// Minimal unit-test SQLite schemas may omit the unified `sites` table
		return {};
	}
}

export async function calculateBillSavings(
	db: BaseSQLiteDatabase<'async' | 'sync', unknown, Record<string, unknown>>,
	billId: number,
	siteId: string,
	timezone?: string,
	options?: { teslaSiteId?: string | null }
): Promise<SavingsBreakdown> {
	// 1. Fetch bill
	const bills = await db.select().from(utilityBillsTable).where(eq(utilityBillsTable.id, billId));
	if (bills.length === 0) {
		throw new Error(`Bill with ID ${billId} not found`);
	}
	const bill: UtilityBill = bills[0];

	// 2. Fetch charges
	const charges: UtilityBillCharge[] = await db
		.select()
		.from(utilityBillChargesTable)
		.where(eq(utilityBillChargesTable.bill_id, billId));

	let effectiveTimezone = timezone?.trim() || '';
	const candidateSiteIds = new Set<string>(
		[options?.teslaSiteId, siteId, bill.site_id].filter((id): id is string => Boolean(id?.trim()))
	);

	if (!effectiveTimezone || !options?.teslaSiteId) {
		const siteFallback = await resolveSiteFallbackFromDb(db, siteId || bill.site_id);
		if (!effectiveTimezone && siteFallback.timezone) {
			effectiveTimezone = siteFallback.timezone;
		}
		if (siteFallback.teslaSiteId) {
			candidateSiteIds.add(siteFallback.teslaSiteId);
		}
	}
	if (!effectiveTimezone) {
		effectiveTimezone = DEFAULT_TIMEZONE;
	}

	// 3. Fetch interval data using ±1 day buffer and filter by local billing date
	const paddedStart = shiftIsoDate(bill.start_date, -1);
	const paddedEndExclusive = shiftIsoDate(bill.end_date, 2);
	const siteIdList = Array.from(candidateSiteIds);

	const rawIntervals = await db
		.select()
		.from(energyTable)
		.where(
			and(
				siteIdList.length === 1
					? eq(energyTable.site_id, siteIdList[0])
					: inArray(energyTable.site_id, siteIdList),
				gte(energyTable.timestamp, paddedStart),
				lt(energyTable.timestamp, paddedEndExclusive)
			)
		);

	const intervals = rawIntervals.filter((row) => {
		const localDate = toSiteLocalDate(row.timestamp, effectiveTimezone);
		return Boolean(localDate && localDate >= bill.start_date && localDate <= bill.end_date);
	});

	let peakSelfConsumedKwh = 0;
	let offPeakSelfConsumedKwh = 0;
	let peakAvoidedCost = 0;
	let offPeakAvoidedCost = 0;
	let teslaExportedKwh = 0;
	let teslaExportCreditValue = 0;
	for (const row of intervals) {
		const localDate = toSiteLocalDate(row.timestamp, effectiveTimezone) ?? bill.start_date;
		const rates = resolveBillRates(bill, charges, localDate, row.timestamp, effectiveTimezone);

		// Tesla values are in Wh, convert to kWh
		const selfConsumedWh =
			(row.consumer_energy_imported_from_solar ?? 0) +
			(row.consumer_energy_imported_from_battery ?? 0);
		const selfConsumedKwh = selfConsumedWh / 1000;

		const exportedWh =
			(row.grid_energy_exported_from_solar ?? 0) + (row.grid_energy_exported_from_battery ?? 0);
		const exportedKwh = exportedWh / 1000;
		teslaExportedKwh += exportedKwh;

		const batteryGridChargeKwh = (row.battery_energy_imported_from_grid ?? 0) / 1000;

		if (rates.isPeak) {
			peakSelfConsumedKwh += selfConsumedKwh;
			peakAvoidedCost += (selfConsumedKwh - batteryGridChargeKwh) * rates.effectivePeakRate;
		} else {
			offPeakSelfConsumedKwh += selfConsumedKwh;
			offPeakAvoidedCost += (selfConsumedKwh - batteryGridChargeKwh) * rates.effectiveOffPeakRate;
		}
		// Fallback export credit estimate from Tesla CT intervals when bill does not itemize outflow $
		teslaExportCreditValue += exportedKwh * rates.outflowCreditRate;
	}

	// Recover explicit Generation Credit Applied / Carry Forward Credit from stored raw_text when available
	const extractedMeta = extractStoredBillOutflowMeta(bill.raw_extracted_json);
	const effectiveGenerationCreditApplied =
		extractedMeta.generationCreditApplied ?? bill.generation_credit_applied ?? undefined;
	const effectiveCarryForwardCredit =
		extractedMeta.carryForwardCredit ?? bill.carry_forward_credit ?? undefined;

	// Utility bill is the source of truth for sold-back export credits whenever itemized on the statement.
	const creditRowsWithAmount = charges.filter(
		(c) => (c.charge_category === 'credit' || c.is_credit === 1) && c.billed_amount != null
	);
	const billedCreditLinesEarned =
		creditRowsWithAmount.length > 0
			? Math.max(0, -creditRowsWithAmount.reduce((sum, c) => sum + (c.billed_amount ?? 0), 0))
			: undefined;

	let billedOutflowCreditEarned: number | undefined;
	if (extractedMeta.totalGenerationCredit !== undefined) {
		billedOutflowCreditEarned = extractedMeta.totalGenerationCredit;
	} else if (billedCreditLinesEarned !== undefined) {
		billedOutflowCreditEarned = billedCreditLinesEarned;
	} else if (
		effectiveGenerationCreditApplied !== undefined &&
		(effectiveCarryForwardCredit ?? 0) === 0
	) {
		billedOutflowCreditEarned = effectiveGenerationCreditApplied;
	}

	const totalAvoidedCost = peakAvoidedCost + offPeakAvoidedCost;
	const totalExportCredits = billedOutflowCreditEarned ?? teslaExportCreditValue;
	const totalExportedKwh = bill.generated_usage_kwh ?? teslaExportedKwh;
	const creditAppliedToBill = effectiveGenerationCreditApplied ?? totalExportCredits;
	const totalNetSavings = totalAvoidedCost + totalExportCredits;
	const actualBill = bill.total_electric_billed ?? 0;
	const counterfactualBill = actualBill + totalAvoidedCost + creditAppliedToBill;

	// Update bill with calculated totals (and backfill carry-forward/applied metadata if recovered)
	await db
		.update(utilityBillsTable)
		.set({
			calculated_avoided_cost: round2(totalAvoidedCost),
			calculated_export_credit: round2(totalExportCredits),
			calculated_net_savings: round2(totalNetSavings),
			counterfactual_bill: round2(counterfactualBill),
			...(bill.generation_credit_applied == null && effectiveGenerationCreditApplied !== undefined
				? { generation_credit_applied: round2(effectiveGenerationCreditApplied) }
				: {}),
			...(bill.carry_forward_credit == null && effectiveCarryForwardCredit !== undefined
				? { carry_forward_credit: round2(effectiveCarryForwardCredit) }
				: {})
		})
		.where(eq(utilityBillsTable.id, billId));

	return {
		peakAvoidedCost: round2(peakAvoidedCost),
		peakSelfConsumedKwh: round1(peakSelfConsumedKwh),
		offPeakAvoidedCost: round2(offPeakAvoidedCost),
		offPeakSelfConsumedKwh: round1(offPeakSelfConsumedKwh),
		totalAvoidedCost: round2(totalAvoidedCost),
		totalExportCredits: round2(totalExportCredits),
		totalExportedKwh: round1(totalExportedKwh),
		totalNetSavings: round2(totalNetSavings),
		counterfactualBill: round2(counterfactualBill),
		actualBill
	};
}

/**
 * Cross-checks a single utility billing period across Utility PDF, UtilityAPI smart meter,
 * Tesla Powerwall 5-min intervals (including Battery Peak Arbitrage), and Enphase microinverters.
 */
export async function reconcileBillPeriodMeters(
	db: BaseSQLiteDatabase<'async' | 'sync', unknown, Record<string, unknown>>,
	bill: UtilityBill,
	options: ReconcileBillOptions = {}
): Promise<BillMeterReconciliation> {
	const siteId = options.siteId || bill.site_id;
	const timezone = options.timezone || DEFAULT_TIMEZONE;
	const paddedStart = shiftIsoDate(bill.start_date, -1);
	const paddedEndExclusive = shiftIsoDate(bill.end_date, 2);

	const verifiedMeterUid = options.utilityapiMeterUid?.trim();
	const utilityFilter = verifiedMeterUid
		? or(
				eq(utilityapiIntervalsTable.site_id, siteId),
				and(
					eq(utilityapiIntervalsTable.meter_uid, verifiedMeterUid),
					or(eq(utilityapiIntervalsTable.site_id, siteId), isNull(utilityapiIntervalsTable.site_id))
				)
			)
		: eq(utilityapiIntervalsTable.site_id, siteId);

	const [charges, rawUtilityRows, rawTeslaRows, enphaseRows] = await Promise.all([
		db.select().from(utilityBillChargesTable).where(eq(utilityBillChargesTable.bill_id, bill.id)),
		db
			.select()
			.from(utilityapiIntervalsTable)
			.where(
				and(
					utilityFilter,
					gte(utilityapiIntervalsTable.start, paddedStart),
					lt(utilityapiIntervalsTable.start, paddedEndExclusive)
				)
			),
		db
			.select()
			.from(energyTable)
			.where(
				and(
					eq(energyTable.site_id, siteId),
					gte(energyTable.timestamp, paddedStart),
					lt(energyTable.timestamp, paddedEndExclusive)
				)
			),
		options.enphaseSystemId
			? db
					.select()
					.from(enphaseEnergyTable)
					.where(
						and(
							eq(enphaseEnergyTable.system_id, options.enphaseSystemId),
							gte(enphaseEnergyTable.date, bill.start_date),
							lte(enphaseEnergyTable.date, bill.end_date)
						)
					)
			: Promise.resolve([])
	]);

	const energyChargeKwh = charges
		.filter((c) => c.charge_category === 'energy' && !c.is_credit && c.billed_kwh != null)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	const outflowChargeKwh = charges
		.filter(
			(c) =>
				(c.is_credit === 1 || c.charge_category === 'credit') &&
				c.billed_kwh != null &&
				!/pscr|rider|surcharge/i.test(c.charge_name)
		)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	const billedImportKwh =
		bill.interval_usage_kwh != null
			? round2(bill.interval_usage_kwh)
			: energyChargeKwh > 0
				? round2(energyChargeKwh)
				: null;

	const billedExportKwh =
		bill.generated_usage_kwh != null
			? round2(bill.generated_usage_kwh)
			: outflowChargeKwh > 0
				? round2(outflowChargeKwh)
				: null;

	const utilityRows = rawUtilityRows.filter((row) => {
		const localDate = toSiteLocalDate(row.start, timezone);
		return Boolean(localDate && localDate >= bill.start_date && localDate <= bill.end_date);
	});

	let fwdKwh = 0;
	let revKwh = 0;
	let netKwh = 0;
	for (const row of utilityRows) {
		const fwd = row.fwd_kwh ?? 0;
		const rev = Math.abs(row.rev_kwh ?? 0);
		fwdKwh += fwd;
		revKwh += rev;
		netKwh += row.fwd_kwh != null && row.rev_kwh != null ? fwd - rev : (row.net_kwh ?? fwd - rev);
	}

	const teslaRows = rawTeslaRows.filter((row) => {
		const localDate = toSiteLocalDate(row.timestamp, timezone);
		return Boolean(localDate && localDate >= bill.start_date && localDate <= bill.end_date);
	});

	let teslaGridImportKwh = 0;
	let teslaGridExportKwh = 0;
	let teslaSolarProductionKwh = 0;
	let batteryPeakDischargeKwh = 0;
	let batteryOffPeakDischargeKwh = 0;
	let batteryGridChargeKwh = 0;
	let batteryDischargeValue = 0;
	let batteryChargeCost = 0;
	let hasAnyPeakInterval = false;
	for (const row of teslaRows) {
		const localDate = toSiteLocalDate(row.timestamp, timezone) ?? bill.start_date;
		const rates = resolveBillRates(bill, charges, localDate, row.timestamp, timezone);
		const gridImp = (row.grid_energy_imported ?? 0) / 1000;
		const gridExpSolar = (row.grid_energy_exported_from_solar ?? 0) / 1000;
		const gridExpBat = (row.grid_energy_exported_from_battery ?? 0) / 1000;
		const solarProd = (row.solar_energy_exported ?? 0) / 1000;
		const batToHome = (row.consumer_energy_imported_from_battery ?? 0) / 1000;
		const batFromGrid = (row.battery_energy_imported_from_grid ?? 0) / 1000;
		const batFromSolar = (row.battery_energy_imported_from_solar ?? 0) / 1000;

		teslaGridImportKwh += gridImp;
		teslaGridExportKwh += gridExpSolar + gridExpBat;
		teslaSolarProductionKwh += solarProd;
		batteryGridChargeKwh += batFromGrid;

		const effectiveImportRate = rates.isPeak ? rates.effectivePeakRate : rates.effectiveOffPeakRate;
		// Net battery value vs. solar-only baseline: all-hours discharge value minus grid charge cost & foregone solar export credit
		batteryDischargeValue += batToHome * effectiveImportRate + gridExpBat * rates.outflowCreditRate;
		batteryChargeCost += batFromGrid * effectiveImportRate + batFromSolar * rates.outflowCreditRate;

		if (rates.isPeak) {
			hasAnyPeakInterval = true;
			batteryPeakDischargeKwh += batToHome + gridExpBat;
		} else {
			batteryOffPeakDischargeKwh += batToHome + gridExpBat;
		}
	}

	const gridChargeAttributedToPeak = Math.max(0, batteryGridChargeKwh - batteryOffPeakDischargeKwh);
	const batteryPeakArbitrageKwh = hasAnyPeakInterval
		? batteryPeakDischargeKwh - gridChargeAttributedToPeak
		: batteryPeakDischargeKwh + batteryOffPeakDischargeKwh - batteryGridChargeKwh;
	const batteryPeakArbitrageSavings = batteryDischargeValue - batteryChargeCost;

	const enphaseSolarKwh = enphaseRows.reduce((sum, r) => sum + (r.production_wh ?? 0) / 1000, 0);

	// 5. Compute Discrepancy Flags (> 5% delta)
	const discrepancies: MeterDiscrepancyFlag[] = [];
	const hasUtilityApi = utilityRows.length > 0;
	const hasTesla = teslaRows.length > 0;
	const hasEnphase = enphaseRows.length > 0;

	if (billedImportKwh !== null && hasUtilityApi) {
		const flag = checkMeterDiscrepancy({
			code: 'billed_vs_utilityapi_import',
			title: 'Billed vs UtilityAPI Import Drift',
			sourceALabel: 'Utility PDF Billed Import',
			sourceAKwh: billedImportKwh,
			sourceBLabel: 'UtilityAPI Smart Meter',
			sourceBKwh: fwdKwh
		});
		if (flag) discrepancies.push(flag);
	}

	if (billedImportKwh !== null && hasTesla) {
		const flag = checkMeterDiscrepancy({
			code: 'billed_vs_tesla_import',
			title: 'Billed vs Tesla Grid Import Drift',
			sourceALabel: 'Utility PDF Billed Import',
			sourceAKwh: billedImportKwh,
			sourceBLabel: 'Tesla Powerwall CT Import',
			sourceBKwh: teslaGridImportKwh
		});
		if (flag) discrepancies.push(flag);
	}

	if (billedExportKwh !== null && hasUtilityApi) {
		const flag = checkMeterDiscrepancy({
			code: 'billed_vs_utilityapi_export',
			title: 'Billed vs UtilityAPI Export Drift',
			sourceALabel: 'Utility PDF Outflow',
			sourceAKwh: billedExportKwh,
			sourceBLabel: 'UtilityAPI Reverse Meter',
			sourceBKwh: revKwh
		});
		if (flag) discrepancies.push(flag);
	}

	if (billedExportKwh !== null && hasTesla) {
		const flag = checkMeterDiscrepancy({
			code: 'billed_vs_tesla_export',
			title: 'Billed vs Tesla Grid Export Drift',
			sourceALabel: 'Utility PDF Outflow',
			sourceAKwh: billedExportKwh,
			sourceBLabel: 'Tesla Powerwall CT Export',
			sourceBKwh: teslaGridExportKwh
		});
		if (flag) discrepancies.push(flag);
	}

	if (hasUtilityApi && hasTesla) {
		const flag = checkMeterDiscrepancy({
			code: 'utilityapi_vs_tesla_import',
			title: 'UtilityAPI vs Tesla Import Variance',
			sourceALabel: 'UtilityAPI Smart Meter',
			sourceAKwh: fwdKwh,
			sourceBLabel: 'Tesla Powerwall CT Import',
			sourceBKwh: teslaGridImportKwh
		});
		if (flag) discrepancies.push(flag);
	}

	if (hasEnphase && hasTesla) {
		const flag = checkMeterDiscrepancy({
			code: 'enphase_vs_tesla_solar',
			title: 'Enphase vs Tesla Solar Variance',
			sourceALabel: 'Enphase Microinverters',
			sourceAKwh: enphaseSolarKwh,
			sourceBLabel: 'Tesla Solar CT',
			sourceBKwh: teslaSolarProductionKwh
		});
		if (flag) discrepancies.push(flag);
	}

	const availableSourceCount =
		(billedImportKwh !== null || billedExportKwh !== null ? 1 : 0) +
		(hasUtilityApi ? 1 : 0) +
		(hasTesla ? 1 : 0) +
		(hasEnphase ? 1 : 0);

	let status: BillMeterReconciliation['status'] = 'matched';
	if (discrepancies.some((d) => d.severity === 'alert')) {
		status = 'alert';
	} else if (discrepancies.length > 0) {
		status = 'warning';
	} else if (availableSourceCount < 2) {
		status = 'incomplete';
	}

	return {
		billId: bill.id,
		siteId,
		startDate: bill.start_date,
		endDate: bill.end_date,
		billed: {
			importKwh: billedImportKwh,
			exportKwh: billedExportKwh,
			totalBilled: round2(bill.total_electric_billed ?? 0)
		},
		utilityApi: {
			hasData: hasUtilityApi,
			intervalCount: utilityRows.length,
			fwdKwh: round2(fwdKwh),
			revKwh: round2(revKwh),
			netKwh: round2(netKwh)
		},
		tesla: {
			hasData: hasTesla,
			intervalCount: teslaRows.length,
			gridImportKwh: round2(teslaGridImportKwh),
			gridExportKwh: round2(teslaGridExportKwh),
			solarProductionKwh: round2(teslaSolarProductionKwh),
			batteryPeakDischargeKwh: round2(batteryPeakDischargeKwh),
			batteryGridChargeKwh: round2(batteryGridChargeKwh),
			batteryPeakArbitrageKwh: round2(batteryPeakArbitrageKwh),
			batteryPeakArbitrageSavings: round2(batteryPeakArbitrageSavings)
		},
		enphase: {
			hasData: hasEnphase,
			dayCount: enphaseRows.length,
			solarProductionKwh: round2(enphaseSolarKwh)
		},
		discrepancies,
		status
	};
}

function billCycleWeight(startDate: string, endDate: string): number {
	const startMs = Date.parse(`${startDate}T00:00:00Z`);
	const endMs = Date.parse(`${endDate}T00:00:00Z`);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 1;
	const days = Math.floor((endMs - startMs) / 86_400_000) + 1;
	// Standard monthly billing periods (20-40 days) count as 1 billing cycle;
	// partial first/final bills or multi-month statements scale proportionally.
	if (days >= 20 && days <= 40) return 1;
	return Math.max(0.1, days / 30.4375);
}

export async function getPaybackSummary(
	db: BaseSQLiteDatabase<'async' | 'sync', unknown, Record<string, unknown>>,
	siteId: string,
	userEmail?: string
): Promise<PaybackSummary> {
	// 1. Fetch system settings
	const settingsWhere = userEmail
		? and(
				eq(systemFinancialSettingsTable.site_id, siteId),
				or(
					eq(systemFinancialSettingsTable.user_email, userEmail),
					isNull(systemFinancialSettingsTable.user_email)
				)
			)
		: eq(systemFinancialSettingsTable.site_id, siteId);
	const settings = await db.select().from(systemFinancialSettingsTable).where(settingsWhere);

	const netSystemCost = settings[0]?.net_system_cost ?? 25000;
	const installDate = settings[0]?.install_date ?? undefined;
	const notes = settings[0]?.notes ?? undefined;

	// 2. Fetch all bills for site (scoped to userEmail or legacy null email when supplied)
	const billsWhere = userEmail
		? and(
				eq(utilityBillsTable.site_id, siteId),
				or(eq(utilityBillsTable.user_email, userEmail), isNull(utilityBillsTable.user_email))
			)
		: eq(utilityBillsTable.site_id, siteId);
	const bills = (await db.select().from(utilityBillsTable).where(billsWhere)) as UtilityBill[];

	let totalSavingsToDate = 0;
	let cumulativeAvoidedCost = 0;
	let cumulativeExportCredits = 0;
	let summerSavingsTotal = 0;
	let summerBillCount = 0;
	let summerCycleUnits = 0;
	let nonSummerSavingsTotal = 0;
	let nonSummerBillCount = 0;
	let nonSummerCycleUnits = 0;
	let totalCycleUnits = 0;

	for (const b of bills) {
		const net = b.calculated_net_savings ?? 0;
		const avoided = b.calculated_avoided_cost ?? 0;
		const exported = b.calculated_export_credit ?? 0;
		totalSavingsToDate += net;
		cumulativeAvoidedCost += avoided;
		cumulativeExportCredits += exported;

		const hasCalculatedTelemetry =
			b.calculated_net_savings != null &&
			(net !== 0 || avoided !== 0 || exported !== 0 || (b.generation_credit_applied ?? 0) !== 0);
		const weight = hasCalculatedTelemetry ? billCycleWeight(b.start_date, b.end_date) : 0;
		totalCycleUnits += weight;

		if (b.season === 'Summer') {
			summerBillCount += 1;
			summerSavingsTotal += net;
			summerCycleUnits += weight;
		} else {
			nonSummerBillCount += 1;
			nonSummerSavingsTotal += net;
			nonSummerCycleUnits += weight;
		}
	}

	const billCount = bills.length;
	const remainingBalance = Math.max(0, netSystemCost - totalSavingsToDate);
	const percentPaidOff =
		netSystemCost > 0
			? Math.min(100, Math.round((totalSavingsToDate / netSystemCost) * 1000) / 10)
			: 0;

	const averageMonthlySavings =
		totalCycleUnits > 0 ? round2(totalSavingsToDate / totalCycleUnits) : 0;
	const averageSummerMonthlySavings =
		summerCycleUnits > 0 ? round2(summerSavingsTotal / summerCycleUnits) : 0;
	const averageNonSummerMonthlySavings =
		nonSummerCycleUnits > 0 ? round2(nonSummerSavingsTotal / nonSummerCycleUnits) : 0;

	// Consumers Energy Summer is 4 months (June-Sept) and Non-Summer is 8 months (Oct-May)
	const projectedAnnualSavings =
		summerCycleUnits > 0 && nonSummerCycleUnits > 0
			? round2(averageSummerMonthlySavings * 4 + averageNonSummerMonthlySavings * 8)
			: round2(averageMonthlySavings * 12);

	const effectiveMonthlyProjection =
		projectedAnnualSavings > 0 ? projectedAnnualSavings / 12 : averageMonthlySavings;

	let estimatedBreakEvenDate: string | undefined = undefined;
	let projectedYearsToBreakEven: number | undefined = undefined;

	if (remainingBalance > 0 && effectiveMonthlyProjection > 0) {
		const monthsRemaining = Math.ceil(remainingBalance / effectiveMonthlyProjection);
		projectedYearsToBreakEven = round1(monthsRemaining / 12);
		const targetDate = new Date();
		targetDate.setUTCDate(1);
		targetDate.setUTCMonth(targetDate.getUTCMonth() + monthsRemaining);
		estimatedBreakEvenDate = targetDate.toLocaleDateString('en-US', {
			year: 'numeric',
			month: 'short',
			timeZone: 'UTC'
		});
	} else if (remainingBalance === 0 && totalSavingsToDate > 0) {
		estimatedBreakEvenDate = 'Paid Off!';
		projectedYearsToBreakEven = 0;
	}

	return {
		siteId,
		netSystemCost,
		installDate,
		notes,
		totalSavingsToDate: round2(totalSavingsToDate),
		cumulativeAvoidedCost: round2(cumulativeAvoidedCost),
		cumulativeExportCredits: round2(cumulativeExportCredits),
		remainingBalance: round2(remainingBalance),
		percentPaidOff,
		billCount,
		summerBillCount,
		nonSummerBillCount,
		averageMonthlySavings,
		averageSummerMonthlySavings,
		averageNonSummerMonthlySavings,
		projectedAnnualSavings,
		projectedYearsToBreakEven,
		estimatedBreakEvenDate
	};
}
