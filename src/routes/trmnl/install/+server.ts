import { env } from 'cloudflare:workers';
import { trmnlDevicesTable } from '../../../db/schema';
import { hashTrmnlAccessToken } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';

function isAllowedTrmnlHost(hostname: string): boolean {
	return (
		hostname === 'usetrmnl.com' ||
		hostname.endsWith('.usetrmnl.com') ||
		hostname === 'trmnl.com' ||
		hostname.endsWith('.trmnl.com')
	);
}

export const GET: RequestHandler = async ({ url }) => {
	const installationCallbackUrl = url.searchParams.get('installation_callback_url');
	const code = url.searchParams.get('code')?.trim();

	if (!code) {
		return new Response('Missing TRMNL authorization code', { status: 400 });
	}

	const params = new URLSearchParams({
		code,
		grant_type: 'authorization_code'
	});
	if (env.TRMNL_CLIENT_ID) params.set('client_id', env.TRMNL_CLIENT_ID);
	if (env.TRMNL_CLIENT_SECRET) params.set('client_secret', env.TRMNL_CLIENT_SECRET);

	const response = await fetch('https://trmnl.com/oauth/token', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: params.toString()
	});

	if (!response.ok) {
		const errBody = await response.text();
		console.error(
			JSON.stringify({
				event: 'trmnl_install_token_exchange_failed',
				status: response.status,
				body: errBody.slice(0, 300)
			})
		);
		return new Response('TRMNL OAuth token exchange failed', { status: 502 });
	}

	const data = (await response.json()) as { access_token?: string };
	const trmnlAccessToken = data.access_token?.trim();
	if (!trmnlAccessToken) {
		console.warn(JSON.stringify({ event: 'trmnl_install_missing_access_token' }));
		return new Response('TRMNL OAuth response missing access token', { status: 502 });
	}

	const hashedToken = await hashTrmnlAccessToken(trmnlAccessToken);
	const db = getDb();
	const nowIso = new Date().toISOString();
	await db
		.insert(trmnlDevicesTable)
		.values({
			trmnl_access_token: hashedToken,
			view_mode: 'powerwall',
			instance_label: url.hostname,
			created_at: nowIso,
			updated_at: nowIso
		})
		.onConflictDoUpdate({
			target: trmnlDevicesTable.trmnl_access_token,
			set: {
				updated_at: nowIso
			}
		});

	let safeRedirectUrl = 'https://trmnl.com';
	if (installationCallbackUrl) {
		try {
			const parsed = new URL(installationCallbackUrl);
			if (
				parsed.protocol === 'https:' &&
				!parsed.username &&
				!parsed.password &&
				isAllowedTrmnlHost(parsed.hostname)
			) {
				safeRedirectUrl = parsed.toString();
			}
		} catch {
			// fallback to safe url
		}
	}

	return new Response(null, {
		status: 302,
		headers: {
			Location: safeRedirectUrl
		}
	});
};
