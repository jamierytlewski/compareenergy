import { redirect, type RequestHandler } from '@sveltejs/kit';
import { getEnphaseAuthUrl, resolveRedirectUri } from '#lib/enphase.ts';

export const GET: RequestHandler = async ({ url, request, cookies, locals }) => {
	if (!locals.user?.id) {
		throw redirect(303, '/login?redirect=/enphase');
	}

	const redirectUri = resolveRedirectUri(url, request);
	const state = crypto.randomUUID();

	// Store cryptographically random state in secure cookie for CSRF validation
	cookies.set('enphase_oauth_state', state, {
		path: '/',
		httpOnly: true,
		secure: url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: 600 // 10 minutes
	});

	const authUrl = getEnphaseAuthUrl(redirectUri, state);
	throw redirect(302, authUrl, { external: true });
};
