import { error as kitError, json } from '@sveltejs/kit';
import { eq, or } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { hashTrmnlAccessToken } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const authHeader = request.headers.get('authorization');
	if (!authHeader) {
		throw kitError(401, 'Missing Authorization header');
	}
	const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
	if (!token) {
		throw kitError(401, 'Invalid Authorization header format');
	}

	let payload: { user?: { uuid?: string }; user_uuid?: string; uuid?: string };
	try {
		payload = (await request.json()) as {
			user?: { uuid?: string };
			user_uuid?: string;
			uuid?: string;
		};
	} catch {
		throw kitError(400, 'Invalid JSON payload');
	}

	const uuid = (payload?.user?.uuid || payload?.user_uuid || payload?.uuid)?.trim();
	if (!uuid) {
		throw kitError(400, 'Missing user UUID in payload');
	}

	const hashedToken = await hashTrmnlAccessToken(token);
	const db = getDb();
	const existingRows = await db
		.select({ id: trmnlDevicesTable.id, uuid: trmnlDevicesTable.uuid })
		.from(trmnlDevicesTable)
		.where(
			or(
				eq(trmnlDevicesTable.trmnl_access_token, hashedToken),
				eq(trmnlDevicesTable.trmnl_access_token, token)
			)
		)
		.limit(1);

	const existing = existingRows[0];
	if (!existing) {
		throw kitError(404, 'No matching TRMNL installation found for token');
	}

	if (existing.uuid === uuid) {
		return json({ ok: true });
	}
	if (existing.uuid && existing.uuid !== uuid) {
		throw kitError(409, 'UUID already linked');
	}

	try {
		await db
			.update(trmnlDevicesTable)
			.set({
				uuid,
				updated_at: new Date().toISOString()
			})
			.where(eq(trmnlDevicesTable.id, existing.id));
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		const causeMessage =
			err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
		if (message.includes('UNIQUE constraint') || causeMessage.includes('UNIQUE constraint')) {
			throw kitError(409, 'UUID already linked');
		}
		throw err;
	}

	return json({ ok: true });
};
