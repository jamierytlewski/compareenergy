import { env } from 'cloudflare:workers';
import { redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { trmnlDevicesTable, usersTable } from '../../db/schema';
import { encryptSecret, verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';
import { getOrCreateDefaultSite, upsertProviderConnection } from '#lib/server/sites.ts';
import type { Token } from '../../models/Token';
import type { PageServerLoad } from './$types';

interface TeslaOAuthCookieState {
	nonce: string;
	trmnlUuid?: string | null;
}

export const load: PageServerLoad = async ({ cookies, fetch, url, request, locals }) => {
	const userId = locals.user?.id;
	const email = locals.user?.email;
	if (!userId || !email) {
		throw redirect(303, `/login?redirect=${encodeURIComponent('/tesla')}`);
	}

	const oauthError = url.searchParams.get('error') || url.searchParams.get('error_description');
	const code = url.searchParams.get('code');
	const incomingState = url.searchParams.get('state');
	const rawCookie = cookies.get('tesla_oauth_state');
	cookies.delete('tesla_oauth_state', { path: '/' });
	// Clear any legacy unscoped Tesla cookies from earlier sessions
	cookies.delete('access_token', { path: '/' });
	cookies.delete('refresh_token', { path: '/' });

	let parsedCookie: TeslaOAuthCookieState | null = null;
	if (rawCookie) {
		try {
			parsedCookie = JSON.parse(rawCookie) as TeslaOAuthCookieState;
		} catch {
			parsedCookie = null;
		}
	}

	const isValidState = await verifySecretConstantTime(incomingState, parsedCookie?.nonce);
	if (!isValidState) {
		return { error: 'Invalid or missing Tesla OAuth state. Please start again from /tesla.' };
	}

	if (oauthError) {
		return { error: 'Tesla authorization was declined or returned an error. Please try again.' };
	}

	if (!code) {
		return { error: 'Missing Tesla authorization code. Please start again from /tesla.' };
	}

	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);
	const redirectUri = `${origin}/redirect`;
	const tokenUrl =
		env.TESLA_TOKEN_URL || 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token';
	const clientId = env.CLIENT_ID || env.TESLA_CLIENT_ID || '';
	const clientSecret = env.CLIENT_SECRET || '';
	const audience = env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com';

	const res = await fetch(tokenUrl, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			client_id: clientId,
			client_secret: clientSecret,
			audience,
			redirect_uri: redirectUri
		})
	});

	if (!res.ok) {
		const errText = await res.text();
		logError('tesla_oauth_token_exchange_failed', {
			status: res.status,
			body: errText.slice(0, 500)
		});
		return { error: 'Failed to exchange Tesla authorization code. Please try again.' };
	}

	const item = (await res.json()) as Token;
	const db = getDb();
	const defaultSite = await getOrCreateDefaultSite(db, {
		id: userId,
		email,
		name: locals.user?.name
	});
	await upsertProviderConnection(db, {
		userId,
		siteId: defaultSite.id,
		provider: 'tesla',
		externalAccountId: defaultSite.tesla_site_id || null,
		accessToken: item.access_token,
		refreshToken: item.refresh_token
	});

	const [encryptedAccess, encryptedRefresh] = await Promise.all([
		encryptSecret(item.access_token),
		encryptSecret(item.refresh_token)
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

	const trmnlUuid = parsedCookie?.trmnlUuid;
	if (trmnlUuid) {
		const updated = await db
			.update(trmnlDevicesTable)
			.set({
				access_token: encryptedAccess,
				refresh_token: encryptedRefresh,
				updated_at: new Date().toISOString()
			})
			.where(and(eq(trmnlDevicesTable.uuid, trmnlUuid), eq(trmnlDevicesTable.user_id, userId)))
			.returning({ uuid: trmnlDevicesTable.uuid });

		if (updated.length === 0) {
			return { error: 'Forbidden: TRMNL device not owned by current user' };
		}

		throw redirect(303, `/trmnl/settings?uuid=${encodeURIComponent(trmnlUuid)}`);
	}

	throw redirect(303, '/tesla/sites');
};
