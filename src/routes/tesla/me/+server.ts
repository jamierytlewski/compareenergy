import { redirect } from '@sveltejs/kit';
import { usersTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { me } from '#lib/tesla.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies, locals }) => {
	const email = locals.user?.email;
	if (!email) {
		throw redirect(303, '/login?redirect=/tesla/me');
	}

	const access_token = cookies.get('access_token');
	const refreshToken = cookies.get('refresh_token');

	const meResponse = await me(access_token || '');
	const db = getDb();

	try {
		await db
			.insert(usersTable)
			.values({
				email,
				access_token: access_token || '',
				refresh_token: refreshToken || ''
			})
			.onConflictDoUpdate({
				target: usersTable.email,
				set: {
					access_token: access_token || '',
					refresh_token: refreshToken || ''
				}
			});
	} catch (e) {
		logError('tesla_user_upsert_failed', { teslaEmail: meResponse.response.email }, e);
	}

	throw redirect(303, '/tesla/sites');
};
