import { error } from '@sveltejs/kit';
import { getDb } from '#lib/server/db.ts';
import { getOrCreateDefaultSite } from '#lib/server/sites.ts';
import {
	defaultYearOverYearWindow,
	getYearOverYear,
	isYearOverYearWindow
} from '#lib/server/yearOverYear.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	if (!locals.user) {
		return { authenticated: false as const, comparison: null };
	}
	const db = getDb();
	const site = await getOrCreateDefaultSite(db, locals.user);
	const defaults = defaultYearOverYearWindow(site.timezone || 'America/Detroit');
	const start = url.searchParams.get('start') ?? defaults.start;
	const end = url.searchParams.get('end') ?? defaults.end;
	const years = Number(url.searchParams.get('years') ?? 5);
	if (
		!isYearOverYearWindow(start, end) ||
		!Number.isInteger(years) ||
		years < 2 ||
		years > 10 ||
		Number(start.slice(0, 4)) < years
	) {
		error(400, 'Choose valid dates spanning at most 366 days and between 2 and 10 years.');
	}
	if (end > defaults.end) {
		error(400, 'The reference window must end before today so only completed days are compared.');
	}
	return {
		authenticated: true as const,
		comparison: {
			start,
			end,
			years,
			timezone: site.timezone || 'America/Detroit',
			latestCompletedDate: defaults.end,
			windows: await getYearOverYear(db, site, start, end, years)
		}
	};
};
