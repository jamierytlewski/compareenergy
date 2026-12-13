import { describe, it, expect } from 'vite-plus/test';
import {
	assessBillParseConfidence,
	extractTextFromPdf,
	parseConsumersEnergyBill
} from './billParser';

function createMinimalPdf(textContent: string): Uint8Array {
	const safe = textContent.replace(/[()\\]/g, '\\$&');
	const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${safe}) Tj\nET`;
	const objects = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
		'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
		`4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
		'5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
	];

	let pdf = '%PDF-1.4\n';
	const offsets: number[] = [0];
	for (const obj of objects) {
		offsets.push(pdf.length);
		pdf += obj;
	}
	const xrefOffset = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objects.length; i++) {
		pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
	return new TextEncoder().encode(pdf);
}

describe('parseConsumersEnergyBill', () => {
	it('correctly parses Consumers Energy Summer bill text', () => {
		const sampleBill = `Summer(Billed 07/31/2026 - 08/30/2026)
On-Peak Energy (2pm- 7pm) 0.371@ 0.151904 $0.06
Off-Peak Energy 239.315@ 0.103970 $24.88
Other Charges
PSCR 239.686@ 0.014560 $3.49
System Access $8.00
Deferral Surcharge 239.686@ 0.001221 $0.29
IRM Surcharge 239.686@ 0.000699 $0.17
Distribution 239.686@ 0.093333 $22.37
FCM Incentive 239.686@ 0.000243 $0.06
Other Surcharges 239.686@ 0.004617 $1.11
Power Plant Securitization 239.686@ 0.001156 $0.28
Karn 1&2 Securitization Charge 239.686@ 0.004049 $0.97
DR Surcharge 239.686@ 0.002224 $0.53
Low-Income Assist Fund $1.50
Total Electric $63.71`;

		const parsed = parseConsumersEnergyBill(sampleBill);

		expect(parsed.season).toBe('Summer');
		expect(parsed.start_date).toBe('2026-07-31');
		expect(parsed.end_date).toBe('2026-08-30');
		expect(parsed.total_electric_billed).toBe(63.71);

		const onPeak = parsed.charges.find((c) => c.charge_name.includes('On-Peak'));
		expect(onPeak).toBeDefined();
		expect(onPeak?.rate).toBe(0.151904);
		expect(onPeak?.start_time).toBe('14:00');
		expect(onPeak?.end_time).toBe('19:00');
		expect(onPeak?.days_of_week).toBe('mon-fri');
		expect(onPeak?.is_all_day).toBe(false);
		expect(onPeak?.charge_category).toBe('energy');

		const offPeak = parsed.charges.find((c) => c.charge_name.includes('Off-Peak'));
		expect(offPeak).toBeDefined();
		expect(offPeak?.rate).toBe(0.10397);
		expect(offPeak?.is_all_day).toBe(true);
		expect(offPeak?.charge_category).toBe('energy');

		const pscr = parsed.charges.find((c) => c.charge_name === 'PSCR');
		expect(pscr).toBeDefined();
		expect(pscr?.rate).toBe(0.01456);
		expect(pscr?.charge_category).toBe('surcharge');

		const systemAccess = parsed.charges.find((c) => c.charge_name === 'System Access');
		expect(systemAccess).toBeDefined();
		expect(systemAccess?.fixed_amount).toBe(8.0);
		expect(systemAccess?.charge_category).toBe('fee');

		const confidence = assessBillParseConfidence(parsed, sampleBill);
		expect(confidence.highConfidence).toBe(true);
		expect(confidence.reasons).toEqual([]);
	});

	it('preserves a full bill period and both rate ranges across the summer boundary', () => {
		const bill = `Self Generated Outflow
ON Peak Energy Summer 1.000@ 0.151904 $0.15-
Off Peak Energy Summer 2.000@ 0.103970 $0.21-
Energy Winter 3.000@ 0.082996 $0.25-
PSCR 6.000@ 0.013370 $0.08-
Total Generation Credit $0.69-
Service Dates: 05/04/2026 - 06/02/2026
Electric Charges
Non-Summer(Billed 05/04/2026 - 05/31/2026)
Energy Charges 30.327@ 0.082996 $2.52
Summer(Billed 06/01/2026 - 06/02/2026)
On-Peak Energy (2pm- 7pm) 0.016@ 0.151904 $0.00
Off-Peak Energy 0.081@ 0.103970 $0.01
Other Charges
PSCR 30.424@ 0.013370 $0.41
Distribution 30.424@ 0.093333 $2.84
System Access $8.00
Total Electric $13.09`;

		const parsed = parseConsumersEnergyBill(bill);

		expect(parsed.season).toBe('Non-Summer');
		expect(parsed.start_date).toBe('2026-05-04');
		expect(parsed.end_date).toBe('2026-06-02');
		expect(parsed.interval_usage_kwh).toBe(30.424);
		expect(parsed.charges.find((charge) => charge.charge_name === 'Energy Charges')).toMatchObject({
			start_date: '2026-05-04',
			end_date: '2026-05-31',
			rate: 0.082996
		});
		expect(parsed.charges.find((charge) => charge.charge_name.includes('On-Peak'))).toMatchObject({
			start_date: '2026-06-01',
			end_date: '2026-06-02',
			rate: 0.151904
		});
		expect(
			parsed.charges.find((charge) => charge.charge_name === 'Distribution')
		).not.toHaveProperty('start_date');
		expect(parsed.charges.find((charge) => charge.charge_name === 'Energy Winter')).toMatchObject({
			start_date: '2026-05-04',
			end_date: '2026-05-31',
			is_credit: true
		});
		expect(
			parsed.charges.find((charge) => charge.charge_name === 'ON Peak Energy Summer')
		).toMatchObject({
			start_date: '2026-06-01',
			end_date: '2026-06-02',
			is_credit: true
		});
		expect(assessBillParseConfidence(parsed, bill).highConfidence).toBe(true);
	});

	it('keeps the one-day summer segment before the non-summer period', () => {
		const bill = `Service Dates: 09/30/2026 - 10/29/2026
Summer(Billed 09/30/2026 - 09/30/2026)
On-Peak Energy (2pm- 7pm) 0.023@ 0.151904 $0.00
Off-Peak Energy 7.203@ 0.103970 $0.75
Non-Summer(Billed 10/01/2026 - 10/29/2026)
Energy Charges 149.153@ 0.082996 $12.38
Other Charges
PSCR 156.379@ 0.014560 $2.28
Total Electric $15.41`;

		const parsed = parseConsumersEnergyBill(bill);

		expect(parsed.start_date).toBe('2026-09-30');
		expect(parsed.end_date).toBe('2026-10-29');
		expect(parsed.season).toBe('Non-Summer');
		expect(parsed.charges.find((charge) => charge.charge_name.includes('Off-Peak'))).toMatchObject({
			start_date: '2026-09-30',
			end_date: '2026-09-30'
		});
		expect(parsed.charges.find((charge) => charge.charge_name === 'Energy Charges')).toMatchObject({
			start_date: '2026-10-01',
			end_date: '2026-10-29'
		});
	});

	it('captures outflow generation credit kWh and marks low confidence on non-Consumers bills', () => {
		const nonConsumersBill = `PG&E Energy Statement
Service Period: 07/01/2026 to 07/31/2026
Total Electric Charges Due: $142.18
Tier 1 Baseline Usage 320 kWh at $0.34/kWh`;

		const parsed = parseConsumersEnergyBill(nonConsumersBill);
		const confidence = assessBillParseConfidence(parsed, nonConsumersBill);

		expect(confidence.highConfidence).toBe(false);
		expect(confidence.reasons.length).toBeGreaterThanOrEqual(2);
	});

	it('ignores account summary amounts outside the bounded electric charge section', () => {
		const bill = `Account Number 123456789
Current Amount Due $751,416.62
Payment Received -$800.00
Summer(Billed 08/01/2026 - 08/31/2026)
On-Peak Energy (2pm- 7pm) 0.371@ 0.151904 $0.06
Off-Peak Energy 239.315@ 0.103970 $24.88
System Access $8.00
Distribution 239.686@ 0.093333 $22.37
Total Electric $55.31
Balance Forward $751,361.31`;

		const parsed = parseConsumersEnergyBill(bill);
		const confidence = assessBillParseConfidence(parsed, bill);
		const chargesSum = parsed.charges.reduce((sum, charge) => sum + charge.billed_amount, 0);

		expect(parsed.charges.map((charge) => charge.charge_name)).toEqual([
			'On-Peak Energy (2pm- 7pm)',
			'Off-Peak Energy',
			'System Access',
			'Distribution'
		]);
		expect(chargesSum).toBeCloseTo(55.31, 2);
		expect(parsed.total_electric_billed).toBe(55.31);
		expect(confidence.highConfidence).toBe(true);
	});

	it('includes trailing-minus self-generated outflow credits in the electric total', () => {
		const bill = `Self Generated Outflow
ON Peak Energy Summer                         8.073@ 0.151904-                 $1.23-
Off Peak Energy Summer                        3.628@ 0.103970-                 $0.38-
PSCR                                         11.701@ 0.014560-                 $0.17-
Total Generation Credit                                                        $1.78-
Generation Credit Applied                                                      $1.78-
Carry Forward Credit                                                           $0.00
Electric Charges
Summer(Billed 08/31/2026 - 09/29/2026)
On-Peak Energy (2pm- 7pm) 0.511@ 0.151904 $0.08
Off-Peak Energy 271.832@ 0.103970 $28.26
Other Charges
PSCR 272.343@ 0.014560 $3.97
System Access $8.00
Deferral Surcharge 272.343@ 0.001221 $0.33
IRM Surcharge 272.343@ 0.000699 $0.19
Distribution 272.343@ 0.093333 $25.42
FCM Incentive 272.343@ 0.000243 $0.07
Other Surcharges 272.343@ 0.004617 $1.26
Power Plant Securitization 272.343@ 0.001156 $0.31
Karn 1&2 Securitization Charge 272.343@ 0.004237 $1.15
DR Surcharge 272.343@ 0.002224 $0.61
Low-Income Assist Fund $1.50
Total Electric $69.37`;

		const parsed = parseConsumersEnergyBill(bill);
		const confidence = assessBillParseConfidence(parsed, bill);
		const credits = parsed.charges.filter((charge) => charge.is_credit);
		const chargesSum = parsed.charges.reduce((sum, charge) => sum + charge.billed_amount, 0);

		expect(credits.map((charge) => charge.billed_amount)).toEqual([-1.23, -0.38, -0.17]);
		expect(credits.every((charge) => charge.charge_category === 'credit')).toBe(true);
		expect(parsed.generated_usage_kwh).toBeCloseTo(11.701, 3);
		expect(parsed.generation_credit_applied).toBe(1.78);
		expect(chargesSum).toBeCloseTo(69.37, 2);
		expect(parsed.total_electric_billed).toBe(69.37);
		expect(confidence.highConfidence).toBe(true);
	});

	it('extracts text from a PDF buffer using unpdf extractText', async () => {
		const pdfBytes = createMinimalPdf('Consumers Energy Total Electric $63.71');
		const text = await extractTextFromPdf(pdfBytes);

		expect(text).toContain('Consumers Energy');
		expect(text).toContain('$63.71');
	});

	it('parses negative credits like -$10.27, comma thousands, and preserves explicit $0.00 total', () => {
		const creditBill = `Non-Summer(Billed 03/01/2026 - 03/31/2026)
Off-Peak Energy 1,200.5@ 0.085252 $102.34
Generation Credit 120.5@ 0.085252 -$10.27
Adjustment -$5.00
Distribution 1,200.5@ 0.093333 $1,120.47
Total Electric $0.00`;

		const parsed = parseConsumersEnergyBill(creditBill);

		const genCredit = parsed.charges.find((c) => c.charge_name === 'Generation Credit');
		expect(genCredit).toBeDefined();
		expect(genCredit?.billed_kwh).toBe(120.5);
		expect(genCredit?.rate).toBe(0.085252);
		expect(genCredit?.billed_amount).toBe(-10.27);
		expect(genCredit?.is_credit).toBe(true);
		expect(genCredit?.charge_category).toBe('credit');

		const adj = parsed.charges.find((c) => c.charge_name === 'Adjustment');
		expect(adj?.billed_amount).toBe(-5);

		const dist = parsed.charges.find((c) => c.charge_name === 'Distribution');
		expect(dist?.billed_kwh).toBe(1200.5);
		expect(dist?.billed_amount).toBe(1120.47);

		// Explicit Total Electric $0.00 must be preserved instead of falling back to sum of charges;
		// non-solar "Adjustment -$5.00" must NOT be counted as solar generation_credit_applied.
		expect(parsed.total_electric_billed).toBe(0);
		expect(parsed.generation_credit_applied).toBe(10.27);
		expect(adj?.is_credit).toBe(false);
		expect(adj?.charge_category).toBe('fee');
	});

	it('separates Generation Credit Applied from Carry Forward Credit and keeps negative Other Charges as import surcharges', () => {
		const bill = `Self Generated Outflow
ON Peak Energy Summer 200.000@ 0.151904- $30.38-
Off Peak Energy Summer 400.000@ 0.103970- $41.59-
PSCR 600.000@ 0.013380- $8.03-
Total Generation Credit $80.00-
Generation Credit Applied $60.00-
Carry Forward Credit $20.00
Electric Charges
Summer(Billed 06/01/2026 - 06/30/2026)
Off-Peak Energy 300.000@ 0.103970 $31.19
Other Charges
Distribution 300.000@ 0.098000 $29.40
Refund Surcharge 300.000@ 0.001967- $0.59-
System Access $8.00
Total Electric $8.00`;

		const parsed = parseConsumersEnergyBill(bill);

		expect(parsed.generation_credit_applied).toBe(60);
		expect(parsed.carry_forward_credit).toBe(20);
		expect(parsed.total_electric_billed).toBe(8);

		const refundSurcharge = parsed.charges.find((c) => c.charge_name === 'Refund Surcharge');
		expect(refundSurcharge).toMatchObject({
			charge_category: 'surcharge',
			is_credit: false,
			rate: -0.001967,
			billed_amount: -0.59
		});
	});

	it('handles long-digit non-matching lines without ReDoS and skips lines over 500 chars', () => {
		const evilLine = `Some Charge ${'9'.repeat(120)} @ ${'1'.repeat(120)} not-a-price`;
		const overLimitLine = `Overlong Charge ${'1'.repeat(520)} $12.34`;
		const bill = `Summer(Billed 08/01/2026 - 08/31/2026)
${evilLine}
${overLimitLine}
Off-Peak Energy 100.000@ 0.100000 $10.00
Total Electric $10.00`;

		const start = performance.now();
		const parsed = parseConsumersEnergyBill(bill);
		const elapsedMs = performance.now() - start;

		expect(elapsedMs).toBeLessThan(200);
		expect(parsed.charges).toHaveLength(1);
		expect(parsed.charges[0].charge_name).toBe('Off-Peak Energy');
	});

	it('excludes PSCR/rider/surcharge credits from generated_usage_kwh and parses trailing-minus Total Electric', () => {
		const bill = `Self Generated Outflow
Off Peak Energy Summer 25.000@ 0.103970 $2.60-
PSCR Outflow Credit 25.000@ 0.014560- $0.36-
Outflow Rider Credit 25.000@ 0.002000- $0.05-
Total Generation Credit $3.01-
Electric Charges
Summer(Billed 08/01/2026 - 08/31/2026)
Off-Peak Energy 10.000@ 0.103970 $1.04
Total Electric $1.97-`;

		const parsed = parseConsumersEnergyBill(bill);

		expect(parsed.generated_usage_kwh).toBe(25);
		expect(parsed.total_electric_billed).toBe(-1.97);
	});

	it('bounds SEASON_BILLED_REGEX against polynomial ReDoS on repeated season keywords', () => {
		const adversarialText = `${'Summer '.repeat(50000)}\nTotal Electric $10.00`;
		const start = performance.now();
		parseConsumersEnergyBill(adversarialText);
		const elapsedMs = performance.now() - start;
		expect(elapsedMs).toBeLessThan(200);
	});
});
