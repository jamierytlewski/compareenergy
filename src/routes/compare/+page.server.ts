import { getUnifiedComparison, type ComparisonRange } from '#lib/server/comparisonEngine.ts';
import { getDb } from '#lib/server/db.ts';
import { getOrCreateDefaultSite } from '#lib/server/sites.ts';
import type { PageServerLoad } from './$types';

const VALID_RANGES = new Set<ComparisonRange>(['7d', '30d', '90d', 'year', 'all', 'custom']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(str: string | null): str is string {
	if (!str || !ISO_DATE_RE.test(str)) return false;
	const d = new Date(`${str}T00:00:00.000Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

export const load: PageServerLoad = async ({ url, locals }) => {
	if (!locals.user) {
		return {
			authenticated: false as const,
			site: null,
			comparison: null
		};
	}

	const rawRange = (url.searchParams.get('range') ?? '30d') as ComparisonRange;
	const rawStart = url.searchParams.get('start');
	const rawEnd = url.searchParams.get('end');
	const hasValidDates = isValidIsoDate(rawStart) && isValidIsoDate(rawEnd) && rawStart <= rawEnd;

	let range: ComparisonRange = VALID_RANGES.has(rawRange) ? rawRange : '30d';
	let startDate: string | null = hasValidDates ? rawStart : null;
	let endDate: string | null = hasValidDates ? rawEnd : null;

	if (range === 'custom' && !hasValidDates) {
		range = '30d';
		startDate = null;
		endDate = null;
	}

	const db = getDb();
	const site = await getOrCreateDefaultSite(db, locals.user);
	const comparison = await getUnifiedComparison(db, {
		site,
		range,
		startDate,
		endDate
	});

	return {
		authenticated: true as const,
		site,
		comparison
	};
};
