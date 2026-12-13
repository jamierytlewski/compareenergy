import { json, type RequestHandler } from '@sveltejs/kit';
import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { sitesTable, userEnergySitesTable, utilityBillsTable } from '../../../../db/schema';
import { calculateBillSavings } from '#lib/savingsEngine.ts';
import { resolveBillSiteCalculationContext } from '#lib/server/billSites.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { isPlainObject } from '#lib/server/validation.ts';

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email || !userId) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		let parsedBody: unknown;
		try {
			parsedBody = await request.json();
		} catch {
			return json({ error: 'Invalid JSON request body' }, { status: 400 });
		}
		if (!isPlainObject(parsedBody)) {
			return json({ error: 'Invalid JSON request body' }, { status: 400 });
		}

		const siteId = typeof parsedBody.site_id === 'string' ? parsedBody.site_id.trim() : '';
		if (!siteId) {
			return json({ error: 'Missing site_id' }, { status: 400 });
		}

		const db = getDb();
		const [legacySites, unifiedSites] = await Promise.all([
			db
				.select()
				.from(userEnergySitesTable)
				.where(
					and(eq(userEnergySitesTable.user_email, email), eq(userEnergySitesTable.site_id, siteId))
				),
			db
				.select()
				.from(sitesTable)
				.where(
					and(
						eq(sitesTable.user_id, userId),
						or(eq(sitesTable.id, siteId), eq(sitesTable.tesla_site_id, siteId))
					)
				)
		]);

		if (legacySites.length === 0 && unifiedSites.length === 0) {
			return json({ error: 'Forbidden: site not owned by current user' }, { status: 403 });
		}

		const ctx = await resolveBillSiteCalculationContext(db, siteId, userId);
		const bills = await db
			.select({ id: utilityBillsTable.id, site_id: utilityBillsTable.site_id })
			.from(utilityBillsTable)
			.where(
				and(
					eq(utilityBillsTable.site_id, siteId),
					or(eq(utilityBillsTable.user_email, email), isNull(utilityBillsTable.user_email))
				)
			)
			.orderBy(asc(utilityBillsTable.start_date));

		let totalNetSavings = 0;
		for (const bill of bills) {
			const savings = await calculateBillSavings(db, bill.id, bill.site_id, ctx.timezone, {
				teslaSiteId: ctx.teslaSiteId
			});
			totalNetSavings += savings.totalNetSavings;
		}

		return json({
			success: true,
			count: bills.length,
			totalNetSavings: Math.round(totalNetSavings * 100) / 100
		});
	} catch (err: unknown) {
		logError('bills_recalculate_all_failed', undefined, err);
		return json({ error: 'Failed to recalculate bills' }, { status: 500 });
	}
};
