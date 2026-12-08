import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq, or } from 'drizzle-orm';
import {
	sitesTable,
	systemFinancialSettingsTable,
	userEnergySitesTable
} from '../../../../db/schema';
import { getDb, type AppDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';

async function verifySiteAccess(
	db: AppDb,
	userEmail: string,
	userId: string | undefined,
	siteId: string
) {
	const [siteMatches, unifiedMatches] = await Promise.all([
		db
			.select()
			.from(userEnergySitesTable)
			.where(
				and(
					eq(userEnergySitesTable.user_email, userEmail),
					eq(userEnergySitesTable.site_id, siteId)
				)
			),
		userId
			? db
					.select()
					.from(sitesTable)
					.where(
						and(
							eq(sitesTable.user_id, userId),
							or(eq(sitesTable.id, siteId), eq(sitesTable.tesla_site_id, siteId))
						)
					)
			: Promise.resolve([])
	]);
	return siteMatches.length > 0 || unifiedMatches.length > 0;
}

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		const siteId = url.searchParams.get('site_id');
		if (!siteId) {
			return json({ error: 'Missing site_id parameter' }, { status: 400 });
		}

		const db = getDb();
		const hasAccess = await verifySiteAccess(db, email, userId, siteId);
		if (!hasAccess) {
			return json({ error: 'Forbidden: site not owned by user' }, { status: 403 });
		}

		const settings = await db
			.select()
			.from(systemFinancialSettingsTable)
			.where(eq(systemFinancialSettingsTable.site_id, siteId));

		return json({
			settings: settings[0] || {
				site_id: siteId,
				net_system_cost: 25000,
				install_date: null,
				notes: null
			}
		});
	} catch (err: any) {
		logError('financial_settings_fetch_failed', undefined, err);
		return json({ error: err.message || 'Failed to fetch settings' }, { status: 500 });
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		let body: {
			site_id: string;
			net_system_cost?: number;
			install_date?: string;
			notes?: string;
		};
		try {
			body = (await request.json()) as typeof body;
		} catch {
			return json({ error: 'Invalid JSON request body' }, { status: 400 });
		}

		const { site_id, net_system_cost, install_date, notes } = body;

		if (!site_id) {
			return json({ error: 'Missing site_id parameter' }, { status: 400 });
		}

		const parsedCost =
			net_system_cost !== undefined && net_system_cost !== null ? Number(net_system_cost) : 25000;
		if (!Number.isFinite(parsedCost) || parsedCost < 0) {
			return json({ error: 'net_system_cost must be a finite number >= 0' }, { status: 400 });
		}

		const db = getDb();
		const hasAccess = await verifySiteAccess(db, email, userId, site_id);
		if (!hasAccess) {
			return json({ error: 'Forbidden: site not owned by user' }, { status: 403 });
		}

		const existing = await db
			.select()
			.from(systemFinancialSettingsTable)
			.where(eq(systemFinancialSettingsTable.site_id, site_id));

		if (existing.length > 0) {
			await db
				.update(systemFinancialSettingsTable)
				.set({
					net_system_cost: parsedCost,
					install_date: install_date || null,
					notes: notes || null,
					user_email: email
				})
				.where(eq(systemFinancialSettingsTable.site_id, site_id));
		} else {
			await db.insert(systemFinancialSettingsTable).values({
				site_id,
				user_email: email,
				net_system_cost: parsedCost,
				install_date: install_date || null,
				notes: notes || null
			});
		}

		return json({ success: true });
	} catch (err: any) {
		logError('financial_settings_update_failed', undefined, err);
		return json({ error: err.message || 'Failed to update settings' }, { status: 500 });
	}
};
