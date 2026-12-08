import { redirect, type RequestHandler } from '@sveltejs/kit';
import { saveEnphaseToken } from '../../../db/enphase';
import { exchangeEnphaseCode, getEnphaseSystems, resolveRedirectUri } from '#lib/enphase.ts';
import { verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';

export const GET: RequestHandler = async ({ url, request, cookies, locals }) => {
	const email = locals.user?.email;
	if (!email) {
		throw redirect(303, '/login?redirect=/enphase');
	}

	const code = url.searchParams.get('code');
	const error = url.searchParams.get('error') || url.searchParams.get('error_description');

	if (error) {
		logError('enphase_oauth_error_callback', { oauthError: error });
		throw redirect(303, `/enphase?error=${encodeURIComponent(error)}`);
	}

	const expectedState = cookies.get('enphase_oauth_state');
	const incomingState = url.searchParams.get('state');
	cookies.delete('enphase_oauth_state', { path: '/' });

	const isValidState = await verifySecretConstantTime(incomingState, expectedState);
	if (!isValidState) {
		throw redirect(303, `/enphase?error=Invalid+or+missing+OAuth+state`);
	}

	if (!code) {
		throw redirect(303, `/enphase?error=Missing+authorization+code`);
	}

	const redirectUri = resolveRedirectUri(url, request);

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

		if (primarySystemId) {
			cookies.set('enphase_system_id', primarySystemId, {
				path: '/',
				httpOnly: true,
				secure: url.protocol === 'https:',
				sameSite: 'lax',
				maxAge: 60 * 60 * 24 * 365
			});
		}

		throw redirect(
			303,
			`/enphase?connected=true${primarySystemId ? `&system_id=${primarySystemId}` : ''}`
		);
	} catch (err: any) {
		if (err?.status === 303) throw err;
		logError('enphase_callback_failed', undefined, err);
		throw redirect(303, '/enphase?error=Token+exchange+failed');
	}
};
