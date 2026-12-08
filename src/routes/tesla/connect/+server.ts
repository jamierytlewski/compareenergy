import { env } from 'cloudflare:workers';
import { error, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, request, cookies, locals }) => {
	const userId = locals.user?.id;
	if (!userId) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	}

	const clientId = env.CLIENT_ID || env.TESLA_CLIENT_ID || '';
	if (!clientId) {
		throw error(500, 'Tesla OAuth CLIENT_ID is not configured on this server.');
	}

	const requestedTrmnlUuid =
		url.searchParams.get('trmnl_uuid')?.trim() || url.searchParams.get('uuid')?.trim() || null;

	let verifiedTrmnlUuid: string | null = null;
	if (requestedTrmnlUuid) {
		const db = getDb();
		const devices = await db
			.select()
			.from(trmnlDevicesTable)
			.where(
				and(eq(trmnlDevicesTable.uuid, requestedTrmnlUuid), eq(trmnlDevicesTable.user_id, userId))
			)
			.limit(1);
		if (devices.length === 0) {
			throw error(403, 'Forbidden: TRMNL device not owned by current user');
		}
		verifiedTrmnlUuid = requestedTrmnlUuid;
	}

	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);
	const nonce = crypto.randomUUID();
	cookies.set('tesla_oauth_state', JSON.stringify({ nonce, trmnlUuid: verifiedTrmnlUuid }), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: isHttpsOrigin(origin),
		maxAge: 600
	});

	const params = new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		scope: 'openid user_data energy_device_data offline_access',
		redirect_uri: `${origin}/redirect`,
		state: nonce
	});

	throw redirect(302, `https://auth.tesla.com/oauth2/v3/authorize?${params.toString()}`, {
		external: true
	});
};
