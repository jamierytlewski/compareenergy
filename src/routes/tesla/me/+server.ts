import { drizzle } from 'drizzle-orm/d1';
import { usersTable } from '../../../db/schema';
import { me } from '$lib/tesla';
import { redirect } from '@sveltejs/kit';

export const GET = async ({ cookies, platform }) => {
	const access_token = cookies.get('access_token');
	const refreshToken = cookies.get('refresh_token');
	console.log('Access Token:', access_token);

	const meResponse = await me(access_token || '');

	const db = drizzle(platform!.env.compare_energy);

	const email = meResponse.response.email;
	try {
		await db
			.insert(usersTable)
			.values({ email: email, access_token: access_token || '', refresh_token: refreshToken || '' })
			.onConflictDoUpdate({
				target: usersTable.email,
				set: {
					access_token: access_token || '',
					refresh_token: refreshToken || ''
				}
			});
	} catch (e) {
		console.error('Error inserting/updating user:', e);
	}
	
	// Set an email cookie for subsequent requests to identify the user
	cookies.set('email', email, { path: '/' });
	
	throw redirect(303, '/tesla/sites');
};
