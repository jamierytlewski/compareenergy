import { ThinkingLevel } from '@google/genai';
import { describe, it, expect, vi, beforeEach } from 'vite-plus/test';

const { generateContentMock, googleGenAiConstructorMock } = vi.hoisted(() => ({
	generateContentMock: vi.fn(),
	googleGenAiConstructorMock: vi.fn()
}));

vi.mock('@google/genai', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@google/genai')>();
	class MockGoogleGenAI {
		models = {
			generateContent: generateContentMock
		};
		constructor(opts: unknown) {
			googleGenAiConstructorMock(opts);
		}
	}
	return {
		...actual,
		GoogleGenAI: MockGoogleGenAI
	};
});

import { extractBillWithAi } from './aiBillExtractor';

describe('aiBillExtractor', () => {
	beforeEach(() => {
		generateContentMock.mockReset();
		googleGenAiConstructorMock.mockReset();
	});

	it('uses Google Gemini as primary extractor with structured JSON schema', async () => {
		const geminiPayload = {
			season: 'Summer',
			start_date: '2026-07-01',
			end_date: '2026-07-31',
			meter_number: 'PGE-998877',
			interval_usage_kwh: 412.5,
			generated_usage_kwh: 185.0,
			total_electric_billed: 94.32,
			generation_credit_applied: 22.15,
			carry_forward_credit: 10.5,
			charges: [
				{
					charge_category: 'energy',
					charge_name: 'Peak TOU (4pm-9pm)',
					start_date: '2026-07-01',
					end_date: '2026-07-31',
					start_time: '16:00',
					end_time: '21:00',
					is_all_day: false,
					days_of_week: 'mon-fri',
					rate: 0.42,
					billed_kwh: 80,
					billed_amount: 33.6,
					is_credit: false
				},
				{
					charge_category: 'energy',
					charge_name: 'Off-Peak TOU',
					is_all_day: true,
					days_of_week: 'all',
					rate: 0.24,
					billed_kwh: 332.5,
					billed_amount: 79.8,
					is_credit: false
				},
				{
					charge_category: 'credit',
					charge_name: 'NEM Export Credit',
					is_all_day: true,
					days_of_week: 'all',
					rate: 0.1197,
					billed_kwh: 185.0,
					billed_amount: -22.15,
					is_credit: true
				},
				{
					charge_category: 'fee',
					charge_name: 'Customer Charge',
					is_all_day: true,
					days_of_week: 'all',
					fixed_amount: 3.07,
					billed_amount: 3.07,
					is_credit: false
				}
			]
		};

		generateContentMock.mockResolvedValue({
			text: JSON.stringify(geminiPayload)
		});

		const result = await extractBillWithAi('PG&E Summer Statement 07/01/2026 - 07/31/2026', {
			geminiApiKey: 'test-gemini-key'
		});

		expect(googleGenAiConstructorMock).toHaveBeenCalledWith({ apiKey: 'test-gemini-key' });
		expect(generateContentMock).toHaveBeenCalledTimes(1);
		expect(generateContentMock.mock.calls[0][0].model).toBe('gemini-4-hydrogen');
		expect(generateContentMock.mock.calls[0][0].config.temperature).toBeUndefined();
		expect(generateContentMock.mock.calls[0][0].config.thinkingConfig).toEqual({
			thinkingLevel: ThinkingLevel.MEDIUM
		});
		expect(result.parserUsed).toBe('gemini');
		expect(result.bill.season).toBe('Summer');
		expect(result.bill.start_date).toBe('2026-07-01');
		expect(result.bill.end_date).toBe('2026-07-31');
		expect(result.bill.meter_number).toBe('PGE-998877');
		expect(result.bill.total_electric_billed).toBe(94.32);
		expect(result.bill.generated_usage_kwh).toBe(185);
		expect(result.bill.charges).toHaveLength(4);
		expect(result.bill.charges[0].start_date).toBe('2026-07-01');
		expect(result.bill.charges[0].end_date).toBe('2026-07-31');
		expect(result.bill.charges[0].start_time).toBe('16:00');
		expect(result.bill.charges[2].is_credit).toBe(true);
	});

	it('falls back to Cloudflare Workers AI when geminiApiKey is unset and strips markdown fences', async () => {
		const workersAiResponse = `Here is the parsed JSON:
\`\`\`json
{
  "season": "Non-Summer",
  "start_date": "01/01/2026",
  "end_date": "01/31/2026",
  "meter_number": "DTE-12345",
  "total_electric_billed": 78.45,
  "charges": [
    {
      "charge_category": "energy",
      "charge_name": "D1.11 Off-Peak",
      "is_all_day": true,
      "days_of_week": "all",
      "rate": 0.165,
      "billed_kwh": 400,
      "billed_amount": 66.0,
      "is_credit": false
    },
    {
      "charge_category": "fee",
      "charge_name": "Service Charge",
      "is_all_day": true,
      "days_of_week": "all",
      "fixed_amount": 12.45,
      "billed_amount": 12.45,
      "is_credit": false
    }
  ]
}
\`\`\``;

		const runMock = vi.fn().mockResolvedValue({ response: workersAiResponse });
		const fakeAi = { run: runMock } as unknown as Ai;

		const result = await extractBillWithAi('DTE Energy Statement Jan 2026', {
			aiBinding: fakeAi
		});

		expect(runMock).toHaveBeenCalledTimes(1);
		expect(runMock.mock.calls[0][0]).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast');
		expect(result.parserUsed).toBe('workers_ai');
		expect(result.bill.season).toBe('Non-Summer');
		expect(result.bill.start_date).toBe('2026-01-01');
		expect(result.bill.end_date).toBe('2026-01-31');
		expect(result.bill.interval_usage_kwh).toBe(400);
		expect(result.bill.total_electric_billed).toBe(78.45);
	});

	it('falls back to Cloudflare Workers AI when Gemini rejects the request', async () => {
		generateContentMock.mockRejectedValue(
			new Error('models/gemini-2.5-flash is no longer available to new users')
		);
		const runMock = vi.fn().mockResolvedValue({
			response: JSON.stringify({
				season: 'Summer',
				start_date: '2026-07-01',
				end_date: '2026-07-31',
				total_electric_billed: 69.37,
				charges: [
					{
						charge_category: 'energy',
						charge_name: 'Off-Peak Energy',
						is_all_day: true,
						days_of_week: 'all',
						billed_amount: 69.37,
						is_credit: false
					}
				]
			})
		});

		const result = await extractBillWithAi('Utility bill text', {
			geminiApiKey: 'test-gemini-key',
			aiBinding: { run: runMock } as unknown as Ai
		});

		expect(generateContentMock).toHaveBeenCalledTimes(1);
		expect(runMock).toHaveBeenCalledTimes(1);
		expect(result.parserUsed).toBe('workers_ai');
		expect(result.bill.total_electric_billed).toBe(69.37);
	});

	it('throws a clear error when neither Gemini nor Workers AI is configured', async () => {
		await expect(extractBillWithAi('Some utility bill text')).rejects.toThrow(
			/neither GEMINI_API_KEY nor Workers AI binding/i
		);
	});
});
