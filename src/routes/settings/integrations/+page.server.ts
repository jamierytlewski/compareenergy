import { fail, redirect } from '@sveltejs/kit';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import {
	apiTokensTable,
	ecobeeRuntimeIntervalsTable,
	enphaseTokensTable,
	providerConnectionsTable,
	sitesTable,
	trmnlDevicesTable,
	userEnergySitesTable,
	utilityapiIntervalsTable
} from '../../../db/schema';
import { generateApiToken, sha256Hex } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { getOrCreateDefaultSite } from '#lib/server/sites.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		redirect(303, '/login?redirect=/settings/integrations');
	}

	const db = getDb();
	const userId = locals.user.id;
	const userEmail = locals.user.email;

	const [defaultSite, connections, sites, legacySites, enphaseTokens, trmnlDevices, apiTokens] =
		await Promise.all([
			getOrCreateDefaultSite(db, locals.user),
			db
				.select()
				.from(providerConnectionsTable)
				.where(eq(providerConnectionsTable.user_id, userId)),
			db.select().from(sitesTable).where(eq(sitesTable.user_id, userId)),
			db.select().from(userEnergySitesTable).where(eq(userEnergySitesTable.user_email, userEmail)),
			db.select().from(enphaseTokensTable).where(eq(enphaseTokensTable.user_email, userEmail)),
			db
				.select({
					id: trmnlDevicesTable.id,
					uuid: trmnlDevicesTable.uuid,
					view_mode: trmnlDevicesTable.view_mode,
					instance_label: trmnlDevicesTable.instance_label,
					energy_site_id: trmnlDevicesTable.energy_site_id,
					updated_at: trmnlDevicesTable.updated_at
				})
				.from(trmnlDevicesTable)
				.where(eq(trmnlDevicesTable.user_id, userId)),
			db
				.select({
					id: apiTokensTable.id,
					name: apiTokensTable.name,
					scopes: apiTokensTable.scopes,
					expires_at: apiTokensTable.expires_at,
					last_used_at: apiTokensTable.last_used_at,
					created_at: apiTokensTable.created_at
				})
				.from(apiTokensTable)
				.where(eq(apiTokensTable.user_id, userId))
				.orderBy(desc(apiTokensTable.created_at))
		]);

	const teslaConn = connections.find((c) => c.provider === 'tesla');
	const enphaseConn = connections.find((c) => c.provider === 'enphase');
	const utilityConn = connections.find((c) => c.provider === 'utilityapi');
	const ecobeeConn = connections.find((c) => c.provider === 'ecobee');

	const utilityMeterUid = utilityConn?.external_account_id || defaultSite.utilityapi_meter_uid;
	const ecobeeThermostatId = ecobeeConn?.external_account_id || defaultSite.ecobee_thermostat_id;

	const [utilityCountRows, ecobeeCountRows] = await Promise.all([
		utilityMeterUid
			? db
					.select({ count: sql<number>`COUNT(*)` })
					.from(utilityapiIntervalsTable)
					.where(
						and(
							eq(utilityapiIntervalsTable.meter_uid, utilityMeterUid),
							or(
								eq(utilityapiIntervalsTable.site_id, defaultSite.id),
								isNull(utilityapiIntervalsTable.site_id)
							)
						)
					)
			: Promise.resolve([{ count: 0 }]),
		ecobeeThermostatId
			? db
					.select({ count: sql<number>`COUNT(*)` })
					.from(ecobeeRuntimeIntervalsTable)
					.where(
						and(
							eq(ecobeeRuntimeIntervalsTable.thermostat_id, ecobeeThermostatId),
							eq(ecobeeRuntimeIntervalsTable.site_id, defaultSite.id)
						)
					)
			: Promise.resolve([{ count: 0 }])
	]);

	const utilityCount = Number(utilityCountRows[0]?.count ?? 0);
	const ecobeeCount = Number(ecobeeCountRows[0]?.count ?? 0);

	return {
		user: {
			id: locals.user.id,
			name: locals.user.name,
			email: locals.user.email
		},
		sites,
		integrations: {
			tesla: {
				connected: Boolean(teslaConn) || legacySites.length > 0,
				detail:
					teslaConn?.external_account_id ||
					(legacySites.length > 0 ? `${legacySites.length} site(s) linked` : null),
				lastSync: teslaConn?.last_sync_at || null
			},
			enphase: {
				connected: Boolean(enphaseConn) || enphaseTokens.length > 0,
				detail:
					enphaseConn?.external_account_id ||
					enphaseTokens[0]?.system_name ||
					enphaseTokens[0]?.system_id ||
					null,
				lastSync: enphaseConn?.last_sync_at || enphaseTokens[0]?.last_sync_at || null
			},
			utilityapi: {
				connected: Boolean(utilityConn) || Boolean(utilityMeterUid),
				detail: utilityMeterUid
					? `Meter ${utilityMeterUid} (${utilityCount.toLocaleString()} intervals)`
					: null,
				lastSync: utilityConn?.last_sync_at || null
			},
			ecobee: {
				connected: Boolean(ecobeeConn) || ecobeeCount > 0,
				detail: ecobeeThermostatId
					? `Thermostat ${ecobeeThermostatId} (${ecobeeCount.toLocaleString()} intervals)`
					: ecobeeCount > 0
						? `${ecobeeCount.toLocaleString()} CSV intervals imported`
						: null,
				lastSync: ecobeeConn?.last_sync_at || null
			},
			trmnl: {
				connected: trmnlDevices.length > 0,
				devices: trmnlDevices
			}
		},
		apiTokens
	};
};

export const actions: Actions = {
	create_token: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });
		if (locals.session?.id.startsWith('api_token_')) {
			return fail(403, { error: 'API tokens cannot create other API tokens' });
		}

		const formData = await request.formData();
		const rawName = formData.get('name');
		const name = typeof rawName === 'string' ? rawName.trim() : '';
		if (!name) {
			return fail(400, { error: 'Token name is required' });
		}

		const db = getDb();
		const rawToken = generateApiToken();
		const tokenHash = await sha256Hex(rawToken);
		const id = crypto.randomUUID();
		const now = new Date();
		const expiresAt = new Date(now.getTime() + 180 * 86_400_000).toISOString();

		await db.insert(apiTokensTable).values({
			id,
			user_id: locals.user.id,
			name,
			token_hash: tokenHash,
			scopes: 'tui:read,ai:ask',
			expires_at: expiresAt,
			created_at: now.toISOString()
		});

		return {
			success: true,
			newToken: rawToken,
			newTokenName: name
		};
	},

	revoke_token: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Authentication required' });
		if (locals.session?.id.startsWith('api_token_')) {
			return fail(403, { error: 'API tokens cannot revoke API tokens' });
		}

		const formData = await request.formData();
		const rawTokenId = formData.get('token_id');
		const tokenId = typeof rawTokenId === 'string' ? rawTokenId.trim() : '';
		if (!tokenId) {
			return fail(400, { error: 'Missing token_id' });
		}

		const db = getDb();
		await db
			.delete(apiTokensTable)
			.where(and(eq(apiTokensTable.id, tokenId), eq(apiTokensTable.user_id, locals.user.id)));

		return {
			success: true,
			message: 'API token revoked.'
		};
	}
};
