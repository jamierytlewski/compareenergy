import { env } from 'cloudflare:workers';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		redirect(303, '/login?redirect=/tesla');
	}

	return {
		hasTeslaClientId: Boolean(env.CLIENT_ID || env.TESLA_CLIENT_ID)
	};
};
