export const ENPHASE_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const ENPHASE_MAX_DAYS_PER_CHUNK = 365;

export interface EnphaseDateChunk {
	startDate: string;
	endDate: string;
}

/**
 * Shifts an ISO `YYYY-MM-DD` date by `deltaDays` using UTC noon anchoring
 * so DST transitions never cause off-by-one date shifts.
 */
export function shiftIsoDate(dateStr: string, deltaDays: number): string {
	const d = new Date(`${dateStr}T12:00:00.000Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

/**
 * Counts the number of inclusive calendar days between `startDate` and `endDate` (`YYYY-MM-DD`).
 */
export function countInclusiveDays(startDate: string, endDate: string): number {
	const startMs = Date.parse(`${startDate}T12:00:00.000Z`);
	const endMs = Date.parse(`${endDate}T12:00:00.000Z`);
	if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 0;
	return Math.round((endMs - startMs) / 86_400_000) + 1;
}

/**
 * Splits an inclusive `[startDate, endDate]` range into contiguous, non-overlapping
 * chunks of at most `maxDaysPerChunk` days in chronological order.
 */
export function buildEnphaseDateChunks(
	startDate: string,
	endDate: string,
	maxDaysPerChunk: number = ENPHASE_MAX_DAYS_PER_CHUNK
): EnphaseDateChunk[] {
	if (!ENPHASE_ISO_DATE_RE.test(startDate) || !ENPHASE_ISO_DATE_RE.test(endDate)) {
		return [];
	}
	if (startDate > endDate) {
		return [];
	}

	const step = Math.max(1, Math.floor(maxDaysPerChunk));
	const chunks: EnphaseDateChunk[] = [];
	let cursor = startDate;

	while (cursor <= endDate) {
		const candidateEnd = shiftIsoDate(cursor, step - 1);
		const chunkEnd = candidateEnd > endDate ? endDate : candidateEnd;
		chunks.push({ startDate: cursor, endDate: chunkEnd });
		cursor = shiftIsoDate(chunkEnd, 1);
	}

	return chunks;
}

/**
 * Bisects a multi-day chunk into `[olderHalf, newerHalf]` for adaptive 422 recovery.
 * Returns `null` for 1-day or invalid chunks.
 */
export function splitEnphaseChunk(
	chunk: EnphaseDateChunk
): [EnphaseDateChunk, EnphaseDateChunk] | null {
	const days = countInclusiveDays(chunk.startDate, chunk.endDate);
	if (days <= 1) return null;

	const olderDays = Math.floor(days / 2);
	const olderEnd = shiftIsoDate(chunk.startDate, olderDays - 1);
	const newerStart = shiftIsoDate(olderEnd, 1);

	return [
		{ startDate: chunk.startDate, endDate: olderEnd },
		{ startDate: newerStart, endDate: chunk.endDate }
	];
}
