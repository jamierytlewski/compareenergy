import { error as kitError, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { verifySecretConstantTime } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const authHeader = request.headers.get('authorization');
	const token = authHeader ? authHeader.split(' ')[1]?.trim() || '' : '';
	if (!token) {
		throw kitError(401, 'Missing Authorization bearer token');
	}

	let uuid: string | undefined;
	try {
		const payload = (await request.json()) as {
			user?: { uuid?: string };
			user_uuid?: string;
			uuid?: string;
		};
		uuid = payload?.user?.uuid || payload?.user_uuid || payload?.uuid;
	} catch {
		// Body might be empty
	}

	const db = getDb();

	if (uuid) {
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.uuid, uuid))
			.limit(1);

		const device = rows[0];
		if (!device) {
			return json({ status: 'ok' });
		}

		const isAuthorized = await verifySecretConstantTime(token, device.trmnl_access_token);
		if (!isAuthorized) {
			throw kitError(401, 'Invalid TRMNL access token');
		}

		await db.delete(trmnlDevicesTable).where(eq(trmnlDevicesTable.id, device.id));
	} else {
		await db.delete(trmnlDevicesTable).where(eq(trmnlDevicesTable.trmnl_access_token, token));
	}

	return json({ status: 'ok' });
};
