import type { RequestHandler } from './$types';
import { supabase } from '$lib/supabaseClient';
import { error as kitError, redirect } from '@sveltejs/kit';

// IMPORTANT: Still recommend a static fallback or environment variable for a global webhook secret
const FALLBACK_AUTH_TOKEN = process.env.WEBHOOK_SECRET_TOKEN || 'YOUR_SECRET_WEBHOOK_TOKEN';

export const POST: RequestHandler = async ({ request }) => {
	// 1. Parse JSON body to get userUuid first
	let requestBody;
	try {
		requestBody = await request.json();
	} catch (e) {
		console.error('Invalid JSON in webhook body:', e);
		throw kitError(400, 'Invalid JSON body');
	}

	const userUuid = requestBody.user_uuid;
	if (!userUuid || typeof userUuid !== 'string') {
		console.warn('Missing or invalid uuid in webhook body:', requestBody);
		throw kitError(400, 'Missing or invalid uuid in request body');
	}

	// 2. Check Authorization header (using a fallback static token for now)
	//    Once `trmnl_access_token` is in your DB and TrmnlRow model, you can fetch it here
	//    and use that for a per-user token check.
	const authHeader = request.headers.get('authorization');
	const expectedBearerToken = `Bearer ${FALLBACK_AUTH_TOKEN}`;

	if (!authHeader || authHeader !== expectedBearerToken) {
		console.warn(
			'Unauthorized webhook attempt. Received:',
			authHeader,
			'Expected:',
			expectedBearerToken
		);
		throw kitError(401, 'Unauthorized');
	}

	// 3. Delete user data from Supabase (now that we're authorized)
	console.log(`Authorized. Attempting to delete data for user_id: ${userUuid}`);
	const { error: dbError } = await supabase.from('Trmnl').delete().eq('user_id', userUuid);

	if (dbError) {
		console.error('Supabase delete error for user_id:', userUuid, dbError);
		throw kitError(500, `Failed to remove user data: ${dbError.message}`);
	}

	console.log(`Successfully deleted data for user_id: ${userUuid}`);

	// 4. Redirect to a success page
	throw redirect(303, '/trmnl/uninstalled-success');
};
