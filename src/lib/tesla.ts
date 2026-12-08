import { env } from 'cloudflare:workers';
import { and, eq } from 'drizzle-orm';
import { providerConnectionsTable, trmnlDevicesTable, usersTable } from '../db/schema';
import type { Me } from '../models/Me';
import type { Product } from '../models/Product';
import type { TeslaResponse } from '../models/TeslaResponse';
import type { Token } from '../models/Token';
import { getDb } from './server/db';
import { logError } from './server/log';

function getTeslaConfig() {
	return {
		tokenUrl: env.TESLA_TOKEN_URL || 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token',
		clientId: env.CLIENT_ID || env.TESLA_CLIENT_ID || '',
		audience: env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com'
	};
}

export async function refreshTeslaToken(refresh_token: string, uuid?: string) {
	const { tokenUrl, clientId } = getTeslaConfig();
	const res = await fetch(tokenUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token,
			client_id: clientId
		})
	});

	if (!res.ok) {
		const errorBody = await res.text();
		logError('tesla_token_refresh_failed', { status: res.status, body: errorBody.slice(0, 500) });
		throw new Error(`Failed to refresh token: ${res.statusText} - ${errorBody}`);
	}

	const item = (await res.json()) as Token;
	const db = getDb();
	const nowIso = new Date().toISOString();
	const newRefreshToken = item.refresh_token || refresh_token;

	// Persist rotated Tesla tokens atomically across all D1 tables; let errors propagate
	const trmnlUpdate = uuid
		? db
				.update(trmnlDevicesTable)
				.set({
					access_token: item.access_token,
					refresh_token: newRefreshToken,
					updated_at: nowIso
				})
				.where(eq(trmnlDevicesTable.uuid, uuid))
		: db
				.update(trmnlDevicesTable)
				.set({
					access_token: item.access_token,
					refresh_token: newRefreshToken,
					updated_at: nowIso
				})
				.where(eq(trmnlDevicesTable.refresh_token, refresh_token));

	const providerUpdate = db
		.update(providerConnectionsTable)
		.set({
			access_token: item.access_token,
			refresh_token: newRefreshToken,
			expires_at: item.expires_in ? Math.floor(Date.now() / 1000) + item.expires_in : null,
			updated_at: nowIso
		})
		.where(
			and(
				eq(providerConnectionsTable.provider, 'tesla'),
				eq(providerConnectionsTable.refresh_token, refresh_token)
			)
		);

	const usersUpdate = db
		.update(usersTable)
		.set({
			access_token: item.access_token,
			refresh_token: newRefreshToken
		})
		.where(eq(usersTable.refresh_token, refresh_token));

	await db.batch([trmnlUpdate, providerUpdate, usersUpdate]);

	return item;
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
