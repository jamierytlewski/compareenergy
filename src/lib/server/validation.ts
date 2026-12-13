const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TESLA_SITE_ID_RE = /^\d{1,30}$/;

/**
 * Validates that a value is a real calendar `YYYY-MM-DD` date (rejecting e.g. `2025-02-31` or `2025-13-40`).
 */
export function isValidIsoDate(value: unknown): value is string {
	if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00.000Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Checks that a parsed JSON value is a non-null plain object (not `null` or an Array).
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates a Tesla energy site identifier is a numeric string safe for path interpolation.
 */
export function isValidTeslaSiteId(value: unknown): value is string {
	return typeof value === 'string' && TESLA_SITE_ID_RE.test(value);
}

/**
 * Checks whether a byte buffer begins with the `%PDF-` signature.
 */
export function hasPdfMagicBytes(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 5 &&
		bytes[0] === 0x25 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x44 &&
		bytes[3] === 0x46 &&
		bytes[4] === 0x2d
	);
}

/**
 * Incrementally buffers a request body up to `maxBytes`, cancelling the stream immediately
 * if a chunked or oversized payload exceeds the cap.
 */
export async function readBoundedBytes(
	request: Request,
	maxBytes: number
): Promise<Uint8Array<ArrayBuffer> | null> {
	if (!request.body) {
		return new Uint8Array(new ArrayBuffer(0));
	}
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

	const combined = new Uint8Array(new ArrayBuffer(totalBytes));
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combined;
}

/**
 * Incrementally reads a UTF-8 request body up to `maxBytes`.
 */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
	const bytes = await readBoundedBytes(request, maxBytes);
	if (bytes === null) return null;
	return new TextDecoder().decode(bytes);
}
