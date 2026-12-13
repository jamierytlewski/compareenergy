import { json, type RequestHandler } from '@sveltejs/kit';
import { and, eq, or } from 'drizzle-orm';
import {
	sitesTable,
	systemFinancialSettingsTable,
	userEnergySitesTable
} from '../../../../db/schema';
import { getDb, type AppDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { isPlainObject, isValidIsoDate } from '#lib/server/validation.ts';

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
	} catch (err: unknown) {
		logError('financial_settings_fetch_failed', undefined, err);
		return json({ error: 'Failed to fetch settings' }, { status: 500 });
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email) {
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

		const site_id = typeof parsedBody.site_id === 'string' ? parsedBody.site_id.trim() : '';
		const net_system_cost = parsedBody.net_system_cost;
		const rawInstallDate = parsedBody.install_date;
		const rawNotes = parsedBody.notes;

		if (!site_id || site_id.length > 128) {
			return json({ error: 'Invalid or missing site_id parameter' }, { status: 400 });
		}
		if (
			rawInstallDate !== undefined &&
			rawInstallDate !== null &&
			rawInstallDate !== '' &&
			!isValidIsoDate(rawInstallDate)
		) {
			return json({ error: 'install_date must be a valid YYYY-MM-DD date' }, { status: 400 });
		}
		if (rawNotes !== undefined && rawNotes !== null && typeof rawNotes !== 'string') {
			return json({ error: 'notes must be a string' }, { status: 400 });
		}
		const install_date =
			typeof rawInstallDate === 'string' && rawInstallDate.trim() ? rawInstallDate.trim() : null;
		const notes =
			typeof rawNotes === 'string' && rawNotes.trim() ? rawNotes.trim().slice(0, 1000) : null;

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
	} catch (err: unknown) {
		logError('financial_settings_update_failed', undefined, err);
		return json({ error: 'Failed to update settings' }, { status: 500 });
	}
};
