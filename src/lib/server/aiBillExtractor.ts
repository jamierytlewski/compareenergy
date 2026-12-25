import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';
import type { ParsedBill, ParsedBillCharge } from '../billParser';
import { logError } from './log';
import { isValidIsoDate } from './validation';

const MAX_EXTRACTED_CHARGES = 200;

export type AiBillParserSource = 'gemini' | 'workers_ai';

export interface ExtractBillWithAiOptions {
	geminiApiKey?: string;
	aiBinding?: Ai;
}

export interface ExtractBillWithAiResult {
	bill: ParsedBill;
	parserUsed: AiBillParserSource;
}

const GEMINI_MODEL = 'gemini-4-hydrogen';

const BILL_RESPONSE_SCHEMA: Schema = {
	type: Type.OBJECT,
	properties: {
		season: {
			type: Type.STRING,
			enum: ['Summer', 'Non-Summer'],
			description: 'Summer (typically June-September) or Non-Summer'
		},
		start_date: {
			type: Type.STRING,
			description: 'Billing period start date in YYYY-MM-DD format'
		},
		end_date: {
			type: Type.STRING,
			description: 'Billing period end date in YYYY-MM-DD format'
		},
		meter_number: {
			type: Type.STRING,
			nullable: true,
			description: 'Electric meter number if present'
		},
		interval_usage_kwh: {
			type: Type.NUMBER,
			nullable: true,
			description: 'Total grid electricity imported/consumed in kWh'
		},
		generated_usage_kwh: {
			type: Type.NUMBER,
			nullable: true,
			description: 'Total solar/net metering outflow energy exported in kWh'
		},
		total_electric_billed: {
			type: Type.NUMBER,
			description: 'Total electric bill amount in USD'
		},
		generation_credit_applied: {
			type: Type.NUMBER,
			nullable: true,
			description: 'Positive dollar amount of solar/outflow generation credit applied'
		},
		carry_forward_credit: {
			type: Type.NUMBER,
			nullable: true,
			description: 'Remaining carry-forward generation credit balance in USD if present'
		},
		charges: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					charge_category: {
						type: Type.STRING,
						enum: ['energy', 'surcharge', 'credit', 'fee']
					},
					charge_name: { type: Type.STRING },
					start_date: {
						type: Type.STRING,
						nullable: true,
						description: 'First YYYY-MM-DD this line item or seasonal rate applies'
					},
					end_date: {
						type: Type.STRING,
						nullable: true,
						description: 'Last YYYY-MM-DD this line item or seasonal rate applies'
					},
					start_time: {
						type: Type.STRING,
						nullable: true,
						description: '24-hour HH:MM start time for TOU windows (e.g. 14:00)'
					},
					end_time: {
						type: Type.STRING,
						nullable: true,
						description: '24-hour HH:MM end time for TOU windows (e.g. 19:00)'
					},
					is_all_day: { type: Type.BOOLEAN },
					days_of_week: {
						type: Type.STRING,
						enum: ['all', 'mon-fri']
					},
					rate: { type: Type.NUMBER, nullable: true },
					fixed_amount: { type: Type.NUMBER, nullable: true },
					billed_kwh: { type: Type.NUMBER, nullable: true },
					billed_amount: { type: Type.NUMBER },
					is_credit: { type: Type.BOOLEAN }
				},
				required: [
					'charge_category',
					'charge_name',
					'is_all_day',
					'days_of_week',
					'billed_amount',
					'is_credit'
				]
			}
		}
	},
	required: ['season', 'start_date', 'end_date', 'total_electric_billed', 'charges']
};

const SYSTEM_PROMPT = `You are a precision electric utility bill parser supporting any electric utility (Consumers Energy, DTE, PG&E, Duke Energy, ConEd, etc.).
Extract structured billing period dates, meter number, usage/export kWh, total electric billed, credits, and every individual charge line item.
Rules:
- Format all dates strictly as YYYY-MM-DD.
- season must be "Summer" (June-September or labeled Summer) or "Non-Summer".
- start_date and end_date must describe the full Service Dates or Billing Period.
- When one bill contains both "Summer(Billed ...)" and "Non-Summer(Billed ...)" sections, set each energy/outflow charge's start_date and end_date to its section dates. Keep shared fees/surcharges within the full billing dates when no narrower section is shown.
- For Time-of-Use (TOU) charges like On-Peak (e.g. 2pm-7pm weekdays), set is_all_day=false, start_time="14:00", end_time="19:00", days_of_week="mon-fri".
- For flat/off-peak/all-day charges, set is_all_day=true and days_of_week="all".
- Only solar/self-generated outflow/net-metering export credits should have charge_category="credit" and is_credit=true (with negative billed_amount, e.g. -12.50, and positive credit rate).
- Negative volumetric surcharges or refunds on imported electricity (e.g. negative PSCR or rate-case refund in Other Charges) must use charge_category="surcharge", is_credit=false, and negative rate / negative billed_amount.
- Return ONLY valid JSON matching the requested schema, with no markdown fences or commentary.`;

function buildPrompt(rawText: string): string {
	const truncatedText = rawText.length > 24000 ? rawText.slice(0, 24000) : rawText;
	return `${SYSTEM_PROMPT}

JSON shape required:
{
  "season": "Summer" | "Non-Summer",
  "start_date": "YYYY-MM-DD",
  "end_date": "YYYY-MM-DD",
  "meter_number": string | null,
  "interval_usage_kwh": number | null,
  "generated_usage_kwh": number | null,
  "total_electric_billed": number,
  "generation_credit_applied": number | null,
  "carry_forward_credit": number | null,
  "charges": [
    {
      "charge_category": "energy" | "surcharge" | "credit" | "fee",
      "charge_name": string,
      "start_date": "YYYY-MM-DD" | null,
      "end_date": "YYYY-MM-DD" | null,
      "start_time": "HH:MM" | null,
      "end_time": "HH:MM" | null,
      "is_all_day": boolean,
      "days_of_week": "all" | "mon-fri",
      "rate": number | null,
      "fixed_amount": number | null,
      "billed_kwh": number | null,
      "billed_amount": number,
      "is_credit": boolean
    }
  ]
}

Utility Bill Text:
---
${truncatedText}
---`;
}

function normalizeIsoDate(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		return isValidIsoDate(trimmed) ? trimmed : null;
	}
	const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
	if (slashMatch) {
		const month = slashMatch[1].padStart(2, '0');
		const day = slashMatch[2].padStart(2, '0');
		const year = slashMatch[3].length === 2 ? `20${slashMatch[3]}` : slashMatch[3];
		const candidate = `${year}-${month}-${day}`;
		return isValidIsoDate(candidate) ? candidate : null;
	}
	const parsed = new Date(trimmed);
	if (!isNaN(parsed.getTime())) {
		const candidate = parsed.toISOString().split('T')[0];
		return isValidIsoDate(candidate) ? candidate : null;
	}
	return null;
}

function toOptionalFiniteNumber(value: unknown): number | undefined {
	if (value === null || value === undefined || value === '') return undefined;
	const n = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(n) ? n : undefined;
}

function sanitizeJsonText(text: string): string {
	let cleaned = text.trim();
	// Strip markdown code fences if present
	cleaned = cleaned
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/\s*```$/i, '')
		.trim();
	const firstBrace = cleaned.indexOf('{');
	const lastBrace = cleaned.lastIndexOf('}');
	if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
		cleaned = cleaned.slice(firstBrace, lastBrace + 1);
	}
	return cleaned;
}

function normalizeCharges(rawCharges: unknown): ParsedBillCharge[] {
	if (!Array.isArray(rawCharges)) return [];
	const charges: ParsedBillCharge[] = [];

	for (const item of rawCharges) {
		if (charges.length >= MAX_EXTRACTED_CHARGES) break;
		if (!item || typeof item !== 'object') continue;
		const row = item as Record<string, unknown>;
		const chargeName = typeof row.charge_name === 'string' ? row.charge_name.trim() : '';
		if (!chargeName) continue;

		const billedAmount = toOptionalFiniteNumber(row.billed_amount) ?? 0;
		const rawCategory =
			typeof row.charge_category === 'string' ? row.charge_category.toLowerCase() : '';
		const isOutflowNamed =
			/\b(?:generation\s+credit|outflow|net\s+metering|solar\s+credit|nem)\b/i.test(chargeName);
		const isCredit =
			rawCategory === 'credit'
				? true
				: rawCategory === 'surcharge' || rawCategory === 'fee' || rawCategory === 'energy'
					? false
					: typeof row.is_credit === 'boolean'
						? row.is_credit && isOutflowNamed
						: isOutflowNamed;

		let chargeCategory: ParsedBillCharge['charge_category'] = 'surcharge';
		if (
			rawCategory === 'energy' ||
			rawCategory === 'surcharge' ||
			rawCategory === 'credit' ||
			rawCategory === 'fee'
		) {
			chargeCategory = rawCategory;
		} else if (isCredit) {
			chargeCategory = 'credit';
		}

		const startTime =
			typeof row.start_time === 'string' && /^\d{2}:\d{2}$/.test(row.start_time.trim())
				? row.start_time.trim()
				: undefined;
		const endTime =
			typeof row.end_time === 'string' && /^\d{2}:\d{2}$/.test(row.end_time.trim())
				? row.end_time.trim()
				: undefined;
		const isAllDay = typeof row.is_all_day === 'boolean' ? row.is_all_day : !(startTime && endTime);
		const daysOfWeek: 'all' | 'mon-fri' = row.days_of_week === 'mon-fri' ? 'mon-fri' : 'all';

		const rate = toOptionalFiniteNumber(row.rate);
		const fixedAmount = toOptionalFiniteNumber(row.fixed_amount);
		const billedKwh = toOptionalFiniteNumber(row.billed_kwh);
		const startDate = normalizeIsoDate(row.start_date) ?? undefined;
		const endDate = normalizeIsoDate(row.end_date) ?? undefined;

		let normalizedRate: number | undefined;
		if (rate !== undefined) {
			if (chargeCategory === 'surcharge' && (rate < 0 || billedAmount < 0)) {
				normalizedRate = -Math.abs(rate);
			} else if (chargeCategory === 'credit' && billedAmount > 0 && rate > 0) {
				normalizedRate = -Math.abs(rate);
			} else {
				normalizedRate = Math.abs(rate);
			}
		}

		charges.push({
			charge_category: chargeCategory,
			charge_name: chargeName,
			start_date: startDate,
			end_date: endDate,
			start_time: startTime,
			end_time: endTime,
			is_all_day: isAllDay,
			days_of_week: daysOfWeek,
			rate: normalizedRate,
			fixed_amount: fixedAmount !== undefined ? Math.abs(fixedAmount) : undefined,
			billed_kwh: billedKwh,
			billed_amount: Math.round(billedAmount * 100) / 100,
			is_credit: chargeCategory === 'credit' ? true : isCredit
		});
	}

	return charges;
}

export function normalizeExtractedBill(raw: unknown, rawText: string): ParsedBill {
	if (!raw || typeof raw !== 'object') {
		throw new Error('AI bill extraction returned an invalid payload.');
	}
	const obj = raw as Record<string, unknown>;

	const rawStartDate = normalizeIsoDate(obj.start_date);
	const rawEndDate = normalizeIsoDate(obj.end_date);
	if (!rawStartDate || !rawEndDate) {
		throw new Error('AI bill extraction could not determine valid start_date and end_date.');
	}
	const [startDate, endDate] =
		rawStartDate <= rawEndDate ? [rawStartDate, rawEndDate] : [rawEndDate, rawStartDate];

	let season: 'Summer' | 'Non-Summer';
	if (typeof obj.season === 'string' && /non/i.test(obj.season)) {
		season = 'Non-Summer';
	} else if (typeof obj.season === 'string' && /summer/i.test(obj.season)) {
		season = 'Summer';
	} else {
		const month = parseInt(startDate.split('-')[1] || '0', 10);
		season = month >= 6 && month <= 9 ? 'Summer' : 'Non-Summer';
	}

	const charges = normalizeCharges(obj.charges);

	const rawTotal = toOptionalFiniteNumber(obj.total_electric_billed);
	const totalBilled =
		rawTotal !== undefined ? rawTotal : charges.reduce((sum, c) => sum + c.billed_amount, 0);

	const energyKwhFromCharges = charges
		.filter((c) => c.charge_category === 'energy' && !c.is_credit)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	const intervalUsage =
		toOptionalFiniteNumber(obj.interval_usage_kwh) ??
		(energyKwhFromCharges > 0 ? Math.round(energyKwhFromCharges * 1000) / 1000 : undefined);

	const exportedKwhFromCharges = charges
		.filter(
			(c) =>
				c.is_credit &&
				c.billed_kwh != null &&
				/energy|outflow|generation credit|nem|solar/i.test(c.charge_name) &&
				!/pscr|rider|surcharge/i.test(c.charge_name)
		)
		.reduce((sum, c) => sum + (c.billed_kwh ?? 0), 0);

	const generatedUsage =
		toOptionalFiniteNumber(obj.generated_usage_kwh) ??
		(exportedKwhFromCharges > 0 ? Math.round(exportedKwhFromCharges * 1000) / 1000 : undefined);

	const creditSumFromCharges = -charges
		.filter((c) => c.charge_category === 'credit' || c.is_credit)
		.reduce((sum, c) => sum + c.billed_amount, 0);

	const generationCreditApplied =
		toOptionalFiniteNumber(obj.generation_credit_applied) ??
		(creditSumFromCharges > 0 ? Math.round(creditSumFromCharges * 100) / 100 : undefined);

	const carryForwardCredit = toOptionalFiniteNumber(obj.carry_forward_credit);
	const meterNumber =
		typeof obj.meter_number === 'string' && obj.meter_number.trim()
			? obj.meter_number.trim()
			: undefined;

	return {
		season,
		start_date: startDate,
		end_date: endDate,
		meter_number: meterNumber,
		interval_usage_kwh: intervalUsage,
		generated_usage_kwh: generatedUsage,
		total_electric_billed: Math.round(totalBilled * 100) / 100,
		generation_credit_applied: generationCreditApplied,
		carry_forward_credit: carryForwardCredit,
		charges,
		raw_text: rawText
	};
}

/**
 * Extracts structured electric utility bill data from raw text for any utility provider.
 * Uses Google Gemini (`gemini-4-hydrogen`) as primary when `geminiApiKey` is set,
 * and falls back to Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) when available.
 */
export async function extractBillWithAi(
	rawText: string,
	options: ExtractBillWithAiOptions = {}
): Promise<ExtractBillWithAiResult> {
	if (!rawText || !rawText.trim()) {
		throw new Error('Cannot extract bill: raw text is empty.');
	}

	const geminiApiKey = options.geminiApiKey?.trim();
	const aiBinding = options.aiBinding;
	let geminiError: unknown;

	if (geminiApiKey) {
		try {
			const ai = new GoogleGenAI({ apiKey: geminiApiKey });
			const response = await ai.models.generateContent({
				model: GEMINI_MODEL,
				contents: buildPrompt(rawText),
				config: {
					responseMimeType: 'application/json',
					responseSchema: BILL_RESPONSE_SCHEMA,
					thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
				}
			});

			const text = response.text;
			if (!text) {
				throw new Error('Gemini returned an empty response for bill extraction.');
			}

			const parsedJson = JSON.parse(sanitizeJsonText(text)) as unknown;
			return {
				bill: normalizeExtractedBill(parsedJson, rawText),
				parserUsed: 'gemini'
			};
		} catch (error: unknown) {
			geminiError = error;
			if (!aiBinding) {
				logError('bill_ai_gemini_failed', undefined, error);
				throw new Error('AI bill extraction failed.');
			}
		}
	}

	if (aiBinding) {
		try {
			const aiResponse = (await aiBinding.run(
				'@cf/meta/llama-3.3-70b-instruct-fp8-fast' as Parameters<Ai['run']>[0],
				{
					messages: [
						{ role: 'system', content: SYSTEM_PROMPT },
						{ role: 'user', content: buildPrompt(rawText) }
					],
					temperature: 0.1,
					max_tokens: 2048
				} as Record<string, unknown>
			)) as unknown;

			let rawJsonPayload: unknown;
			if (typeof aiResponse === 'string') {
				rawJsonPayload = JSON.parse(sanitizeJsonText(aiResponse));
			} else if (aiResponse && typeof aiResponse === 'object' && 'response' in aiResponse) {
				const inner = (aiResponse as { response: unknown }).response;
				if (typeof inner === 'string') {
					rawJsonPayload = JSON.parse(sanitizeJsonText(inner));
				} else {
					rawJsonPayload = inner;
				}
			} else {
				throw new Error('Workers AI returned an unexpected response format.');
			}

			return {
				bill: normalizeExtractedBill(rawJsonPayload, rawText),
				parserUsed: 'workers_ai'
			};
		} catch (error: unknown) {
			logError('bill_ai_extraction_failed', { hadGeminiError: Boolean(geminiError) }, error);
			if (geminiError) {
				logError('bill_ai_gemini_primary_failed', undefined, geminiError);
				throw new Error('AI bill extraction failed across both Gemini and Workers AI.');
			}
			throw new Error('AI bill extraction failed.');
		}
	}

	throw new Error(
		'AI bill extraction unavailable: neither GEMINI_API_KEY nor Workers AI binding is configured.'
	);
}
