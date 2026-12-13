import { env } from 'cloudflare:workers';
import { and, eq, or } from 'drizzle-orm';
import { providerConnectionsTable, trmnlDevicesTable, usersTable } from '../db/schema';
import type { Me } from '../models/Me';
import type { Product } from '../models/Product';
import type { TeslaResponse } from '../models/TeslaResponse';
import type { Token } from '../models/Token';
import { decryptSecret, encryptSecret } from './server/crypto';
import { getDb } from './server/db';
import { logError } from './server/log';

function getTeslaConfig() {
	return {
		tokenUrl: env.TESLA_TOKEN_URL || 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token',
		clientId: env.CLIENT_ID || env.TESLA_CLIENT_ID || '',
		audience: env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com'
	};
}

export interface RefreshTeslaTokenContext {
	uuid?: string;
	userId?: string;
	email?: string;
}

export async function refreshTeslaToken(
	refresh_token: string,
	uuidOrContext?: string | RefreshTeslaTokenContext
) {
	const context: RefreshTeslaTokenContext =
		typeof uuidOrContext === 'string' ? { uuid: uuidOrContext } : (uuidOrContext ?? {});
	const plaintextRefresh = (await decryptSecret(refresh_token)) ?? '';
	if (!plaintextRefresh) {
		throw new Error('Missing Tesla refresh token');
	}

	const { tokenUrl, clientId } = getTeslaConfig();
	const res = await fetch(tokenUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: plaintextRefresh,
			client_id: clientId
		})
	});

	if (!res.ok) {
		const errorBody = await res.text();
		logError('tesla_token_refresh_failed', { status: res.status, body: errorBody.slice(0, 500) });
		throw new Error(`Failed to refresh Tesla token (${res.status})`);
	}

	const item = (await res.json()) as Token;
	const db = getDb();
	const nowIso = new Date().toISOString();
	const newRefreshToken = item.refresh_token || plaintextRefresh;
	const [encryptedAccess, encryptedRefresh] = await Promise.all([
		encryptSecret(item.access_token),
		encryptSecret(newRefreshToken)
	]);

	// Persist rotated Tesla tokens atomically across D1 tables; let errors propagate
	const trmnlUpdate = context.uuid
		? db
				.update(trmnlDevicesTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh,
					updated_at: nowIso
				})
				.where(eq(trmnlDevicesTable.uuid, context.uuid))
		: db
				.update(trmnlDevicesTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh,
					updated_at: nowIso
				})
				.where(
					or(
						eq(trmnlDevicesTable.refresh_token, refresh_token),
						eq(trmnlDevicesTable.refresh_token, plaintextRefresh)
					)
				);

	const providerUpdate = context.userId
		? db
				.update(providerConnectionsTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh,
					expires_at: item.expires_in ? Math.floor(Date.now() / 1000) + item.expires_in : null,
					updated_at: nowIso
				})
				.where(
					and(
						eq(providerConnectionsTable.provider, 'tesla'),
						eq(providerConnectionsTable.user_id, context.userId)
					)
				)
		: db
				.update(providerConnectionsTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh,
					expires_at: item.expires_in ? Math.floor(Date.now() / 1000) + item.expires_in : null,
					updated_at: nowIso
				})
				.where(
					and(
						eq(providerConnectionsTable.provider, 'tesla'),
						or(
							eq(providerConnectionsTable.refresh_token, refresh_token),
							eq(providerConnectionsTable.refresh_token, plaintextRefresh)
						)
					)
				);

	const usersUpdate = context.email
		? db
				.update(usersTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh
				})
				.where(eq(usersTable.email, context.email))
		: db
				.update(usersTable)
				.set({
					access_token: encryptedAccess,
					refresh_token: encryptedRefresh
				})
				.where(
					or(
						eq(usersTable.refresh_token, refresh_token),
						eq(usersTable.refresh_token, plaintextRefresh)
					)
				);

	await db.batch([trmnlUpdate, providerUpdate, usersUpdate]);

	return {
		...item,
		refresh_token: newRefreshToken
	};
}

export async function me(access_token: string) {
	const { audience } = getTeslaConfig();
	const res = await fetch(`${audience}/api/1/users/me`, {
		headers: { Authorization: `Bearer ${access_token}` }
	});
	if (!res.ok) {
		throw new Error('Failed to fetch Tesla user profile');
	}
	return (await res.json()) as TeslaResponse<Me>;
}

export async function getProducts(access_token: string) {
	const { audience } = getTeslaConfig();
	const res = await fetch(`${audience}/api/1/products`, {
		headers: { Authorization: `Bearer ${access_token}` }
	});
	if (!res.ok) {
		throw new Error('Failed to fetch Tesla products');
	}
	return (await res.json()) as TeslaResponse<Product[]>;
}
