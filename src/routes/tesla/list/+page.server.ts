import { fail, redirect, type Actions } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { getProducts, refreshTeslaToken } from '#lib/tesla.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url, locals }) => {
	const userId = locals.user?.id;
	if (!userId) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	}

	const uuid = url.searchParams.get('uuid')?.trim() || cookies.get('uuid')?.trim();
	if (!uuid) {
		return { error: 'UUID is required' };
	}

	const db = getDb();
	const rows = await db
		.select()
		.from(trmnlDevicesTable)
		.where(and(eq(trmnlDevicesTable.uuid, uuid), eq(trmnlDevicesTable.user_id, userId)))
		.limit(1);

	if (rows.length === 0) {
		return { error: 'TRMNL device not found or not owned by current user' };
	}

	let accessToken = rows[0].access_token || cookies.get('access_token');
	let refreshToken = rows[0].refresh_token || cookies.get('refresh_token');

	if (!accessToken || !refreshToken) {
		return { error: 'No Tesla access token found for this device' };
	}

	try {
		if (isJwtExpiringSoon(accessToken)) {
			const token = await refreshTeslaToken(refreshToken, uuid);
			accessToken = token.access_token;
			refreshToken = token.refresh_token || refreshToken;
			const secure = url.protocol === 'https:';
			cookies.set('access_token', accessToken, {
				path: '/',
				httpOnly: true,
				secure,
				sameSite: 'lax'
			});
			cookies.set('refresh_token', refreshToken, {
				path: '/',
				httpOnly: true,
				secure,
				sameSite: 'lax'
			});
		}

		const item = await getProducts(accessToken);
		return { item, uuid };
	} catch (err) {
		logError('tesla_products_load_failed', { uuid }, err);
		return {
			error: 'Could not load Tesla products. Your Tesla session may have expired—try reconnecting.',
			uuid
		};
	}
};

export const actions: Actions = {
	default: async ({ request, cookies, url, locals }) => {
		const userId = locals.user?.id;
		if (!userId) {
			return fail(401, { success: false, error: 'Authentication required' });
		}

		const formData = await request.formData();
		const uuidFromForm = formData.get('uuid');
		const uuid =
			(typeof uuidFromForm === 'string' ? uuidFromForm.trim() : '') ||
			url.searchParams.get('uuid')?.trim() ||
			cookies.get('uuid')?.trim();
		const rawSiteId = formData.get('energy_site_id');
		const energy_site_id = typeof rawSiteId === 'string' ? rawSiteId.trim() : '';

		if (!uuid) {
			return fail(400, { success: false, error: 'Missing uuid' });
		}
		if (!energy_site_id) {
			return fail(400, { success: false, error: 'Missing energy_site_id' });
		}

		const db = getDb();
		const updated = await db
			.update(trmnlDevicesTable)
			.set({
				energy_site_id,
				site_id: energy_site_id,
				updated_at: new Date().toISOString()
			})
			.where(and(eq(trmnlDevicesTable.uuid, uuid), eq(trmnlDevicesTable.user_id, userId)))
			.returning();

		if (updated.length === 0) {
			return fail(404, { success: false, error: 'No matching owned TRMNL device found' });
		}

		throw redirect(303, `/trmnl/settings?uuid=${encodeURIComponent(uuid)}`);
	}
};
