import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { providerConnectionsTable } from '../../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { ECOBEE_MAX_DAYS_PER_REPORT, fetchEcobeeRuntimeRange } from '#lib/server/ecobee.ts';
import { logError } from '#lib/server/log.ts';
import { getOrCreateDefaultSite, getUserProviderConnection } from '#lib/server/sites.ts';
import { isValidIsoDate } from '#lib/server/validation.ts';
import type { RequestHandler } from './$types';

/**
 * Backfills a single <=31-day Ecobee runtimeReport chunk. The client calls this
 * repeatedly so long backfills run without blocking the page or hitting request limits.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return json({ error: 'Authentication required' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as {
		startDate?: unknown;
		endDate?: unknown;
	} | null;
	const startDate = body?.startDate;
	const endDate = body?.endDate;

	if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
		return json({ error: 'Invalid date range.' }, { status: 400 });
	}
	const spanDays =
		(Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000 + 1;
	if (!Number.isFinite(spanDays) || spanDays < 1 || spanDays > ECOBEE_MAX_DAYS_PER_REPORT) {
		return json({ error: `Chunk exceeds ${ECOBEE_MAX_DAYS_PER_REPORT} days.` }, { status: 400 });
	}

	const db = getDb();
	const site = await getOrCreateDefaultSite(db, locals.user);
	const connection = await getUserProviderConnection(db, locals.user.id, 'ecobee');
	const thermostatId = connection?.external_account_id || site.ecobee_thermostat_id;

	if (!connection || !thermostatId) {
		return json(
			{ error: 'Connect Ecobee and select a thermostat before backfilling.' },
			{ status: 400 }
		);
	}

	try {
		const result = await fetchEcobeeRuntimeRange(db, {
			userId: locals.user.id,
			thermostatId,
			siteId: site.id,
			startDate,
			endDate
		});

		const nowIso = new Date().toISOString();
		await db
			.update(providerConnectionsTable)
			.set({ last_sync_at: nowIso, updated_at: nowIso })
			.where(eq(providerConnectionsTable.id, connection.id));

		return json({ syncedCount: result.syncedCount });
	} catch (err) {
		logError('ecobee_backfill_chunk_failed', { userId: locals.user.id }, err);
		return json({ error: 'Ecobee backfill chunk failed.' }, { status: 500 });
	}
};
