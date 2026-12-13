import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { usersTable } from '../../../db/schema';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { getUserProviderConnection } from '#lib/server/sites.ts';
import { me } from '#lib/tesla.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		throw redirect(303, '/login?redirect=/tesla/me');
	}

	// Clean up any legacy unscoped Tesla cookies
	cookies.delete('access_token', { path: '/' });
	cookies.delete('refresh_token', { path: '/' });

	const db = getDb();
	let accessToken: string | null = null;
	let refreshToken: string | null = null;

	const conn = await getUserProviderConnection(db, userId, 'tesla');
	if (conn?.access_token) {
		accessToken = conn.access_token;
		refreshToken = conn.refresh_token ?? null;
	} else {
		const rows = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
		if (rows[0]) {
			accessToken = await decryptSecret(rows[0].access_token);
			refreshToken = await decryptSecret(rows[0].refresh_token);
		}
	}

	if (!accessToken) {
		throw redirect(303, '/tesla');
	}

	try {
		await me(accessToken);
		const [encryptedAccess, encryptedRefresh] = await Promise.all([
			encryptSecret(accessToken),
			encryptSecret(refreshToken || '')
		]);
		await db
			.insert(usersTable)
			.values({
				email,
				access_token: encryptedAccess,
				refresh_token: encryptedRefresh
			})
			.onConflictDoUpdate({
				target: usersTable.email,
				set: {
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh
				}
			});
	} catch (e) {
		logError('tesla_user_upsert_failed', { userId }, e);
	}

	throw redirect(303, '/tesla/sites');
};
