import { and, eq, or } from 'drizzle-orm';
import {
	enphaseTokensTable,
	sitesTable,
	userEnergySitesTable,
	utilityBillsTable
} from '../../db/schema';
import type { AppDb } from './db';

export interface UserSiteWithMeters {
	site_id: string;
	site_name: string | null;
	enphase_system_id: string | null;
	utilityapi_meter_uid: string | null;
	timezone: string;
}

/**
 * Loads all energy sites owned by the authenticated user across both
 * `user_energy_sites` and unified `sites`, enriched with Enphase & UtilityAPI IDs.
 */
export async function loadUserSitesWithMeters(
	db: AppDb,
	userId: string,
	userEmail: string
): Promise<UserSiteWithMeters[]> {
	const [legacySites, unifiedSites, enphaseTokens] = await Promise.all([
		db.select().from(userEnergySitesTable).where(eq(userEnergySitesTable.user_email, userEmail)),
		db.select().from(sitesTable).where(eq(sitesTable.user_id, userId)),
		db.select().from(enphaseTokensTable).where(eq(enphaseTokensTable.user_email, userEmail))
	]);

	const fallbackEnphaseSystemId = enphaseTokens[0]?.system_id ?? null;
	const siteMap = new Map<string, UserSiteWithMeters>();

	for (const s of unifiedSites) {
		const canonicalId = s.tesla_site_id || s.id;
		siteMap.set(canonicalId, {
			site_id: canonicalId,
			site_name: s.name || canonicalId,
			enphase_system_id: s.enphase_system_id || fallbackEnphaseSystemId,
			utilityapi_meter_uid: s.utilityapi_meter_uid || null,
			timezone: s.timezone || 'America/Detroit'
		});
	}

	for (const legacy of legacySites) {
		const existing = siteMap.get(legacy.site_id);
		if (existing) {
			if (!existing.site_name && legacy.site_name) {
				existing.site_name = legacy.site_name;
			}
		} else {
			siteMap.set(legacy.site_id, {
				site_id: legacy.site_id,
				site_name: legacy.site_name || legacy.site_id,
				enphase_system_id: fallbackEnphaseSystemId,
				utilityapi_meter_uid: null,
				timezone: 'America/Detroit'
			});
		}
	}

	return Array.from(siteMap.values());
}

export async function verifyBillOwnership(
	db: AppDb,
	billId: number,
	userEmail: string,
	userId?: string
) {
	const bills = await db.select().from(utilityBillsTable).where(eq(utilityBillsTable.id, billId));
	if (bills.length === 0) {
		return { status: 404 as const, error: 'Bill not found', bill: null };
	}
	const bill = bills[0];

	if (bill.user_email) {
		return bill.user_email === userEmail
			? { status: 200 as const, error: null, bill }
			: { status: 403 as const, error: 'Forbidden: not authorized for this bill', bill: null };
	}

	const siteMatches = await db
		.select()
		.from(userEnergySitesTable)
		.where(
			and(
				eq(userEnergySitesTable.user_email, userEmail),
				eq(userEnergySitesTable.site_id, bill.site_id)
			)
		);

	if (siteMatches.length > 0) {
		return { status: 200 as const, error: null, bill };
	}

	if (userId) {
		const unifiedMatches = await db
			.select()
			.from(sitesTable)
			.where(
				and(
					eq(sitesTable.user_id, userId),
					or(eq(sitesTable.id, bill.site_id), eq(sitesTable.tesla_site_id, bill.site_id))
				)
			);
		if (unifiedMatches.length > 0) {
			return { status: 200 as const, error: null, bill };
		}
	}

	return { status: 403 as const, error: 'Forbidden: not authorized for this bill', bill: null };
}

export async function resolveBillSiteCalculationContext(
	db: AppDb,
	siteId: string,
	userId?: string
): Promise<{ timezone: string; teslaSiteId: string }> {
	const siteFilter = userId
		? and(
				eq(sitesTable.user_id, userId),
				or(eq(sitesTable.id, siteId), eq(sitesTable.tesla_site_id, siteId))
			)
		: or(eq(sitesTable.id, siteId), eq(sitesTable.tesla_site_id, siteId));

	const matched = await db.select().from(sitesTable).where(siteFilter).limit(1);
	return {
		timezone: matched[0]?.timezone || 'America/Detroit',
		teslaSiteId: matched[0]?.tesla_site_id || siteId
	};
}
