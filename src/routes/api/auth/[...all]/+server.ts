import { toSvelteKitHandler } from 'better-auth/svelte-kit';
import { createAuth } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

const LEGACY_INTEGRATION_COOKIES = ['access_token', 'refresh_token', 'uuid', 'enphase_system_id'];

export const GET: RequestHandler = async (event) => {
	const auth = createAuth(event.url, event.request);
	return toSvelteKitHandler(auth)(event);
};

export const POST: RequestHandler = async (event) => {
	if (event.url.pathname === '/api/auth/sign-out') {
		for (const cookieName of LEGACY_INTEGRATION_COOKIES) {
			event.cookies.delete(cookieName, { path: '/' });
		}
	}
	const auth = createAuth(event.url, event.request);
	return toSvelteKitHandler(auth)(event);
};
