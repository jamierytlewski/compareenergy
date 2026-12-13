import { env } from 'cloudflare:workers';
import { redirect, type RequestHandler } from '@sveltejs/kit';
import { getEnphaseAuthUrl, resolveRedirectUri } from '#lib/enphase.ts';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';

export const GET: RequestHandler = async ({ url, request, cookies, locals }) => {
	if (!locals.user?.id) {
		throw redirect(303, '/login?redirect=/enphase');
	}

	const redirectUri = resolveRedirectUri(url, request);
	const state = crypto.randomUUID();
	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);

	// Store cryptographically random state in secure cookie for CSRF validation
	cookies.set('enphase_oauth_state', state, {
		path: '/',
		httpOnly: true,
		secure: isHttpsOrigin(origin),
		sameSite: 'lax',
		maxAge: 600 // 10 minutes
	});

	const authUrl = getEnphaseAuthUrl(redirectUri, state);
	throw redirect(302, authUrl, { external: true });
};
