import { redirect } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import { energyTable, userEnergySitesTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const email = locals.user?.email;
	if (!email) {
		redirect(303, '/login?redirect=/tesla/energy');
	}

	const db = getDb();

	const userSites = await db
		.select()
		.from(userEnergySitesTable)
		.where(eq(userEnergySitesTable.user_email, email));

	const siteSyncInfo = await Promise.all(
		userSites.map(async (site) => {
			const result = await db
				.select({ max_timestamp: sql`MAX(${energyTable.timestamp})` })
				.from(energyTable)
				.where(eq(energyTable.site_id, site.site_id));
			return {
				...site,
				last_sync: result[0]?.max_timestamp || null
			};
		})
	);

	return { userSites: siteSyncInfo };
};
