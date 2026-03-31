import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { supabase } from '$lib/supabaseClient';
import type { TrmnlRow } from '../../../models/TrmnlRow';
import { refreshTeslaToken } from '$lib/tesla';

export const load: PageServerLoad = async ({ url, cookies }) => {
	const uuid = url.searchParams.get('uuid');

	if (!uuid) {
		throw error(404, 'Not found');
	}

	const { data, error: dbError } = await supabase
		.from('Trmnl')
		.select('*')
		.eq('uuid', uuid)
		.maybeSingle<TrmnlRow>();

	if (dbError) {
		console.error('Database error:', dbError);
		throw error(404, 'Not found');
	}
	console.log('data', data);

	if (!data) {
		return { data };
	}

	try {
		const token = await refreshTeslaToken(data.refresh_token, uuid);
		cookies.set('access_token', token.access_token, { path: '/', httpOnly: true });
		cookies.set('refresh_token', token.refresh_token, { path: '/', httpOnly: true });
        data.access_token = token.access_token;
        data.refresh_token = token.refresh_token;
	} catch (e) {
		console.error('Error refreshing token:', e);
		data.access_token = '';
		data.refresh_token = '';
	}
	
	cookies.set('uuid', uuid, { path: '/', httpOnly: true });
	return { data };
};
