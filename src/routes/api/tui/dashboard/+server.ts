import { json, type RequestHandler } from '@sveltejs/kit';
import {
	resolveBillSiteId,
	resolveUserSite,
	runGetBillsAndPayback,
	runGetSiteOverview
} from '#lib/server/ai/energyAgent.ts';
import { getUnifiedComparison, type ComparisonRange } from '#lib/server/comparisonEngine.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';

const VALID_RANGES = new Set<ComparisonRange>(['7d', '30d', '90d', 'year', 'all']);

export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user?.id || !locals.user?.email) {
		return json({ error: 'Unauthorized: sign in or provide a valid API token' }, { status: 401 });
	}

	const rawRange = (url.searchParams.get('range') ?? '30d') as ComparisonRange;
	const range: ComparisonRange = VALID_RANGES.has(rawRange) ? rawRange : '30d';
	const siteId = url.searchParams.get('siteId');

	try {
		const db = getDb();
		const userContext = {
			userId: locals.user.id,
			email: locals.user.email,
			name: locals.user.name,
			siteId
		};
		const site = await resolveUserSite(db, userContext);
		const billSiteId = await resolveBillSiteId(db, site);

		const [comparison, billsAndPayback] = await Promise.all([
			getUnifiedComparison(db, { site, range }),
			runGetBillsAndPayback(db, site, userContext, { limit: 6 }, billSiteId)
		]);

		const overview = await runGetSiteOverview(db, site, userContext, new Date(), {
			billSiteId,
			comparison30d: range === '30d' ? comparison : undefined
		});

		return json({
			user: {
				id: locals.user.id,
				name: locals.user.name,
				email: locals.user.email
			},
			site: {
				...overview.site,
				billSiteId
			},
			overview,
			comparison,
			payback: billsAndPayback.payback,
			recentBills: billsAndPayback.recentBills
		});
	} catch (err: unknown) {
		logError('tui_dashboard_error', { range, siteId }, err);
		const message = err instanceof Error ? err.message : 'Failed to load dashboard data';
		return json({ error: message }, { status: 500 });
	}
};
