import type { PageServerLoad } from './$types';
import { drizzle } from 'drizzle-orm/d1';
import { energyTable, userEnergySitesTable } from '../../../db/schema';
import { eq, sql } from 'drizzle-orm';

export const load: PageServerLoad = async ({ cookies, platform }) => {
	const access_token = cookies.get('access_token');
	const email = cookies.get('email');

	if (!access_token || !email || !platform?.env.compare_energy) {
		return { userSites: [], error: 'Missing credentials or platform DB' };
	}

	const db = drizzle(platform.env.compare_energy);

	// Fetch the user's selected energy sites
	const userSites = await db
		.select()
		.from(userEnergySitesTable)
		.where(eq(userEnergySitesTable.user_email, email));

	// Get the last sync date for each site for UI display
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
