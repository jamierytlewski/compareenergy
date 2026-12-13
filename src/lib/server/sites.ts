import { and, asc, desc, eq } from 'drizzle-orm';
import {
	enphaseTokensTable,
	providerConnectionsTable,
	sitesTable,
	userEnergySitesTable,
	type ProviderConnection,
	type Site
} from '../../db/schema';
import { decryptSecret, encryptSecret } from './crypto';
import type { AppDb } from './db';

export type EnergyProvider = 'tesla' | 'enphase' | 'utilityapi' | 'ecobee';

/**
 * Resolves the user's primary household site, creating one and auto-linking
 * any legacy Tesla or Enphase site IDs if none exists yet.
 */
export async function getOrCreateDefaultSite(
	db: AppDb,
	user: { id: string; email: string; name?: string | null }
): Promise<Site> {
	const existing = await db
		.select()
		.from(sitesTable)
		.where(eq(sitesTable.user_id, user.id))
		.orderBy(asc(sitesTable.created_at), asc(sitesTable.id))
		.limit(1);

	const [legacyTeslaSites, enphaseTokens, connections] = await Promise.all([
		db
			.select()
			.from(userEnergySitesTable)
			.where(eq(userEnergySitesTable.user_email, user.email))
			.limit(1),
		db
			.select()
			.from(enphaseTokensTable)
			.where(eq(enphaseTokensTable.user_email, user.email))
			.orderBy(desc(enphaseTokensTable.updated_at))
			.limit(1),
		db.select().from(providerConnectionsTable).where(eq(providerConnectionsTable.user_id, user.id))
	]);

	const teslaConn = connections.find((c) => c.provider === 'tesla');
	const enphaseConn = connections.find((c) => c.provider === 'enphase');
	const utilityConn = connections.find((c) => c.provider === 'utilityapi');
	const ecobeeConn = connections.find((c) => c.provider === 'ecobee');

	const inferredTeslaSiteId =
		teslaConn?.external_account_id ?? legacyTeslaSites[0]?.site_id ?? null;
	const inferredEnphaseSystemId =
		enphaseConn?.external_account_id ?? enphaseTokens[0]?.system_id ?? null;
	const inferredUtilityMeterUid = utilityConn?.external_account_id ?? null;
	const inferredEcobeeThermostatId = ecobeeConn?.external_account_id ?? null;

	if (existing[0]) {
		const site = existing[0];
		const needsBackfill =
			(!site.tesla_site_id && inferredTeslaSiteId) ||
			(!site.enphase_system_id && inferredEnphaseSystemId) ||
			(!site.utilityapi_meter_uid && inferredUtilityMeterUid) ||
			(!site.ecobee_thermostat_id && inferredEcobeeThermostatId);

		if (needsBackfill) {
			const updatedAt = new Date().toISOString();
			const patch = {
				tesla_site_id: site.tesla_site_id ?? inferredTeslaSiteId,
				enphase_system_id: site.enphase_system_id ?? inferredEnphaseSystemId,
				utilityapi_meter_uid: site.utilityapi_meter_uid ?? inferredUtilityMeterUid,
				ecobee_thermostat_id: site.ecobee_thermostat_id ?? inferredEcobeeThermostatId,
				updated_at: updatedAt
			};
			await db.update(sitesTable).set(patch).where(eq(sitesTable.id, site.id));
			return { ...site, ...patch };
		}

		return site;
	}

	const nowIso = new Date().toISOString();
	const newSite: Site = {
		id: crypto.randomUUID(),
		user_id: user.id,
		name: legacyTeslaSites[0]?.site_name || 'Home Energy Site',
		timezone: 'America/Detroit',
		utility_name: null,
		tesla_site_id: inferredTeslaSiteId,
		enphase_system_id: inferredEnphaseSystemId,
		utilityapi_meter_uid: inferredUtilityMeterUid,
		ecobee_thermostat_id: inferredEcobeeThermostatId,
		created_at: nowIso,
		updated_at: nowIso
	};

	await db.insert(sitesTable).values(newSite);
	const earliest = await db
		.select()
		.from(sitesTable)
		.where(eq(sitesTable.user_id, user.id))
		.orderBy(asc(sitesTable.created_at), asc(sitesTable.id))
		.limit(1);
	return earliest[0] ?? newSite;
}

/**
 * Fetches a user's connection record for a specific provider with decrypted OAuth tokens.
 */
export async function getUserProviderConnection(
	db: AppDb,
	userId: string,
	provider: EnergyProvider
): Promise<ProviderConnection | null> {
	const rows = await db
		.select()
		.from(providerConnectionsTable)
		.where(
			and(
				eq(providerConnectionsTable.user_id, userId),
				eq(providerConnectionsTable.provider, provider)
			)
		)
		.orderBy(desc(providerConnectionsTable.updated_at))
		.limit(1);

	const row = rows[0];
	if (!row) return null;

	const [accessToken, refreshToken] = await Promise.all([
		decryptSecret(row.access_token),
		decryptSecret(row.refresh_token)
	]);

	return {
		...row,
		access_token: accessToken ?? '',
		refresh_token: refreshToken
	};
}

/**
 * Inserts or updates a provider connection cleanly without relying on SQLite NULL uniqueness,
 * encrypting OAuth tokens at rest before writing to D1.
 */
export async function upsertProviderConnection(
	db: AppDb,
	input: {
		userId: string;
		siteId: string | null;
		provider: EnergyProvider;
		externalAccountId?: string | null;
		accessToken: string;
		refreshToken?: string | null;
		expiresAt?: number | null;
		lastSyncAt?: string | null;
		metadataJson?: string | null;
	}
): Promise<ProviderConnection> {
	const existing = await getUserProviderConnection(db, input.userId, input.provider);
	const nowIso = new Date().toISOString();
	const plaintextRefresh =
		input.refreshToken !== undefined ? input.refreshToken : (existing?.refresh_token ?? null);
	const [encryptedAccess, encryptedRefresh] = await Promise.all([
		encryptSecret(input.accessToken),
		plaintextRefresh ? encryptSecret(plaintextRefresh) : Promise.resolve(plaintextRefresh)
	]);

	if (existing) {
		const dbPatch = {
			site_id: input.siteId ?? existing.site_id,
			external_account_id:
				input.externalAccountId !== undefined
					? input.externalAccountId
					: existing.external_account_id,
			access_token: encryptedAccess,
			refresh_token: encryptedRefresh,
			expires_at: input.expiresAt !== undefined ? input.expiresAt : existing.expires_at,
			last_sync_at: input.lastSyncAt !== undefined ? input.lastSyncAt : existing.last_sync_at,
			metadata_json: input.metadataJson !== undefined ? input.metadataJson : existing.metadata_json,
			updated_at: nowIso
		};

		await db
			.update(providerConnectionsTable)
			.set(dbPatch)
			.where(eq(providerConnectionsTable.id, existing.id));

		return {
			...existing,
			...dbPatch,
			access_token: input.accessToken,
			refresh_token: plaintextRefresh
		};
	}

	const id = crypto.randomUUID();
	const dbRow: ProviderConnection = {
		id,
		user_id: input.userId,
		site_id: input.siteId,
		provider: input.provider,
		external_account_id: input.externalAccountId ?? null,
		access_token: encryptedAccess,
		refresh_token: encryptedRefresh,
		expires_at: input.expiresAt ?? null,
		last_sync_at: input.lastSyncAt ?? null,
		metadata_json: input.metadataJson ?? null,
		created_at: nowIso,
		updated_at: nowIso
	};

	await db.insert(providerConnectionsTable).values(dbRow);
	return {
		...dbRow,
		access_token: input.accessToken,
		refresh_token: plaintextRefresh
	};
}
