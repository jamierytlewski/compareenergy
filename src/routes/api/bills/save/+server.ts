import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq, isNull, or } from 'drizzle-orm';
import {
	sitesTable,
	userEnergySitesTable,
	utilityBillChargesTable,
	utilityBillsTable
} from '../../../../db/schema';
import type { ParsedBill, ParsedBillCharge } from '#lib/billParser.ts';
import { calculateBillSavings } from '#lib/savingsEngine.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import {
	hasPdfMagicBytes,
	isPlainObject,
	isValidIsoDate,
	readBoundedBytes
} from '#lib/server/validation.ts';

type ParserUsed = 'regex' | 'gemini' | 'workers_ai';

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 15 * 1024 * 1024;
const MAX_JSON_NO_PDF_BYTES = 2 * 1024 * 1024;
const MAX_CHARGES = 200;
const MAX_RAW_TEXT_CHARS = 50_000;
const VALID_CHARGE_CATEGORIES = new Set(['energy', 'surcharge', 'credit', 'fee']);
const VALID_DAYS_OF_WEEK = new Set(['all', 'mon-fri']);

function normalizeParserUsed(value: unknown): ParserUsed {
	if (value === 'gemini' || value === 'workers_ai' || value === 'regex') {
		return value;
	}
	return 'regex';
}

function cleanBase64(base64: string): string {
	const trimmed = base64.trim();
	const commaIdx = trimmed.indexOf(',');
	const payload = commaIdx !== -1 ? trimmed.slice(commaIdx + 1) : trimmed;
	return payload.replace(/\s+/g, '');
}

function decodeBase64ToUint8Array(cleaned: string): Uint8Array {
	const binary = atob(cleaned);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function isOptionalFiniteNumber(value: unknown): value is number | undefined {
	return (
		value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value))
	);
}

function buildSafeBillForStorage(bill: ParsedBill, charges: ParsedBillCharge[]): ParsedBill {
	const rawText =
		typeof bill.raw_text === 'string' ? bill.raw_text.slice(0, MAX_RAW_TEXT_CHARS) : '';
	return {
		season: bill.season,
		start_date: bill.start_date,
		end_date: bill.end_date,
		meter_number: typeof bill.meter_number === 'string' ? bill.meter_number.trim() : undefined,
		interval_usage_kwh: bill.interval_usage_kwh,
		generated_usage_kwh: bill.generated_usage_kwh,
		total_electric_billed: bill.total_electric_billed,
		generation_credit_applied: bill.generation_credit_applied,
		carry_forward_credit: bill.carry_forward_credit,
		charges,
		raw_text: rawText
	};
}

async function archiveBillPdfToR2(options: {
	bucket: R2Bucket | undefined;
	userId: string;
	siteId: string;
	startDate: string;
	endDate: string;
	uploadedFile?: File | null;
	stagedR2Key?: string;
	pdfBytes?: Uint8Array | null;
}): Promise<{ r2ObjectKey: string | null; stagedKeyToDelete: string | null }> {
	const { bucket, userId, siteId, startDate, endDate, uploadedFile, stagedR2Key, pdfBytes } =
		options;
	if (!bucket) return { r2ObjectKey: null, stagedKeyToDelete: null };

	const safeStart = (startDate || 'unknown').replace(/[^0-9-]/g, '');
	const safeEnd = (endDate || 'unknown').replace(/[^0-9-]/g, '');
	const safeSite = siteId.replace(/[^A-Za-z0-9_-]/g, '_');
	const targetKey = `bills/${userId}/${safeSite}/${safeStart}_${safeEnd}_${crypto.randomUUID()}.pdf`;

	if (
		uploadedFile instanceof File &&
		(uploadedFile.name.toLowerCase().endsWith('.pdf') || uploadedFile.type === 'application/pdf')
	) {
		await bucket.put(targetKey, uploadedFile, {
			httpMetadata: { contentType: 'application/pdf' }
		});
		return { r2ObjectKey: targetKey, stagedKeyToDelete: null };
	}

	if (stagedR2Key && stagedR2Key.startsWith(`staging/${userId}/`)) {
		const stagedObj = await bucket.get(stagedR2Key);
		if (stagedObj) {
			if (stagedObj.size <= 0 || stagedObj.size > MAX_PDF_BYTES) {
				throw new Error('Staged PDF exceeds allowed size bounds');
			}
			const bytes = new Uint8Array(await stagedObj.arrayBuffer());
			if (!hasPdfMagicBytes(bytes)) {
				throw new Error('Staged object is not a valid PDF');
			}
			await bucket.put(targetKey, bytes, {
				httpMetadata: { contentType: 'application/pdf' }
			});
			return { r2ObjectKey: targetKey, stagedKeyToDelete: stagedR2Key };
		}
	}

	if (pdfBytes && pdfBytes.length > 0) {
		await bucket.put(targetKey, pdfBytes, {
			httpMetadata: { contentType: 'application/pdf' }
		});
		return { r2ObjectKey: targetKey, stagedKeyToDelete: null };
	}

	return { r2ObjectKey: null, stagedKeyToDelete: null };
}

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email || !userId) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		const contentType = request.headers.get('content-type') || '';
		const maxBytes = contentType.includes('multipart/form-data')
			? MAX_REQUEST_BYTES
			: MAX_REQUEST_BYTES;
		const rawBytes = await readBoundedBytes(request, maxBytes);
		if (rawBytes === null) {
			return json({ error: 'Request payload exceeds size limit' }, { status: 413 });
		}

		let site_id = '';
		let bill: ParsedBill | null = null;
		let pdf_filename: string | undefined;
		let staged_r2_key: string | undefined;
		let pdf_base64: string | undefined;
		let parser_used: ParserUsed = 'regex';
		let uploadedFile: File | null = null;

		if (contentType.includes('multipart/form-data')) {
			let formData: FormData;
			try {
				formData = await new Response(rawBytes, {
					headers: { 'content-type': contentType }
				}).formData();
			} catch {
				return json({ error: 'Invalid multipart form payload' }, { status: 400 });
			}

			const rawSiteId = formData.get('site_id');
			const rawBill = formData.get('bill');
			const rawFilename = formData.get('pdf_filename');
			const rawStagedKey = formData.get('staged_r2_key');
			const rawParserUsed = formData.get('parser_used');
			const rawFile = formData.get('file');

			site_id = typeof rawSiteId === 'string' ? rawSiteId.trim() : '';
			if (typeof rawBill === 'string' && rawBill.trim()) {
				try {
					const parsed = JSON.parse(rawBill);
					if (!isPlainObject(parsed)) {
						return json({ error: 'Invalid bill JSON payload' }, { status: 400 });
					}
					bill = parsed as unknown as ParsedBill;
				} catch {
					return json({ error: 'Invalid bill JSON payload' }, { status: 400 });
				}
			}
			if (typeof rawFilename === 'string' && rawFilename.trim()) {
				pdf_filename = rawFilename.trim().slice(0, 200);
			}
			if (typeof rawStagedKey === 'string' && rawStagedKey.trim()) {
				staged_r2_key = rawStagedKey.trim();
			}
			parser_used = normalizeParserUsed(rawParserUsed);
			if (rawFile instanceof File) {
				uploadedFile = rawFile;
				pdf_filename = pdf_filename || rawFile.name.slice(0, 200);
			}
		} else {
			let parsedBody: unknown;
			try {
				parsedBody = JSON.parse(new TextDecoder().decode(rawBytes));
			} catch {
				return json({ error: 'Invalid JSON request body' }, { status: 400 });
			}
			if (!isPlainObject(parsedBody)) {
				return json({ error: 'Invalid JSON request body' }, { status: 400 });
			}
			if (!parsedBody.pdf_base64 && rawBytes.byteLength > MAX_JSON_NO_PDF_BYTES) {
				return json({ error: 'Request payload exceeds size limit' }, { status: 413 });
			}
			site_id = typeof parsedBody.site_id === 'string' ? parsedBody.site_id.trim() : '';
			bill = isPlainObject(parsedBody.bill) ? (parsedBody.bill as unknown as ParsedBill) : null;
			pdf_filename =
				typeof parsedBody.pdf_filename === 'string'
					? parsedBody.pdf_filename.trim().slice(0, 200)
					: undefined;
			staged_r2_key =
				typeof parsedBody.staged_r2_key === 'string' ? parsedBody.staged_r2_key.trim() : undefined;
			pdf_base64 = parsedBody.pdf_base64 as string | undefined;
			parser_used = normalizeParserUsed(parsedBody.parser_used);
		}

		if (!site_id || !bill || !isPlainObject(bill)) {
			return json({ error: 'Missing site_id or bill payload' }, { status: 400 });
		}

		if (
			!isValidIsoDate(bill.start_date) ||
			!isValidIsoDate(bill.end_date) ||
			bill.start_date > bill.end_date
		) {
			return json(
				{ error: 'Invalid bill start_date or end_date (expected valid YYYY-MM-DD)' },
				{ status: 400 }
			);
		}
		if (bill.season !== 'Summer' && bill.season !== 'Non-Summer') {
			return json(
				{ error: 'Invalid bill season (expected Summer or Non-Summer)' },
				{ status: 400 }
			);
		}
		if (
			typeof bill.total_electric_billed !== 'number' ||
			!Number.isFinite(bill.total_electric_billed)
		) {
			return json({ error: 'total_electric_billed must be a finite number' }, { status: 400 });
		}
		if (
			!isOptionalFiniteNumber(bill.interval_usage_kwh) ||
			!isOptionalFiniteNumber(bill.generated_usage_kwh) ||
			!isOptionalFiniteNumber(bill.generation_credit_applied) ||
			!isOptionalFiniteNumber(bill.carry_forward_credit)
		) {
			return json({ error: 'Bill numeric fields must be finite numbers' }, { status: 400 });
		}

		if (bill.charges != null && !Array.isArray(bill.charges)) {
			return json({ error: 'Invalid bill charges array' }, { status: 400 });
		}
		if (bill.charges && bill.charges.length > MAX_CHARGES) {
			return json({ error: `Too many bill charges (maximum ${MAX_CHARGES})` }, { status: 400 });
		}

		const validatedCharges: ParsedBillCharge[] = [];
		for (const charge of bill.charges ?? []) {
			if (!isPlainObject(charge)) {
				return json({ error: 'Invalid bill charge entry' }, { status: 400 });
			}
			const chargeName = typeof charge.charge_name === 'string' ? charge.charge_name.trim() : '';
			if (!chargeName || chargeName.length > 200) {
				return json(
					{ error: 'Each charge requires a non-empty charge_name (<= 200 chars)' },
					{ status: 400 }
				);
			}
			const chargeCategory =
				typeof charge.charge_category === 'string' ? charge.charge_category.trim() : '';
			if (!VALID_CHARGE_CATEGORIES.has(chargeCategory)) {
				return json({ error: `Invalid charge_category for "${chargeName}"` }, { status: 400 });
			}
			const daysOfWeek =
				charge.days_of_week === undefined || charge.days_of_week === null
					? 'all'
					: typeof charge.days_of_week === 'string'
						? charge.days_of_week.trim()
						: '';
			if (!VALID_DAYS_OF_WEEK.has(daysOfWeek)) {
				return json({ error: `Invalid days_of_week for "${chargeName}"` }, { status: 400 });
			}

			const chargeStart = charge.start_date ?? bill.start_date;
			const chargeEnd = charge.end_date ?? bill.end_date;
			if (
				!isValidIsoDate(chargeStart) ||
				!isValidIsoDate(chargeEnd) ||
				chargeStart > chargeEnd ||
				chargeStart < bill.start_date ||
				chargeEnd > bill.end_date
			) {
				return json(
					{
						error: `Invalid dates for charge "${chargeName}"; charge dates must stay within the bill period`
					},
					{ status: 400 }
				);
			}

			if (
				!isOptionalFiniteNumber(charge.rate) ||
				!isOptionalFiniteNumber(charge.fixed_amount) ||
				!isOptionalFiniteNumber(charge.billed_kwh) ||
				typeof charge.billed_amount !== 'number' ||
				!Number.isFinite(charge.billed_amount)
			) {
				return json(
					{ error: `Invalid numeric amount or rate for charge "${chargeName}"` },
					{ status: 400 }
				);
			}

			validatedCharges.push({
				charge_category: chargeCategory as ParsedBillCharge['charge_category'],
				charge_name: chargeName,
				start_date: chargeStart,
				end_date: chargeEnd,
				start_time: typeof charge.start_time === 'string' ? charge.start_time.trim() : undefined,
				end_time: typeof charge.end_time === 'string' ? charge.end_time.trim() : undefined,
				is_all_day: Boolean(charge.is_all_day ?? true),
				days_of_week: daysOfWeek as ParsedBillCharge['days_of_week'],
				rate: charge.rate ?? undefined,
				fixed_amount: charge.fixed_amount ?? undefined,
				billed_kwh: charge.billed_kwh ?? undefined,
				billed_amount: charge.billed_amount,
				is_credit: Boolean(charge.is_credit)
			});
		}

		if (uploadedFile) {
			if (uploadedFile.size > MAX_PDF_BYTES) {
				return json({ error: 'PDF file exceeds 10 MB limit' }, { status: 413 });
			}
			const header = new Uint8Array(await uploadedFile.slice(0, 5).arrayBuffer());
			if (!hasPdfMagicBytes(header)) {
				return json({ error: 'Invalid PDF file (missing %PDF- header)' }, { status: 400 });
			}
		}

		let decodedPdfBytes: Uint8Array | null = null;
		if (pdf_base64 != null) {
			if (typeof pdf_base64 !== 'string') {
				return json({ error: 'Invalid pdf_base64 payload' }, { status: 400 });
			}
			if (pdf_base64.trim()) {
				const cleaned = cleanBase64(pdf_base64);
				const estimatedBytes = Math.ceil((cleaned.length * 3) / 4);
				if (estimatedBytes > MAX_PDF_BYTES) {
					return json({ error: 'PDF payload exceeds 10 MB limit' }, { status: 413 });
				}
				try {
					decodedPdfBytes = decodeBase64ToUint8Array(cleaned);
				} catch {
					return json({ error: 'Invalid base64 PDF payload' }, { status: 400 });
				}
				if (decodedPdfBytes.length > MAX_PDF_BYTES) {
					return json({ error: 'PDF payload exceeds 10 MB limit' }, { status: 413 });
				}
				if (!hasPdfMagicBytes(decodedPdfBytes)) {
					return json({ error: 'Invalid PDF payload (missing %PDF- header)' }, { status: 400 });
				}
			}
		}

		const db = getDb();

		const [legacySites, unifiedSites] = await Promise.all([
			db
				.select()
				.from(userEnergySitesTable)
				.where(
					and(eq(userEnergySitesTable.user_email, email), eq(userEnergySitesTable.site_id, site_id))
				),
			db
				.select()
				.from(sitesTable)
				.where(
					and(
						eq(sitesTable.user_id, userId),
						or(eq(sitesTable.id, site_id), eq(sitesTable.tesla_site_id, site_id))
					)
				)
		]);

		if (legacySites.length === 0 && unifiedSites.length === 0) {
			return json({ error: 'Forbidden: site not owned by current user' }, { status: 403 });
		}

		let r2ObjectKey: string | null = null;
		let stagedKeyToDelete: string | null = null;
		try {
			const archived = await archiveBillPdfToR2({
				bucket: env?.BILLS_BUCKET,
				userId,
				siteId: site_id,
				startDate: bill.start_date,
				endDate: bill.end_date,
				uploadedFile,
				stagedR2Key: staged_r2_key,
				pdfBytes: decodedPdfBytes
			});
			r2ObjectKey = archived.r2ObjectKey;
			stagedKeyToDelete = archived.stagedKeyToDelete;
		} catch (r2Err) {
			logWarn('bill_pdf_r2_archive_failed', { siteId: site_id }, r2Err);
		}

		const billForStorage = buildSafeBillForStorage(bill, validatedCharges);
		const safeMeterNumber = billForStorage.meter_number ?? null;

		// Check for an existing statement covering the exact same period for this site & user
		const existingPeriodBills = await db
			.select()
			.from(utilityBillsTable)
			.where(
				and(
					eq(utilityBillsTable.site_id, site_id),
					eq(utilityBillsTable.start_date, bill.start_date),
					eq(utilityBillsTable.end_date, bill.end_date),
					or(eq(utilityBillsTable.user_email, email), isNull(utilityBillsTable.user_email))
				)
			);
		const existingBill = existingPeriodBills.find((b) => {
			if (b.meter_number && safeMeterNumber) {
				return b.meter_number.trim() === safeMeterNumber;
			}
			return true;
		});

		let billId: number | undefined;
		let supersededR2Key: string | null = null;
		let createdNewRow = false;
		const CHARGE_CHUNK_SIZE = 6;

		try {
			if (existingBill) {
				billId = existingBill.id;
				const nextR2Key = r2ObjectKey ?? existingBill.r2_object_key ?? null;
				if (
					r2ObjectKey &&
					existingBill.r2_object_key &&
					existingBill.r2_object_key !== r2ObjectKey
				) {
					supersededR2Key = existingBill.r2_object_key;
				}

				const updateBillStmt = db
					.update(utilityBillsTable)
					.set({
						user_email: email,
						season: bill.season,
						meter_number: safeMeterNumber,
						interval_usage_kwh: bill.interval_usage_kwh ?? null,
						generated_usage_kwh: bill.generated_usage_kwh ?? null,
						total_electric_billed: bill.total_electric_billed,
						generation_credit_applied: bill.generation_credit_applied ?? null,
						carry_forward_credit: bill.carry_forward_credit ?? null,
						pdf_filename: pdf_filename ?? existingBill.pdf_filename,
						r2_object_key: nextR2Key,
						parser_used,
						raw_extracted_json: JSON.stringify(billForStorage)
					})
					.where(eq(utilityBillsTable.id, billId));
				const deleteChargesStmt = db
					.delete(utilityBillChargesTable)
					.where(eq(utilityBillChargesTable.bill_id, billId));

				const batchStatements: unknown[] = [updateBillStmt, deleteChargesStmt];
				if (validatedCharges.length > 0) {
					const chargeRows = validatedCharges.map((c) => ({
						bill_id: billId!,
						charge_category: c.charge_category,
						charge_name: c.charge_name,
						start_date: c.start_date ?? bill.start_date,
						end_date: c.end_date ?? bill.end_date,
						start_time: c.start_time,
						end_time: c.end_time,
						is_all_day: c.is_all_day ? 1 : 0,
						days_of_week: c.days_of_week,
						rate: c.rate,
						fixed_amount: c.fixed_amount,
						billed_kwh: c.billed_kwh,
						billed_amount: c.billed_amount,
						is_credit: c.is_credit ? 1 : 0
					}));
					for (let i = 0; i < chargeRows.length; i += CHARGE_CHUNK_SIZE) {
						batchStatements.push(
							db.insert(utilityBillChargesTable).values(chargeRows.slice(i, i + CHARGE_CHUNK_SIZE))
						);
					}
				}
				await db.batch(batchStatements as unknown as Parameters<typeof db.batch>[0]);
			} else {
				const insertResult = await db
					.insert(utilityBillsTable)
					.values({
						site_id,
						user_email: email,
						start_date: bill.start_date,
						end_date: bill.end_date,
						season: bill.season,
						meter_number: safeMeterNumber,
						interval_usage_kwh: bill.interval_usage_kwh,
						generated_usage_kwh: bill.generated_usage_kwh,
						total_electric_billed: bill.total_electric_billed,
						generation_credit_applied: bill.generation_credit_applied,
						carry_forward_credit: bill.carry_forward_credit,
						pdf_filename,
						r2_object_key: r2ObjectKey,
						parser_used,
						raw_extracted_json: JSON.stringify(billForStorage)
					})
					.returning({ id: utilityBillsTable.id });

				billId = insertResult[0]?.id;
				if (!billId) {
					throw new Error('Failed to insert utility bill record');
				}
				createdNewRow = true;

				if (validatedCharges.length > 0) {
					const chargeRows = validatedCharges.map((c) => ({
						bill_id: billId!,
						charge_category: c.charge_category,
						charge_name: c.charge_name,
						start_date: c.start_date ?? bill.start_date,
						end_date: c.end_date ?? bill.end_date,
						start_time: c.start_time,
						end_time: c.end_time,
						is_all_day: c.is_all_day ? 1 : 0,
						days_of_week: c.days_of_week,
						rate: c.rate,
						fixed_amount: c.fixed_amount,
						billed_kwh: c.billed_kwh,
						billed_amount: c.billed_amount,
						is_credit: c.is_credit ? 1 : 0
					}));
					const statements = [];
					for (let i = 0; i < chargeRows.length; i += CHARGE_CHUNK_SIZE) {
						statements.push(
							db.insert(utilityBillChargesTable).values(chargeRows.slice(i, i + CHARGE_CHUNK_SIZE))
						);
					}
					if (statements.length === 1) {
						await statements[0];
					} else {
						await db.batch(statements as unknown as Parameters<typeof db.batch>[0]);
					}
				}
			}
		} catch (dbErr) {
			if (createdNewRow && billId != null) {
				await db
					.delete(utilityBillsTable)
					.where(eq(utilityBillsTable.id, billId))
					.catch((cleanupErr) => logWarn('bill_partial_cleanup_failed', { billId }, cleanupErr));
			}
			if (r2ObjectKey && env?.BILLS_BUCKET) {
				await env.BILLS_BUCKET.delete(r2ObjectKey).catch((cleanupErr) =>
					logWarn('bill_r2_rollback_failed', { r2ObjectKey }, cleanupErr)
				);
			}
			throw dbErr;
		}

		if (supersededR2Key && env?.BILLS_BUCKET) {
			await env.BILLS_BUCKET.delete(supersededR2Key).catch((cleanupErr) =>
				logWarn('bill_superseded_r2_delete_failed', { supersededR2Key }, cleanupErr)
			);
		}
		if (stagedKeyToDelete && env?.BILLS_BUCKET) {
			await env.BILLS_BUCKET.delete(stagedKeyToDelete).catch((cleanupErr) =>
				logWarn('bill_staged_r2_delete_failed', { stagedKeyToDelete }, cleanupErr)
			);
		}

		let savings = null;
		try {
			savings = await calculateBillSavings(
				db,
				billId,
				site_id,
				unifiedSites[0]?.timezone || undefined,
				{ teslaSiteId: unifiedSites[0]?.tesla_site_id || site_id }
			);
		} catch (calcErr: unknown) {
			logWarn('bill_savings_immediate_calc_failed', { billId, siteId: site_id }, calcErr);
		}

		return json({
			success: true,
			billId,
			r2_object_key: r2ObjectKey,
			parser_used,
			savings
		});
	} catch (err: unknown) {
		logError('bill_save_failed', undefined, err);
		return json({ error: 'Failed to save bill' }, { status: 500 });
	}
};
