import { isJwtExpiringSoon } from '$lib/jwt';
import { getProducts, refreshTeslaToken } from '$lib/tesla';
import { drizzle } from 'drizzle-orm/d1';
import { userEnergySitesTable } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import type { Actions } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies }) => {
	// CompareEnergy flow doesn't use UUID, just check for tokens directly
	if (!cookies.get('access_token') || !cookies.get('refresh_token')) {
		return { error: 'No access token found' };
	}

	if (isJwtExpiringSoon(cookies.get('access_token')!)) {
		// Just using an empty uuid instead of requiring it like Trmnl does
		const token = await refreshTeslaToken(cookies.get('refresh_token')!, '');
		cookies.set('access_token', token.access_token, { path: '/', httpOnly: true });
		cookies.set('refresh_token', token.refresh_token, { path: '/', httpOnly: true });
	}

	const item = await getProducts(cookies.get('access_token')!);
	console.log(item);
	return { item };
};

export const actions: Actions = {
	default: async ({ request, cookies, platform }) => {
		const formData = await request.formData();
		const email = cookies.get('email');
		const energy_site_ids = formData.getAll('energy_site_ids') as string[];

		console.log('formData sites', energy_site_ids, email);

		if (!email) {
			return { success: false, error: 'Missing user email in cookies' };
		}
		if (!energy_site_ids || energy_site_ids.length === 0) {
			return { success: false, error: 'No energy sites selected' };
		}
		if (!platform?.env?.compare_energy) {
			return { success: false, error: 'Database binding "compare_energy" is unavailable' };
		}

		const db = drizzle(platform.env.compare_energy);

		try {
			// Clear existing sites for this user
			await db
				.delete(userEnergySitesTable)
				.where(eq(userEnergySitesTable.user_email, String(email)));

			// Insert newly selected sites
			const valuesToInsert = energy_site_ids.map((id) => {
				const name = formData.get(`site_name_${id}`)?.toString();
				return {
					user_email: String(email),
					site_id: String(id),
					site_name: name && name !== '' ? String(name) : 'Unnamed Site'
				};
			});

			await db.insert(userEnergySitesTable).values(valuesToInsert);
		} catch (error) {
			console.error('Error updating Drizzle user sites:', error);
			return { success: false, error: 'Failed to update selected energy sites' };
		}

		// on success, redirect to energy data page to sync
		redirect(303, `/tesla/energy`);
	}
};
