import { extractText } from 'unpdf';

export interface ParsedBillCharge {
	charge_category: 'energy' | 'surcharge' | 'credit' | 'fee';
	charge_name: string;
	start_date?: string;
	end_date?: string;
	start_time?: string;
	end_time?: string;
	is_all_day: boolean;
	days_of_week: 'all' | 'mon-fri';
	rate?: number;
	fixed_amount?: number;
	billed_kwh?: number;
	billed_amount: number;
	is_credit: boolean;
}

export interface ParsedBill {
	season: 'Summer' | 'Non-Summer';
	start_date: string; // YYYY-MM-DD
	end_date: string; // YYYY-MM-DD
	meter_number?: string;
	interval_usage_kwh?: number;
	generated_usage_kwh?: number;
	total_electric_billed: number;
	generation_credit_applied?: number;
	carry_forward_credit?: number;
	charges: ParsedBillCharge[];
	raw_text: string;
}

export interface BillParseConfidence {
	highConfidence: boolean;
	reasons: string[];
}

const SEASON_BILLED_REGEX =
	/(Summer|Non-Summer)[^\n(]{0,64}\(\s*Billed\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*\)/i;
const GENERIC_BILLED_REGEX =
	/Billed\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i;
const SERVICE_PERIOD_REGEX =
	/(?:Service\s+Dates?|Service\s+Period|Billing\s+Period)\s*:\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:-|to)\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TOTAL_ELECTRIC_REGEX = /Total\s+Electric(?:\s+Charges?)?\s*:?\s*(-?\$?-?[\d,]+(?:\.\d+)?-?)/i;
const TOTAL_GENERATION_CREDIT_REGEX =
	/Total\s+Generation\s+Credit\s*:?\s*(-?\$?-?[\d,]+(?:\.\d+)?-?)/i;
const GENERATION_CREDIT_APPLIED_REGEX =
	/Generation\s+Credit\s+Applied\s*:?\s*(-?\$?-?[\d,]+(?:\.\d+)?-?)/i;
const CARRY_FORWARD_CREDIT_REGEX =
	/Carry\s*[-]?\s*Forward\s+Credit(?:\s+Balance)?\s*:?\s*(-?\$?-?[\d,]+(?:\.\d+)?-?)/i;
const OUTFLOW_CHARGE_NAME_REGEX =
	/\b(?:generation\s+credit|outflow|net\s+metering|solar\s+credit|nem)\b/i;
const NON_CHARGE_LINE_REGEX =
	/^(?:account|amount due|current (?:bill|charge|balance)|previous balance|balance (?:forward|due)|payment|payments received|new charges|minimum due|budget|service address|meter (?:number|#)|electricity usage|total|generation credit applied|carry[- ]?forward credit)\b/i;

export function extractOutflowSummaryFromText(rawText: string): {
	totalGenerationCredit?: number;
	generationCreditApplied?: number;
	carryForwardCredit?: number;
} {
	const clean = rawText.replace(/\r\n/g, '\n');
	const parseNonNeg = (m: RegExpMatchArray | null): number | undefined => {
		if (!m) return undefined;
		const val = parseBillNumber(m[1]);
		return Number.isFinite(val) ? Math.round(Math.abs(val) * 100) / 100 : undefined;
	};

	return {
		totalGenerationCredit: parseNonNeg(clean.match(TOTAL_GENERATION_CREDIT_REGEX)),
		generationCreditApplied: parseNonNeg(clean.match(GENERATION_CREDIT_APPLIED_REGEX)),
		carryForwardCredit: parseNonNeg(clean.match(CARRY_FORWARD_CREDIT_REGEX))
	};
}

export async function extractTextFromPdf(pdfData: ArrayBuffer | Uint8Array): Promise<string> {
	const { text } = await extractText(new Uint8Array(pdfData));
	return Array.isArray(text) ? text.join('\n') : text || '';
}

function parseBillNumber(token: string): number {
	const trimmed = token.trim().replace(/[$,\s]/g, '');
	const hasTrailingMinus = trimmed.endsWith('-');
	const value = parseFloat(hasTrailingMinus ? trimmed.slice(0, -1) : trimmed);
	return hasTrailingMinus ? -Math.abs(value) : value;
}

function parseDateToIso(dateStr: string): string {
	const parts = dateStr.trim().split('/');
	if (parts.length === 3) {
		const month = parts[0].padStart(2, '0');
		const day = parts[1].padStart(2, '0');
		let year = parts[2];
		if (year.length === 2) year = `20${year}`;
		return `${year}-${month}-${day}`;
	}
	const d = new Date(dateStr);
	return isNaN(d.getTime()) ? dateStr : d.toISOString().split('T')[0];
}

type SeasonalPeriod = {
	season: 'Summer' | 'Non-Summer';
	start_date: string;
	end_date: string;
};

function inclusiveDateDays(startDate: string, endDate: string): number {
	const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
	const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
	return Number.isFinite(start) && Number.isFinite(end)
		? Math.max(0, Math.floor((end - start) / 86_400_000) + 1)
		: 0;
}

function inferSeasonForDate(date: string): 'Summer' | 'Non-Summer' {
	const month = Number.parseInt(date.slice(5, 7), 10);
	return month >= 6 && month <= 9 ? 'Summer' : 'Non-Summer';
}

function findSeasonalPeriods(text: string): SeasonalPeriod[] {
	return Array.from(text.matchAll(new RegExp(SEASON_BILLED_REGEX.source, 'gi')), (match) => ({
		season: match[1].toLowerCase().includes('non') ? 'Non-Summer' : 'Summer',
		start_date: parseDateToIso(match[2]),
		end_date: parseDateToIso(match[3])
	}));
}

function dominantSeason(
	periods: SeasonalPeriod[],
	fallbackStartDate: string
): 'Summer' | 'Non-Summer' {
	const totals = periods.reduce(
		(result, period) => {
			result[period.season] += inclusiveDateDays(period.start_date, period.end_date);
			return result;
		},
		{ Summer: 0, 'Non-Summer': 0 }
	);
	if (totals.Summer === totals['Non-Summer']) return inferSeasonForDate(fallbackStartDate);
	return totals.Summer > totals['Non-Summer'] ? 'Summer' : 'Non-Summer';
}

function namedSeasonDateRange(
	name: string,
	seasonalPeriods: SeasonalPeriod[]
): { start_date?: string; end_date?: string } {
	const namedSeason = /\bnon[- ]?summer\b|\bwinter\b/i.test(name)
		? 'Non-Summer'
		: /\bsummer\b/i.test(name)
			? 'Summer'
			: undefined;
	if (!namedSeason) return {};

	const periods = seasonalPeriods.filter((period) => period.season === namedSeason);
	if (periods.length === 0) return {};

	return {
		start_date: periods.reduce(
			(earliest, period) => (period.start_date < earliest ? period.start_date : earliest),
			periods[0].start_date
		),
		end_date: periods.reduce(
			(latest, period) => (period.end_date > latest ? period.end_date : latest),
			periods[0].end_date
		)
	};
}

export function parseConsumersEnergyBill(rawText: string): ParsedBill {
	const cleanText = rawText.replace(/\r\n/g, '\n');

	// 1. Detect Season & Billed Dates
	// Examples:
	// "Summer (Billed 07/31/2026 - 08/30/2026)" or "Non-Summer (Billed 04/01/2026 - 05/03/2026)"
	const seasonalPeriods = findSeasonalPeriods(cleanText);
	const serviceDateMatch = cleanText.match(SERVICE_PERIOD_REGEX);
	const genericDateMatch = cleanText.match(GENERIC_BILLED_REGEX);

	let season: 'Summer' | 'Non-Summer' = 'Summer';
	let startDate = '';
	let endDate = '';

	if (serviceDateMatch) {
		startDate = parseDateToIso(serviceDateMatch[1]);
		endDate = parseDateToIso(serviceDateMatch[2]);
		season =
			seasonalPeriods.length > 0
				? dominantSeason(seasonalPeriods, startDate)
				: inferSeasonForDate(startDate);
	} else if (seasonalPeriods.length > 0) {
		startDate = seasonalPeriods.reduce(
			(earliest, period) => (period.start_date < earliest ? period.start_date : earliest),
			seasonalPeriods[0].start_date
		);
		endDate = seasonalPeriods.reduce(
			(latest, period) => (period.end_date > latest ? period.end_date : latest),
			seasonalPeriods[0].end_date
		);
		season = dominantSeason(seasonalPeriods, startDate);
	} else if (genericDateMatch) {
		startDate = parseDateToIso(genericDateMatch[1]);
		endDate = parseDateToIso(genericDateMatch[2]);
		season = inferSeasonForDate(startDate);
	} else {
		const now = new Date();
		const currentMonth = now.getMonth() + 1;
		season = currentMonth >= 6 && currentMonth <= 9 ? 'Summer' : 'Non-Summer';
		startDate = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
		endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
	}

	// Meter number
	const meterMatch = cleanText.match(/Meter\s*(?:Number|#)?\s*:?\s*([A-Za-z0-9_-]+)/i);
	const meterNumber = meterMatch ? meterMatch[1] : undefined;

	const charges: ParsedBillCharge[] = [];
	const lines = cleanText.split('\n');
	const generationStartLineIndex = lines.findIndex((line) => /Self Generated Outflow/i.test(line));
	const generationEndLineIndex = lines.findIndex(
		(line, index) => index > generationStartLineIndex && /Total Generation Credit/i.test(line)
	);
	const periodLineIndex = lines.findIndex(
		(line) => SEASON_BILLED_REGEX.test(line) || GENERIC_BILLED_REGEX.test(line)
	);
	const totalLineIndex = lines.findIndex(
		(line, index) => index > periodLineIndex && TOTAL_ELECTRIC_REGEX.test(line)
	);
	const generationChargeLines =
		generationStartLineIndex >= 0 && generationEndLineIndex > generationStartLineIndex
			? lines.slice(generationStartLineIndex + 1, generationEndLineIndex)
			: [];
	const electricChargeLines =
		periodLineIndex >= 0 && totalLineIndex > periodLineIndex
			? lines.slice(periodLineIndex + 1, totalLineIndex)
			: lines;
	const initialElectricHeading =
		periodLineIndex >= 0 ? lines[periodLineIndex].match(SEASON_BILLED_REGEX) : null;
	const chargeLines = [
		...generationChargeLines.map((line) => ({
			line,
			isOutflowSection: true,
			initialPeriod: undefined
		})),
		...electricChargeLines.map((line, index) => ({
			line,
			isOutflowSection: false,
			initialPeriod:
				index === 0 && initialElectricHeading
					? {
							season: initialElectricHeading[1].toLowerCase().includes('non')
								? ('Non-Summer' as const)
								: ('Summer' as const),
							start_date: parseDateToIso(initialElectricHeading[2]),
							end_date: parseDateToIso(initialElectricHeading[3])
						}
					: undefined
		}))
	];
	let activePeriod: SeasonalPeriod | undefined;
	let inOtherCharges = false;

	for (const { line, isOutflowSection, initialPeriod } of chargeLines) {
		if (initialPeriod) {
			activePeriod = initialPeriod;
			inOtherCharges = false;
		}
		const trimmed = line.trim();
		if (!trimmed || trimmed.length > 500) continue;

		const seasonHeading = trimmed.match(SEASON_BILLED_REGEX);
		if (seasonHeading) {
			activePeriod = {
				season: seasonHeading[1].toLowerCase().includes('non') ? 'Non-Summer' : 'Summer',
				start_date: parseDateToIso(seasonHeading[2]),
				end_date: parseDateToIso(seasonHeading[3])
			};
			inOtherCharges = false;
			continue;
		}

		// Skip header and outflow summary lines
		if (
			SEASON_BILLED_REGEX.test(trimmed) ||
			GENERIC_BILLED_REGEX.test(trimmed) ||
			TOTAL_GENERATION_CREDIT_REGEX.test(trimmed) ||
			GENERATION_CREDIT_APPLIED_REGEX.test(trimmed) ||
			CARRY_FORWARD_CREDIT_REGEX.test(trimmed) ||
			/^\d{1,2}\/\d{1,2}\/\d{2,4}\s*-\s*\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(trimmed)
		) {
			continue;
		}
		if (/^Other Charges$/i.test(trimmed)) {
			activePeriod = undefined;
			inOtherCharges = true;
			continue;
		}

		// Pattern for volumetric rate line:
		// e.g. "On-Peak Energy (2pm- 7pm) 0.371@ 0.151904 $0.06"
		// or "Distribution 239.686@ 0.093333 $22.37"
		// or "Generation Credit 120.5@ 0.085252 -$10.27"
		const volumetricMatch = trimmed.match(
			/^([A-Za-z0-9\s()&/,.-]+?)\s+([\d,]+(?:\.\d+)?)\s*@\s*(-?\$?-?[\d,]+(?:\.\d+)?-?)\s+(-?\$?-?[\d,]+(?:\.\d+)?-?)$/
		);
		if (volumetricMatch) {
			const rawName = volumetricMatch[1].trim();
			const billedKwh = parseBillNumber(volumetricMatch[2]);
			const rate = parseBillNumber(volumetricMatch[3]);
			const billedAmount = parseBillNumber(volumetricMatch[4]);
			if (Number.isNaN(billedKwh) || Number.isNaN(rate) || Number.isNaN(billedAmount)) {
				continue;
			}

			const isOutflowCredit = isOutflowSection || OUTFLOW_CHARGE_NAME_REGEX.test(rawName);
			const isNegativeLine = billedAmount < 0 || rate < 0;
			const isOnPeak = /on-?peak/i.test(rawName) || /2pm\s*-\s*7pm/i.test(rawName);
			const isOffPeak = /off-?peak/i.test(rawName);
			const isEnergy = !inOtherCharges && (isOnPeak || isOffPeak || /energy/i.test(rawName));

			let chargeCategory: 'energy' | 'surcharge' | 'credit' | 'fee' = 'surcharge';
			let normalizedRate = Math.abs(rate);
			let isCredit = false;

			if (isOutflowCredit) {
				chargeCategory = 'credit';
				isCredit = true;
				// Outflow credits are negative billed amounts with positive credit rates;
				// a positive billedAmount inside Self Generated Outflow is a clawback (negative credit rate).
				normalizedRate = billedAmount > 0 && rate > 0 ? -Math.abs(rate) : Math.abs(rate);
			} else if (!isNegativeLine && isEnergy) {
				chargeCategory = 'energy';
				normalizedRate = Math.abs(rate);
			} else {
				// Volumetric surcharge or negative surcharge/refund on imported electricity
				chargeCategory = 'surcharge';
				normalizedRate = isNegativeLine ? -Math.abs(rate) : Math.abs(rate);
			}

			const chargeDateRange = activePeriod ?? namedSeasonDateRange(rawName, seasonalPeriods);

			charges.push({
				charge_category: chargeCategory,
				charge_name: rawName,
				...(chargeDateRange.start_date ? { start_date: chargeDateRange.start_date } : {}),
				...(chargeDateRange.end_date ? { end_date: chargeDateRange.end_date } : {}),
				start_time: isOnPeak ? '14:00' : undefined,
				end_time: isOnPeak ? '19:00' : undefined,
				is_all_day: !isOnPeak,
				days_of_week: isOnPeak ? 'mon-fri' : 'all',
				rate: normalizedRate,
				billed_kwh: billedKwh,
				billed_amount: billedAmount,
				is_credit: isCredit
			});
			continue;
		}

		// Pattern for fixed fee charge line:
		// e.g. "System Access $8.00"
		// e.g. "Low-Income Assist Fund $1.50"
		const fixedMatch = trimmed.match(
			/^([A-Za-z0-9\s()&/,.-]+?)\s+(-?\$-?[\d,]+(?:\.\d+)?|\$?-?[\d,]+(?:\.\d{2}))$/
		);
		if (fixedMatch && !NON_CHARGE_LINE_REGEX.test(fixedMatch[1].trim())) {
			const rawName = fixedMatch[1].trim();
			const amount = parseBillNumber(fixedMatch[2]);
			if (!isNaN(amount)) {
				const isOutflowCredit = isOutflowSection || OUTFLOW_CHARGE_NAME_REGEX.test(rawName);
				charges.push({
					charge_category: isOutflowCredit ? 'credit' : 'fee',
					charge_name: rawName,
					is_all_day: true,
					days_of_week: 'all',
					fixed_amount: Math.abs(amount),
					billed_amount: amount,
					is_credit: isOutflowCredit
				});
			}
		}
	}

	// Calculate total electric billed (preserve explicit $0.00 when matched)
	const totalMatch = cleanText.match(TOTAL_ELECTRIC_REGEX);
	let totalBilled = totalMatch ? parseBillNumber(totalMatch[1]) : 0;
	if ((!totalMatch || Number.isNaN(totalBilled)) && charges.length > 0) {
		totalBilled = charges.reduce((sum, c) => sum + c.billed_amount, 0);
	}

	// Extract explicit outflow summary lines (Generation Credit Applied / Carry Forward Credit)
	const outflowSummary = extractOutflowSummaryFromText(cleanText);
	const earnedOutflowCredit = -charges
		.filter((c) => c.charge_category === 'credit' || c.is_credit)
		.reduce((sum, c) => sum + c.billed_amount, 0);

	const generationCreditApplied =
		outflowSummary.generationCreditApplied ??
		outflowSummary.totalGenerationCredit ??
		(earnedOutflowCredit > 0 ? Math.round(earnedOutflowCredit * 100) / 100 : undefined);

	// Total interval usage from energy charges
	const totalUsage = charges
		.filter((c) => c.charge_category === 'energy' && !c.is_credit)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	// Total generated/exported usage from credit charges with kWh
	const totalGeneratedUsage = charges
		.filter(
			(c) =>
				c.is_credit &&
				c.billed_kwh != null &&
				/energy|outflow|generation credit/i.test(c.charge_name) &&
				!/pscr|rider|surcharge/i.test(c.charge_name)
		)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	return {
		season,
		start_date: startDate,
		end_date: endDate,
		meter_number: meterNumber,
		interval_usage_kwh: totalUsage > 0 ? Math.round(totalUsage * 1000) / 1000 : undefined,
		generated_usage_kwh:
			totalGeneratedUsage > 0 ? Math.round(totalGeneratedUsage * 1000) / 1000 : undefined,
		total_electric_billed: Math.round(totalBilled * 100) / 100,
		generation_credit_applied: generationCreditApplied,
		carry_forward_credit: outflowSummary.carryForwardCredit,
		charges,
		raw_text: rawText
	};
}

/**
 * Assesses whether the deterministic regex parser produced a high-confidence result
 * or if AI extraction fallback should be invoked.
 */
export function assessBillParseConfidence(
	parsed: ParsedBill,
	rawText: string
): BillParseConfidence {
	const reasons: string[] = [];
	const cleanText = rawText.replace(/\r\n/g, '\n');

	// 1. Check whether explicit billing dates were matched rather than defaulted
	const hasExplicitDates =
		SERVICE_PERIOD_REGEX.test(cleanText) ||
		SEASON_BILLED_REGEX.test(cleanText) ||
		GENERIC_BILLED_REGEX.test(cleanText);
	if (!hasExplicitDates) {
		reasons.push('Explicit billing period dates were not matched in bill text.');
	}

	if (
		!ISO_DATE_REGEX.test(parsed.start_date) ||
		!ISO_DATE_REGEX.test(parsed.end_date) ||
		parsed.start_date > parsed.end_date
	) {
		reasons.push('Parsed start_date and end_date are invalid or out of order.');
	}

	// 2. Check whether at least one energy or surcharge line item was parsed
	const hasEnergyOrSurcharge = parsed.charges.some(
		(c) => c.charge_category === 'energy' || c.charge_category === 'surcharge'
	);
	if (!hasEnergyOrSurcharge) {
		reasons.push('No volumetric energy or surcharge line items were parsed.');
	}

	// 3. Check coherence of total billed and kWh values
	if (!Number.isFinite(parsed.total_electric_billed)) {
		reasons.push('Total electric billed amount is missing or invalid.');
	} else if (parsed.total_electric_billed === 0 && parsed.charges.length === 0) {
		reasons.push('Total electric billed is $0.00 with no extracted line items.');
	}

	if ((parsed.interval_usage_kwh ?? 0) < 0 || (parsed.generated_usage_kwh ?? 0) < 0) {
		reasons.push('Extracted kWh usage values are negative.');
	}

	const energyCharges = parsed.charges.filter(
		(c) => c.charge_category === 'energy' && !c.is_credit
	);
	if (
		energyCharges.length > 0 &&
		energyCharges.every((c) => (c.billed_kwh ?? 0) <= 0) &&
		parsed.total_electric_billed > 15
	) {
		reasons.push('Energy line items are missing positive kWh quantities.');
	}

	if (parsed.charges.length > 0 && Number.isFinite(parsed.total_electric_billed)) {
		const chargesSum = parsed.charges.reduce(
			(sum, c) => sum + (Number.isFinite(c.billed_amount) ? c.billed_amount : 0),
			0
		);
		const tolerance = Math.max(15, Math.abs(parsed.total_electric_billed) * 0.35);
		if (
			Math.abs(parsed.total_electric_billed) > 0 &&
			Math.abs(chargesSum - parsed.total_electric_billed) > tolerance
		) {
			reasons.push(
				`Extracted line items ($${chargesSum.toFixed(2)}) do not reconcile with Total Electric ($${parsed.total_electric_billed.toFixed(2)}).`
			);
		}
	}

	return {
		highConfidence: reasons.length === 0,
		reasons
	};
}
