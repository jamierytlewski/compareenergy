import { drizzle } from 'drizzle-orm/d1';
import { usersTable } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import { me } from '$lib/tesla';

export const GET = async ({ cookies }) => {
	const access_token = cookies.get('access_token');
	console.log('Access Token:', access_token);

	const meResponse = await me(access_token || '');

	const db = drizzle(process.env.compare_energy);

	const email = meResponse.response.email;

	await db.update(usersTable).set({ email: email }).where(eq(usersTable.email, email));
	return new Response('Tesla Me Server Endpoint');
};
