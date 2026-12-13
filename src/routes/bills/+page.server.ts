import { redirect } from '@sveltejs/kit';
import { and, desc, eq } from 'drizzle-orm';
import { utilityBillsTable } from '../../db/schema';
import { reconcileBillPeriodMeters, type BillMeterReconciliation } from '#lib/savingsEngine.ts';
import { loadUserSitesWithMeters } from '#lib/server/billSites.ts';
import { getDb } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		redirect(303, '/login?redirect=/bills');
	}

	const db = getDb();
	const userSites = await loadUserSitesWithMeters(db, userId, email);

	if (userSites.length === 0) {
		return {
			userSites: [],
			activeSiteId: '',
			bills: [],
			reconciliationsByBillId: {} as Record<number, BillMeterReconciliation>,
			error: 'No energy sites configured for this account. Please add a site first.'
		};
	}

	const validSiteIds = new Set(userSites.map((s) => s.site_id));
	const requestedSiteId = url.searchParams.get('site_id');
	const activeSiteId =
		requestedSiteId && validSiteIds.has(requestedSiteId)
			? requestedSiteId
			: userSites[0]?.site_id || '';
	const activeSite = userSites.find((s) => s.site_id === activeSiteId);

	const bills = await db
		.select()
		.from(utilityBillsTable)
		.where(
			and(eq(utilityBillsTable.site_id, activeSiteId), eq(utilityBillsTable.user_email, email))
		)
		.orderBy(desc(utilityBillsTable.start_date));

	const reconciliations = await Promise.all(
		bills.map((bill) =>
			reconcileBillPeriodMeters(db, bill, {
				siteId: activeSiteId,
				enphaseSystemId: activeSite?.enphase_system_id,
				utilityapiMeterUid: activeSite?.utilityapi_meter_uid,
				timezone: activeSite?.timezone
			})
		)
	);

	const reconciliationsByBillId: Record<number, BillMeterReconciliation> = {};
	for (const rec of reconciliations) {
		reconciliationsByBillId[rec.billId] = rec;
	}

	const safeBills = bills.map(
		({ raw_extracted_json: _raw, user_email: _email, r2_object_key, ...rest }) => ({
			...rest,
			hasPdf: Boolean(r2_object_key)
		})
	);

	return {
		userSites,
		activeSiteId,
		bills: safeBills,
		reconciliationsByBillId
	};
};
