import { json, error as kitError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { supabase } from '$lib/supabaseClient';

export const POST: RequestHandler = async ({ request }) => {
	// 1. extract and validate Authorization header
	const authHeader = request.headers.get('authorization');
	if (!authHeader) {
		throw kitError(401, 'Missing Authorization header');
	}
	const token = authHeader.split(' ')[1];
	if (!token) {
		throw kitError(401, 'Invalid Authorization header format');
	}

	const user = (await request.json()) as { user?: { uuid?: string }; uuid?: string };
	const uuid = user?.user?.uuid || user?.uuid;
	if (!uuid) {
		throw kitError(400, 'Missing user UUID in payload');
	}

	console.log('Received TRMNL webhook for user UUID:', uuid);

	const { error, data } = await supabase
		.from('Trmnl')
		.update({ uuid: uuid })
		.eq('trmnl_access_token', token)
		.select();
	if (error) {
		console.error('Error updating Supabase:', error);
		throw kitError(500, 'Failed to update token in database');
	}
	return json({
		data
	});
};
