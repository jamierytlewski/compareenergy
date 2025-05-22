import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { supabase } from '$lib/supabaseClient';
import type { TrmnlRow } from '../../../models/TrmnlRow';

export const load: PageServerLoad = async ({ url, cookies }) => {
	const uuid = url.searchParams.get('uuid');

	if (!uuid) {
		throw error(404, 'Not found');
	}

	const { data, error: dbError } = await supabase
		.from('Trmnl')
		.select('*')
		.eq('user_id', uuid)
		.maybeSingle<TrmnlRow>();

	if (dbError) {
		console.error('Database error:', dbError);
		throw error(404, 'Not found');
	}
	console.log('data', data);

	if (!data) {
		return { data };
	}

	cookies.set('access_token', data.access_token, { path: '/', httpOnly: true });
	cookies.set('refresh_token', data.refresh_token, { path: '/', httpOnly: true });
	cookies.set('uuid', uuid, { path: '/', httpOnly: true });
	return { data };
};
