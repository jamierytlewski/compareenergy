import type { RequestHandler } from './$types';
import { supabase } from '$lib/supabaseClient';
import { TRMNL_CLIENT_ID, TRMNL_CLIENT_SECRET } from '$env/static/private';

export const GET: RequestHandler = async ({ url }) => {
	console.log('url', url);

	const installation_callback_url = url.searchParams.get('installation_callback_url');

	const body = {
		code: url.searchParams.get('code'),
		client_id: TRMNL_CLIENT_ID,
		client_secret: TRMNL_CLIENT_SECRET,
		grant_type: 'authorization_code'
	};

	// make a POST request to the server
	const response = await fetch('https://usetrmnl.com/oauth/token', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(body)
	});
	const data = (await response.json()) as { access_token?: string };
	console.log('Token data from usetrmnl.com:', data); // Log the full response for debugging

	const trmnlAccessToken = data.access_token; // Token from usetrmnl.com

	if (trmnlAccessToken) {
		console.log(`Attempting to upsert trmnl_access_token for user_id: ${trmnlAccessToken}`);
		const { data: supabaseData, error: supabaseError } = await supabase
			.from('Trmnl')
			.insert({
				trmnl_access_token: trmnlAccessToken
				// If this is an insert and other columns in 'Trmnl' are NOT NULL without defaults,
				// you may need to provide them here or ensure your DB schema handles defaults.
			})
			.select(); // Optional: to get back the inserted/updated row(s)

		if (supabaseError) {
			console.error('Supabase upsert error:', supabaseError);
			// Consider how to handle this error. For now, it logs and proceeds to redirect.
			// You might want to redirect to an error page or return a specific error response.
		} else {
			console.log('Supabase upsert successful:', supabaseData);
		}
	} else {
		console.warn(
			'Missing trmnlAccessToken or userIdentifier from usetrmnl.com response. Supabase not updated.',
			{ trmnlAccessTokenProvided: !!trmnlAccessToken }
		);
		// Consider redirecting to an error page if these are missing.
	}

	console.log('Installation callback URL:', installation_callback_url);

	return new Response(null, {
		status: 302,
		headers: {
			Location: installation_callback_url ?? '/' // Provide a fallback location
		}
	});
};
