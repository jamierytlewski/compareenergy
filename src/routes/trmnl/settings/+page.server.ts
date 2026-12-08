import { env } from 'cloudflare:workers';
import { error, fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import { normalizeViewMode } from '#lib/trmnlMarkup.ts';
import type { Actions, PageServerLoad } from './$types';

function getFormText(formData: FormData, key: string, fallback = ''): string {
	const value = formData.get(key);
	return typeof value === 'string' ? value : fallback;
}

export const load: PageServerLoad = async ({ url, request, cookies, locals }) => {
	const uuid = url.searchParams.get('uuid');
	const teslaClientId = env.CLIENT_ID || env.TESLA_CLIENT_ID || '';

	if (!uuid) {
		return {
			requiresAuth: false,
			loginUrl: null,
			device: null,
			teslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: locals.user?.email ?? null
		};
	}

	if (!locals.user) {
		return {
			requiresAuth: true,
			loginUrl: `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`,
			device: null,
			teslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: null
		};
	}

	const db = getDb();
	const rows = await db
		.select()
		.from(trmnlDevicesTable)
		.where(eq(trmnlDevicesTable.uuid, uuid))
		.limit(1);

	const device = rows[0] ?? null;

	if (!device) {
		return {
			requiresAuth: false,
			loginUrl: null,
			device: null,
			teslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: locals.user.email
		};
	}

	if (device.user_id && device.user_id !== locals.user.id) {
		throw error(403, 'Forbidden: you do not own this TRMNL device');
	}

	// Claim unlinked device for the authenticated user
	if (!device.user_id) {
		await db
			.update(trmnlDevicesTable)
			.set({
				user_id: locals.user.id,
				user_email: locals.user.email,
				updated_at: new Date().toISOString()
			})
			.where(eq(trmnlDevicesTable.id, device.id));
		device.user_id = locals.user.id;
		device.user_email = locals.user.email;
	}

	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);
	const isHttps = isHttpsOrigin(origin);

	if (device.refresh_token && (!device.access_token || isJwtExpiringSoon(device.access_token))) {
		try {
			const token = await refreshTeslaToken(device.refresh_token, uuid);
			const nextRefresh = token.refresh_token || device.refresh_token;
			cookies.set('access_token', token.access_token, {
				path: '/',
				httpOnly: true,
				secure: isHttps,
				sameSite: 'lax'
			});
			cookies.set('refresh_token', nextRefresh, {
				path: '/',
				httpOnly: true,
				secure: isHttps,
				sameSite: 'lax'
			});
			device.access_token = token.access_token;
			device.refresh_token = nextRefresh;
		} catch (e) {
			logError('trmnl_tesla_token_refresh_failed', { uuid }, e);
		}
	}

	cookies.set('uuid', uuid, {
		path: '/',
		httpOnly: true,
		secure: isHttps,
		sameSite: 'lax'
	});

	return {
		requiresAuth: false,
		loginUrl: null,
		device: {
			id: device.id,
			uuid: device.uuid,
			energy_site_id: device.energy_site_id,
			hasTeslaToken: Boolean(device.access_token),
			view_mode: normalizeViewMode(device.view_mode),
			instance_label: device.instance_label || url.hostname,
			user_email: device.user_email
		},
		teslaClientId,
		defaultInstanceLabel: url.hostname,
		signedInEmail: locals.user.email
	};
};

export const actions: Actions = {
	save_settings: async ({ request, url, locals }) => {
		if (!locals.user) {
			return fail(401, { error: 'Please sign in to update TRMNL settings.' });
		}

		const formData = await request.formData();
		const uuid = getFormText(formData, 'uuid', url.searchParams.get('uuid') || '').trim();
		const viewMode = normalizeViewMode(getFormText(formData, 'view_mode', 'powerwall'));
		const instanceLabel = getFormText(formData, 'instance_label').trim() || url.hostname;

		if (!uuid) {
			return fail(400, { error: 'Missing TRMNL device UUID' });
		}

		const db = getDb();
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.uuid, uuid))
			.limit(1);

		const device = rows[0];
		if (!device) {
			return fail(404, { error: 'TRMNL device not found.' });
		}

		if (device.user_id && device.user_id !== locals.user.id) {
			return fail(403, { error: 'Forbidden: you do not own this TRMNL device.' });
		}

		await db
			.update(trmnlDevicesTable)
			.set({
				view_mode: viewMode,
				instance_label: instanceLabel,
				user_id: device.user_id ?? locals.user.id,
				user_email: device.user_email ?? locals.user.email,
				updated_at: new Date().toISOString()
			})
			.where(eq(trmnlDevicesTable.id, device.id));

		return {
			success: true,
			message: `TRMNL display settings saved (${viewMode}).`
		};
	}
};
