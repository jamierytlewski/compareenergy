import { redirect } from '@sveltejs/kit';
import { and, desc, eq } from 'drizzle-orm';
import { utilityBillsTable } from '../../db/schema';
import {
	getPaybackSummary,
	reconcileBillPeriodMeters,
	type BillMeterReconciliation
} from '#lib/savingsEngine.ts';
import { loadUserSitesWithMeters } from '#lib/server/billSites.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		redirect(303, '/login?redirect=/savings');
	}

	const db = getDb();
	const userSites = await loadUserSitesWithMeters(db, userId, email);

	if (userSites.length === 0) {
		return {
			userSites: [],
			activeSiteId: '',
			paybackSummary: null,
			bills: [],
			reconciliations: [] as BillMeterReconciliation[],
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

	let paybackSummary = null;
	let bills: Array<
		Omit<
			typeof utilityBillsTable.$inferSelect,
			'raw_extracted_json' | 'user_email' | 'r2_object_key'
		> & {
			hasPdf: boolean;
		}
	> = [];
	let reconciliations: Promise<BillMeterReconciliation[]> = Promise.resolve([]);

	if (activeSiteId) {
		try {
			const [summary, billRows] = await Promise.all([
				getPaybackSummary(db, activeSiteId, email),
				db
					.select()
					.from(utilityBillsTable)
					.where(
						and(
							eq(utilityBillsTable.site_id, activeSiteId),
							eq(utilityBillsTable.user_email, email)
						)
					)
					.orderBy(desc(utilityBillsTable.start_date))
			]);
			paybackSummary = summary;
			bills = billRows.map(
				({ raw_extracted_json: _raw, user_email: _email, r2_object_key, ...rest }) => ({
					...rest,
					hasPdf: Boolean(r2_object_key)
				})
			);

			reconciliations = Promise.all(
				billRows.map((bill) =>
					reconcileBillPeriodMeters(db, bill, {
						siteId: activeSiteId,
						enphaseSystemId: activeSite?.enphase_system_id,
						utilityapiMeterUid: activeSite?.utilityapi_meter_uid,
						timezone: activeSite?.timezone
					})
				)
			).catch((err) => {
				logError('savings_meter_reconciliation_failed', { siteId: activeSiteId }, err);
				return [];
			});
		} catch (err) {
			logError('savings_payback_summary_failed', { siteId: activeSiteId }, err);
		}
	}

	return {
		userSites,
		activeSiteId,
		paybackSummary,
		bills,
		reconciliations
	};
};
