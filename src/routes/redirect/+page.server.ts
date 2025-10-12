import type { PageServerLoad } from './$types';
import {
	CLIENT_ID,
	CLIENT_SECRET,
	AUDIENCE,
	TESLA_TOKEN_URL,
	SUPABASE_URL,
	SUPABASE_ANON_KEY
} from '$env/static/private';
import type { Token } from '../../models/Token';
import { createClient } from '@supabase/supabase-js';
import { redirect } from '@sveltejs/kit';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export const load: PageServerLoad = async ({ cookies, fetch, url }) => {
	const code = url.searchParams.get('code');
	const uuid = url.searchParams.get('state');
	console.log(code);
	const res = await fetch(`${TESLA_TOKEN_URL}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code: code ?? '',
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
			audience: AUDIENCE,
			redirect_uri: 'http://localhost:5173/redirect'
		})
	});
	const item = (await res.json()) as Token;

	console.log(item);

	cookies.set('access_token', item.access_token, {
		path: '/'
	});

	// Insert the token data into Supabase
	const { error } = await supabase
		.from('Trmnl') // Replace 'tokens' with your actual table name
		.update({
			access_token: item.access_token,
			refresh_token: item.refresh_token // Assuming refresh_token is part of the Token type
		})
		.eq('uuid', uuid);
	console.log('Supabase insert result:', { error });
	if (error) {
		console.error('Error inserting into Supabase:', error);
		return { code, error: 'Failed to save tokens to database' };
	}

	// Redirect to the settings page with the uuid
	throw redirect(303, `/trmnl/settings?uuid=${uuid}`);
};
