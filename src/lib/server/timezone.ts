const DEFAULT_TIMEZONE = 'America/Detroit';
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function resolveSafeTimeZone(timeZone: string | null | undefined): string {
	const candidate = timeZone?.trim() || DEFAULT_TIMEZONE;
	try {
		new Intl.DateTimeFormat('en-CA', { timeZone: candidate });
		return candidate;
	} catch {
		return DEFAULT_TIMEZONE;
	}
}

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
	const cached = dateFormatters.get(timeZone.trim() || DEFAULT_TIMEZONE);
	if (cached) return cached;
	const safeTz = resolveSafeTimeZone(timeZone);
	let fmt = dateFormatters.get(safeTz);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat('en-CA', {
			timeZone: safeTz,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});
		dateFormatters.set(safeTz, fmt);
	}
	return fmt;
}

function getDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
	const cached = dateTimeFormatters.get(timeZone.trim() || DEFAULT_TIMEZONE);
	if (cached) return cached;
	const safeTz = resolveSafeTimeZone(timeZone);
	let fmt = dateTimeFormatters.get(safeTz);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat('en-CA', {
			timeZone: safeTz,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			hour12: false
		});
		dateTimeFormatters.set(safeTz, fmt);
	}
	return fmt;
}

const HAS_TZ_SUFFIX_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Formats a `Date` as `YYYY-MM-DD` in the specified IANA timezone.
 */
export function formatDateInTimeZone(date: Date, timeZone: string): string {
	return getDateFormatter(timeZone).format(date);
}

/**
 * Converts a stored timestamp (ISO with offset/Z, or local wall-clock string) into `YYYY-MM-DD`
 * in the site's configured timezone.
 */
export function toSiteLocalDate(
	timestamp: string | null | undefined,
	timeZone: string
): string | null {
	if (!timestamp) return null;
	const trimmed = timestamp.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		return trimmed;
	}

	if (!HAS_TZ_SUFFIX_RE.test(trimmed)) {
		const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
		return match ? match[1] : null;
	}

	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) return null;
	return formatDateInTimeZone(parsed, timeZone);
}

/**
 * Converts a timestamp into a 5-minute local bucket key (`YYYY-MM-DDTHH:MM`), local hour,
 * and epoch milliseconds for proximity comparisons.
 */
export function toSiteLocalBucket5Min(
	timestamp: string | null | undefined,
	timeZone: string
): { bucketKey: string; localHour: number; epochMs: number } | null {
	if (!timestamp) return null;
	const trimmed = timestamp.trim();

	if (!HAS_TZ_SUFFIX_RE.test(trimmed)) {
		const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
		if (!m) return null;
		const year = Number(m[1]);
		const month = Number(m[2]);
		const day = Number(m[3]);
		const hour = Number(m[4]);
		const minute = Math.floor(Number(m[5]) / 5) * 5;
		const hh = String(hour).padStart(2, '0');
		const mm = String(minute).padStart(2, '0');
		return {
			bucketKey: `${m[1]}-${m[2]}-${m[3]}T${hh}:${mm}`,
			localHour: hour,
			epochMs: Date.UTC(year, month - 1, day, hour, minute)
		};
	}

	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) return null;

	const parts = getDateTimeFormatter(timeZone).formatToParts(parsed);
	const partMap = new Map<string, string>();
	for (const p of parts) {
		partMap.set(p.type, p.value);
	}

	const year = partMap.get('year') ?? '1970';
	const month = partMap.get('month') ?? '01';
	const day = partMap.get('day') ?? '01';
	const rawHour = Number(partMap.get('hour') ?? '0') % 24;
	const rawMinute = Number(partMap.get('minute') ?? '0');
	const flooredMinute = Math.floor(rawMinute / 5) * 5;

	const hh = String(rawHour).padStart(2, '0');
	const mm = String(flooredMinute).padStart(2, '0');

	return {
		bucketKey: `${year}-${month}-${day}T${hh}:${mm}`,
		localHour: rawHour,
		epochMs: parsed.getTime()
	};
}
