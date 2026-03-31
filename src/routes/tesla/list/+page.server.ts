import { isJwtExpiringSoon } from '$lib/jwt';
import { getProducts, refreshTeslaToken } from '$lib/tesla';
import { supabase } from '$lib/supabaseClient';
import type { Actions } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies }) => {
	const uuid = cookies.get('uuid');
	if (!uuid) {
		console.log('UUID not found in cookies');
		return { error: 'UUID is required' }; // Or handle as appropriate
	}
	if (!cookies.get('access_token') || !cookies.get('refresh_token')) {
		return { error: 'No access token found' };
	}

	if (isJwtExpiringSoon(cookies.get('access_token')!)) {
		const token = await refreshTeslaToken(cookies.get('refresh_token')!, uuid);
		cookies.set('access_token', token.access_token, { path: '/', httpOnly: true });
		cookies.set('refresh_token', token.refresh_token, { path: '/', httpOnly: true });
	}

	const item = await getProducts(cookies.get('access_token')!);
	console.log(item);
	return { item };
};

export const actions: Actions = {
	default: async ({ request, cookies }) => {
		const formData = await request.formData();

		const uuid = cookies.get('uuid');
		const energy_site_id = formData.get('energy_site_id') as string;

		console.log('formData', formData, uuid, energy_site_id);

		if (!uuid) {
			return { success: false, error: 'Missing uuid' };
		}
		if (!energy_site_id) {
			return { success: false, error: 'Missing energy_site_id' };
		}

		console.log('I made it here: uuid', energy_site_id, uuid);

		const { error, data } = await supabase
			.from('Trmnl')
			.update({ energy_site_id })
			.eq('uuid', uuid)
			.select();

		if (error) {
			console.error('Error updating Supabase:', error);
			return { success: false, error: 'Failed to update energy site ID' };
		}

		if (!data || (Array.isArray(data) && data.length === 0)) {
			console.warn('No rows matched your .eq(), so nothing was updated.');
			return { success: false, error: 'No matching Trmnl row found' };
		}

		// on success, redirect to settings page
		redirect(303, `/trmnl/settings?uuid=${uuid}`);
	}
};
