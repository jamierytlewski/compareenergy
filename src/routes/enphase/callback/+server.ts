import { env } from 'cloudflare:workers';
import { redirect, type RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { saveEnphaseToken } from '../../../db/enphase';
import { sitesTable } from '../../../db/schema';
import { exchangeEnphaseCode, getEnphaseSystems, resolveRedirectUri } from '#lib/enphase.ts';
import { verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';
import { getOrCreateDefaultSite, upsertProviderConnection } from '#lib/server/sites.ts';

export const GET: RequestHandler = async ({ url, request, cookies, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		throw redirect(303, '/login?redirect=/enphase');
	}

	const code = url.searchParams.get('code');
	const error = url.searchParams.get('error') || url.searchParams.get('error_description');

	if (error) {
		logError('enphase_oauth_error_callback', { oauthError: error });
		throw redirect(303, '/enphase?error=oauth_error');
	}

	const expectedState = cookies.get('enphase_oauth_state');
	const incomingState = url.searchParams.get('state');
	cookies.delete('enphase_oauth_state', { path: '/' });

	const isValidState = await verifySecretConstantTime(incomingState, expectedState);
	if (!isValidState) {
		throw redirect(303, '/enphase?error=oauth_state');
	}

	if (!code) {
		throw redirect(303, '/enphase?error=missing_code');
	}

	const redirectUri = resolveRedirectUri(url, request);
	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);

	try {
		const tokenData = await exchangeEnphaseCode(code, redirectUri);
		const expiresAt = Math.floor(Date.now() / 1000) + (tokenData.expires_in || 86400);

		let primarySystemId: string | null = null;
		let primarySystemName: string | null = null;

		try {
			const systemsResponse = await getEnphaseSystems(tokenData.access_token);
			if (systemsResponse.systems && systemsResponse.systems.length > 0) {
				primarySystemId = String(systemsResponse.systems[0].system_id);
				primarySystemName =
					systemsResponse.systems[0].name ||
					systemsResponse.systems[0].public_name ||
					`System ${primarySystemId}`;
			}
		} catch (sysErr) {
			logWarn('enphase_systems_autofetch_failed', { source: 'oauth_callback' }, sysErr);
		}

		const db = getDb();
		await saveEnphaseToken(db, {
			user_email: email,
			system_id: primarySystemId,
			system_name: primarySystemName,
			access_token: tokenData.access_token,
			refresh_token: tokenData.refresh_token,
			expires_at: expiresAt
		});

		const defaultSite = await getOrCreateDefaultSite(db, {
			id: userId,
			email,
			name: locals.user?.name
		});
		if (primarySystemId) {
			await db
				.update(sitesTable)
				.set({ enphase_system_id: primarySystemId, updated_at: new Date().toISOString() })
				.where(eq(sitesTable.id, defaultSite.id));
		}
		await upsertProviderConnection(db, {
			userId,
			siteId: defaultSite.id,
			provider: 'enphase',
			externalAccountId: primarySystemId,
			accessToken: tokenData.access_token,
			refreshToken: tokenData.refresh_token,
			expiresAt
		});

		if (primarySystemId) {
			cookies.set('enphase_system_id', primarySystemId, {
				path: '/',
				httpOnly: true,
				secure: isHttpsOrigin(origin),
				sameSite: 'lax',
				maxAge: 60 * 60 * 24 * 365
			});
		}

		throw redirect(
			303,
			`/enphase?connected=true${primarySystemId ? `&system_id=${encodeURIComponent(primarySystemId)}` : ''}`
		);
	} catch (err: unknown) {
		if (
			typeof err === 'object' &&
			err !== null &&
			'status' in err &&
			(err as { status: number }).status === 303
		) {
			throw err;
		}
		logError('enphase_callback_failed', undefined, err);
		throw redirect(303, '/enphase?error=token_exchange');
	}
};
