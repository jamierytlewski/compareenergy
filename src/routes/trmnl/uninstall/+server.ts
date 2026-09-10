import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { supabase } from '$lib/supabaseClient';

export const POST: RequestHandler = async ({ request }) => {
	const authHeader = request.headers.get('authorization');
	let token = '';
	if (authHeader) {
		token = authHeader.split(' ')[1] || '';
	}

	let uuid: string | undefined;
	try {
		const payload = (await request.json()) as { user?: { uuid?: string }; uuid?: string };
		uuid = payload?.user?.uuid || payload?.uuid;
	} catch {
		// Body might not be JSON or empty
	}

	console.log('Received TRMNL uninstall webhook:', { uuid, hasToken: !!token });

	if (uuid) {
		const { error } = await supabase.from('Trmnl').delete().eq('uuid', uuid);
		if (error) {
			console.error('Error deleting TRMNL entry by uuid:', error);
		}
	} else if (token) {
		const { error } = await supabase.from('Trmnl').delete().eq('trmnl_access_token', token);
		if (error) {
			console.error('Error deleting TRMNL entry by token:', error);
		}
	}

	return json({ status: 'ok' });
};
