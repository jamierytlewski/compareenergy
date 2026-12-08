import { toSvelteKitHandler } from 'better-auth/svelte-kit';
import { createAuth } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const auth = createAuth(event.url, event.request);
	return toSvelteKitHandler(auth)(event);
};

export const POST: RequestHandler = async (event) => {
	const auth = createAuth(event.url, event.request);
	return toSvelteKitHandler(auth)(event);
};
