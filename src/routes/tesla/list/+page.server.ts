import { fail, redirect, type Actions } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { sitesTable, trmnlDevicesTable } from '../../../db/schema';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { decryptSecret } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { getOrCreateDefaultSite, getUserProviderConnection } from '#lib/server/sites.ts';
import { isValidTeslaSiteId } from '#lib/server/validation.ts';
import { getProducts, refreshTeslaToken } from '#lib/tesla.ts';
import type { PageServerLoad } from './$types';

export interface SafeTeslaSiteOption {
	id: string;
	energy_site_id: number;
	site_name: string | null;
	resource_type: string | null;
}

async function resolveOwnedDeviceTeslaTokens(
	db: ReturnType<typeof getDb>,
	device: typeof trmnlDevicesTable.$inferSelect,
	userId: string
): Promise<{ accessToken: string | null; refreshToken: string | null }> {
	let accessToken = await decryptSecret(device.access_token);
	let refreshToken = await decryptSecret(device.refresh_token);

	if (!accessToken || !refreshToken) {
		const conn = await getUserProviderConnection(db, userId, 'tesla');
		if (conn?.access_token && conn?.refresh_token) {
			accessToken = conn.access_token;
			refreshToken = conn.refresh_token;
		}
	}

	return { accessToken, refreshToken };
}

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

	let { accessToken, refreshToken } = await resolveOwnedDeviceTeslaTokens(db, rows[0], userId);
	if (!accessToken || !refreshToken) {
		return { error: 'No Tesla access token found for this device' };
	}

	try {
		if (isJwtExpiringSoon(accessToken)) {
			const token = await refreshTeslaToken(refreshToken, {
				uuid,
				userId,
				email: locals.user?.email
			});
			accessToken = token.access_token;
			refreshToken = token.refresh_token || refreshToken;
		}

		const products = await getProducts(accessToken);
		const safeSites: SafeTeslaSiteOption[] = (products.response ?? [])
			.filter((p): p is typeof p & { energy_site_id: number } => p.energy_site_id != null)
			.map((p) => ({
				id: String(p.id),
				energy_site_id: p.energy_site_id,
				site_name: p.site_name ?? null,
				resource_type: p.resource_type ?? null
			}));

		return { item: { response: safeSites }, uuid };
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
		const email = locals.user?.email;
		if (!userId || !email) {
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
		if (!isValidTeslaSiteId(energy_site_id)) {
			return fail(400, { success: false, error: 'Invalid energy_site_id' });
		}

		const db = getDb();
		const deviceRows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(and(eq(trmnlDevicesTable.uuid, uuid), eq(trmnlDevicesTable.user_id, userId)))
			.limit(1);

		const device = deviceRows[0];
		if (!device) {
			return fail(404, { success: false, error: 'No matching owned TRMNL device found' });
		}

		let { accessToken, refreshToken } = await resolveOwnedDeviceTeslaTokens(db, device, userId);
		if (!accessToken) {
			return fail(403, {
				success: false,
				error: 'Connect your Tesla account before binding an energy site.'
			});
		}

		try {
			if (isJwtExpiringSoon(accessToken)) {
				if (!refreshToken) {
					return fail(403, {
						success: false,
						error: 'Reconnect your Tesla account to verify site ownership.'
					});
				}
				const refreshed = await refreshTeslaToken(refreshToken, { uuid, userId, email });
				accessToken = refreshed.access_token;
			}

			const products = await getProducts(accessToken);
			const authorizedIds = new Set(
				(products.response ?? [])
					.filter((p) => p.energy_site_id != null)
					.map((p) => String(p.energy_site_id))
			);

			if (!authorizedIds.has(energy_site_id)) {
				return fail(403, {
					success: false,
					error: 'The selected Tesla site is not authorized for your account.'
				});
			}
		} catch (err) {
			logError('tesla_list_site_verify_failed', { uuid }, err);
			return fail(502, {
				success: false,
				error: 'Could not verify Tesla site ownership. Please reconnect and try again.'
			});
		}

		const matchingSites = await db
			.select({ id: sitesTable.id })
			.from(sitesTable)
			.where(and(eq(sitesTable.user_id, userId), eq(sitesTable.tesla_site_id, energy_site_id)))
			.limit(1);

		const resolvedSiteId =
			matchingSites[0]?.id ??
			(
				await getOrCreateDefaultSite(db, {
					id: userId,
					email,
					name: locals.user?.name
				})
			).id;

		const updated = await db
			.update(trmnlDevicesTable)
			.set({
				energy_site_id,
				site_id: resolvedSiteId,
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
