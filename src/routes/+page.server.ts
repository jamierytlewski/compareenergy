import {
	resolveBillSiteId,
	runGetSiteOverview,
	type SiteOverviewData
} from '#lib/server/ai/energyAgent.ts';
import { getPaybackSummary, type PaybackSummary } from '#lib/savingsEngine.ts';
import {
	getUnifiedComparison,
	type ComparisonRange,
	type UnifiedComparisonSummary
} from '#lib/server/comparisonEngine.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { getOrCreateDefaultSite } from '#lib/server/sites.ts';
import type { PageServerLoad } from './$types';

const VALID_RANGES = new Set<ComparisonRange>(['all', 'year', '90d', '30d', '7d']);

export const load: PageServerLoad = async ({ locals, url }) => {
	const rawRange = (url.searchParams.get('range') ?? 'all') as ComparisonRange;
	const range: ComparisonRange = VALID_RANGES.has(rawRange) ? rawRange : 'all';

	if (!locals.user) {
		return {
			user: null,
			site: null,
			range: 'all' as ComparisonRange,
			overview: null as SiteOverviewData | null,
			comparisonSummary: null as UnifiedComparisonSummary | null,
			payback: null as PaybackSummary | null
		};
	}

	const user = {
		id: locals.user.id,
		name: locals.user.name,
		email: locals.user.email
	};

	try {
		const db = getDb();
		const site = await getOrCreateDefaultSite(db, user);

		const [billSiteId, comparison] = await Promise.all([
			resolveBillSiteId(db, site),
			getUnifiedComparison(db, { site, range })
		]);

		const [overview, payback] = await Promise.all([
			runGetSiteOverview(
				db,
				site,
				{
					userId: user.id,
					email: user.email,
					name: user.name,
					siteId: site.id
				},
				undefined,
				{ billSiteId, comparison30d: comparison }
			),
			getPaybackSummary(db, billSiteId, user.email)
		]);

		return {
			user,
			site: {
				id: site.id,
				name: site.name,
				timezone: site.timezone,
				utilityName: site.utility_name
			},
			range,
			overview,
			comparisonSummary: comparison.summary,
			payback
		};
	} catch (err) {
		logError('overview_dashboard_load_failed', { range }, err);
		return {
			user,
			site: null,
			range,
			overview: null as SiteOverviewData | null,
			comparisonSummary: null as UnifiedComparisonSummary | null,
			payback: null as PaybackSummary | null
		};
	}
};
