import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import {
	assessBillParseConfidence,
	extractTextFromPdf,
	parseConsumersEnergyBill
} from '#lib/billParser.ts';
import { extractBillWithAi } from '#lib/server/aiBillExtractor.ts';
import { logError, logWarn } from '#lib/server/log.ts';

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;

/**
 * Reads a request body incrementally up to `maxBytes`, cancelling the stream
 * immediately if the payload exceeds the limit (guards against chunked requests without Content-Length).
 */
async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
	if (!request.body) return '';
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (totalBytes + value.byteLength > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			chunks.push(value);
			totalBytes += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}

	const combined = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(combined);
}

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		if (!locals.user?.email || !locals.user?.id) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		const contentType = request.headers.get('content-type') || '';
		const rawContentLength = request.headers.get('content-length');
		if (rawContentLength !== null) {
			const contentLength = Number(rawContentLength);
			const isMultipart = contentType.includes('multipart/form-data');
			const maxBytes = isMultipart ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
			if (Number.isFinite(contentLength) && contentLength > maxBytes) {
				return json(
					{
						error: isMultipart
							? 'Request payload exceeds 10 MB limit'
							: 'Bill text payload exceeds 512 KB limit'
					},
					{ status: 400 }
				);
			}
		}

		let text = '';
		let filename: string | undefined = undefined;
		let forceAi = false;
		let stagedR2Key: string | undefined = undefined;
		let isPdfUpload = false;

		if (contentType.includes('multipart/form-data')) {
			const formData = await request.formData();
			const file = formData.get('file');
			const directText = formData.get('text');
			const rawForceAi = formData.get('forceAi') ?? formData.get('force_ai');
			forceAi = rawForceAi === 'true' || rawForceAi === '1';

			if (typeof directText === 'string' && directText.trim()) {
				text = directText;
			} else if (file instanceof File) {
				filename = file.name;
				if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
					isPdfUpload = true;
					if (file.size > MAX_PDF_BYTES) {
						return json({ error: 'PDF file exceeds 10 MB limit' }, { status: 400 });
					}
					const arrayBuffer = await file.arrayBuffer();
					text = await extractTextFromPdf(arrayBuffer);

					if (env?.BILLS_BUCKET) {
						try {
							const key = `staging/${locals.user.id}/${crypto.randomUUID()}.pdf`;
							await env.BILLS_BUCKET.put(key, arrayBuffer, {
								httpMetadata: { contentType: 'application/pdf' },
								customMetadata: {
									userId: locals.user.id,
									originalFilename: file.name
								}
							});
							stagedR2Key = key;
						} catch (r2Err) {
							logWarn('bill_parse_r2_staging_failed', { userId: locals.user.id }, r2Err);
						}
					}
				} else {
					if (file.size > MAX_TEXT_BYTES) {
						return json({ error: 'Text file exceeds 512 KB limit' }, { status: 400 });
					}
					text = await file.text();
				}
			}
		} else if (contentType.includes('application/json')) {
			const rawBody = await readBoundedText(request, MAX_TEXT_BYTES);
			if (rawBody === null) {
				return json({ error: 'Bill text exceeds 512 KB limit' }, { status: 400 });
			}
			let body: {
				text?: string;
				forceAi?: boolean;
				force_ai?: boolean;
			};
			try {
				body = JSON.parse(rawBody) as typeof body;
			} catch {
				return json({ error: 'Invalid JSON request body' }, { status: 400 });
			}
			text = typeof body?.text === 'string' ? body.text : '';
			forceAi = Boolean(body?.forceAi ?? body?.force_ai);
		} else {
			const rawText = await readBoundedText(request, MAX_TEXT_BYTES);
			if (rawText === null) {
				return json({ error: 'Bill text exceeds 512 KB limit' }, { status: 400 });
			}
			text = rawText;
		}

		if (!isPdfUpload && new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) {
			return json({ error: 'Bill text exceeds 512 KB limit' }, { status: 400 });
		}

		if (!text.trim()) {
			return json({ error: 'No bill text or file provided' }, { status: 400 });
		}

		const regexParsed = parseConsumersEnergyBill(text);
		const confidence = assessBillParseConfidence(regexParsed, text);

		let finalBill = regexParsed;
		let parserUsed: 'regex' | 'gemini' | 'workers_ai' = 'regex';
		let aiFallbackError: string | undefined;

		if (forceAi || !confidence.highConfidence) {
			try {
				const aiResult = await extractBillWithAi(text, {
					geminiApiKey: env?.GEMINI_API_KEY,
					aiBinding: env?.AI
				});
				finalBill = aiResult.bill;
				parserUsed = aiResult.parserUsed;
			} catch (aiErr: unknown) {
				const message = aiErr instanceof Error ? aiErr.message : 'AI bill extraction failed';
				if (forceAi) {
					return json({ error: message }, { status: 422 });
				}
				logWarn('bill_parse_ai_fallback_failed', { filename: filename ?? null }, aiErr);
				aiFallbackError = message;
			}
		}

		return json({
			success: true,
			filename,
			staged_r2_key: stagedR2Key,
			parser_used: parserUsed,
			confidence: parserUsed === 'regex' ? confidence : { highConfidence: true, reasons: [] },
			ai_fallback_error: aiFallbackError,
			bill: finalBill
		});
	} catch (err: unknown) {
		logError('bill_parse_failed', undefined, err);
		const message = err instanceof Error ? err.message : 'Failed to parse bill';
		return json({ error: message }, { status: 500 });
	}
};
