import { redirect, type Actions } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { sitesTable, userEnergySitesTable, usersTable } from '../../../db/schema';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { decryptSecret } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import {
	getOrCreateDefaultSite,
	getUserProviderConnection,
	upsertProviderConnection
} from '#lib/server/sites.ts';
import { getProducts, refreshTeslaToken } from '#lib/tesla.ts';
import type { PageServerLoad } from './$types';

export interface SafeTeslaProduct {
	id: string;
	energy_site_id: number;
	site_name: string | null;
	resource_type: string | null;
}

async function resolveUserTeslaTokens(
	db: ReturnType<typeof getDb>,
	userId: string,
	email: string
): Promise<{ accessToken: string | null; refreshToken: string | null }> {
	const conn = await getUserProviderConnection(db, userId, 'tesla');
	if (conn?.access_token && conn?.refresh_token) {
		return { accessToken: conn.access_token, refreshToken: conn.refresh_token };
	}

	const userRows = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
	if (userRows[0]) {
		const [accessToken, refreshToken] = await Promise.all([
			decryptSecret(userRows[0].access_token),
			decryptSecret(userRows[0].refresh_token)
		]);
		return { accessToken, refreshToken };
	}

	return { accessToken: null, refreshToken: null };
}

export const load: PageServerLoad = async ({ cookies, locals }) => {
	const email = locals.user?.email;
	const userId = locals.user?.id;
	if (!email || !userId) {
		redirect(303, '/login?redirect=/tesla/sites');
	}

	// Clear any legacy unscoped Tesla token cookies
	cookies.delete('access_token', { path: '/' });
	cookies.delete('refresh_token', { path: '/' });

	const db = getDb();
	let { accessToken, refreshToken } = await resolveUserTeslaTokens(db, userId, email);

	if (!accessToken || !refreshToken) {
		return {
			error: 'No Tesla access token found. Connect your Tesla account first.',
			item: null,
			selectedSiteIds: [] as string[]
		};
	}

	try {
		if (isJwtExpiringSoon(accessToken)) {
			const token = await refreshTeslaToken(refreshToken, { userId, email });
			accessToken = token.access_token;
			refreshToken = token.refresh_token || refreshToken;
		}

		const [products, existingSites] = await Promise.all([
			getProducts(accessToken),
			db
				.select({ site_id: userEnergySitesTable.site_id })
				.from(userEnergySitesTable)
				.where(eq(userEnergySitesTable.user_email, email))
		]);

		const safeProducts: SafeTeslaProduct[] = (products.response ?? [])
			.filter((p): p is typeof p & { energy_site_id: number } => p.energy_site_id != null)
			.map((p) => ({
				id: String(p.id),
				energy_site_id: p.energy_site_id,
				site_name: p.site_name ?? null,
				resource_type: p.resource_type ?? null
			}));

		return {
			item: { response: safeProducts },
			selectedSiteIds: existingSites.map((s) => s.site_id),
			error: null as string | null
		};
	} catch (err) {
		logError('tesla_sites_load_failed', { userId }, err);
		return {
			error: 'Could not load Tesla products. Your Tesla session may have expired—try reconnecting.',
			item: null,
			selectedSiteIds: [] as string[]
		};
	}
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const email = locals.user?.email;
		const userId = locals.user?.id;
		if (!email || !userId) {
			return { success: false, error: 'Authentication required' };
		}

		const formData = await request.formData();
		const energy_site_ids = formData.getAll('energy_site_ids') as string[];

		if (!energy_site_ids || energy_site_ids.length === 0) {
			return { success: false, error: 'No energy sites selected' };
		}

		const db = getDb();

		try {
			let { accessToken, refreshToken } = await resolveUserTeslaTokens(db, userId, email);
			if (!accessToken) {
				return { success: false, error: 'Connect your Tesla account before selecting sites.' };
			}
			if (isJwtExpiringSoon(accessToken)) {
				if (!refreshToken) {
					return {
						success: false,
						error: 'Reconnect your Tesla account to verify site ownership.'
					};
				}
				const token = await refreshTeslaToken(refreshToken, { userId, email });
				accessToken = token.access_token;
				refreshToken = token.refresh_token || refreshToken;
			}
			const products = await getProducts(accessToken);
			const authorizedSites = new Map(
				products.response
					.filter((product) => product.energy_site_id != null)
					.map((product) => [String(product.energy_site_id), product])
			);
			if (energy_site_ids.some((id) => typeof id !== 'string' || !authorizedSites.has(id))) {
				return {
					success: false,
					error: 'The selected Tesla site is not authorized for your account.'
				};
			}

			const valuesToInsert = [...new Set(energy_site_ids)].map((id) => {
				return {
					user_email: email,
					site_id: id,
					site_name: authorizedSites.get(id)?.site_name || 'Unnamed Site'
				};
			});

			await db.batch([
				db.delete(userEnergySitesTable).where(eq(userEnergySitesTable.user_email, email)),
				db.insert(userEnergySitesTable).values(valuesToInsert)
			]);

			// Also keep provider_connections and default site in sync for primary Tesla site
			const defaultSite = await getOrCreateDefaultSite(db, {
				id: userId,
				email,
				name: locals.user?.name
			});
			const primarySiteId = String(energy_site_ids[0]);
			await db
				.update(sitesTable)
				.set({
					tesla_site_id: primarySiteId,
					name: valuesToInsert[0]?.site_name || defaultSite.name,
					updated_at: new Date().toISOString()
				})
				.where(eq(sitesTable.id, defaultSite.id));

			if (accessToken && refreshToken) {
				await upsertProviderConnection(db, {
					userId,
					siteId: defaultSite.id,
					provider: 'tesla',
					externalAccountId: primarySiteId,
					accessToken,
					refreshToken
				});
			}
		} catch (error) {
			logError('tesla_sites_update_failed', { userId }, error);
			return { success: false, error: 'Failed to update selected energy sites' };
		}

		redirect(303, `/tesla/energy`);
	}
};
