import { error as kitError, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { trmnlDevicesTable } from '../../../db/schema';
import { getDb } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const authHeader = request.headers.get('authorization');
	if (!authHeader) {
		throw kitError(401, 'Missing Authorization header');
	}
	const token = authHeader.startsWith('Bearer ')
		? authHeader.slice(7).trim()
		: authHeader.split(' ')[1]?.trim();
	if (!token) {
		throw kitError(401, 'Invalid Authorization header format');
	}

	let payload: { user?: { uuid?: string }; uuid?: string };
	try {
		payload = (await request.json()) as { user?: { uuid?: string }; uuid?: string };
	} catch {
		throw kitError(400, 'Invalid JSON payload');
	}

	const uuid = payload?.user?.uuid || payload?.uuid;
	if (!uuid) {
		throw kitError(400, 'Missing user UUID in payload');
	}

	const db = getDb();
	let updated: { id: number }[];
	try {
		updated = await db
			.update(trmnlDevicesTable)
			.set({
				uuid,
				updated_at: new Date().toISOString()
			})
			.where(and(eq(trmnlDevicesTable.trmnl_access_token, token), isNull(trmnlDevicesTable.uuid)))
			.returning({
				id: trmnlDevicesTable.id
			});
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		const causeMessage =
			err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
		if (message.includes('UNIQUE constraint') || causeMessage.includes('UNIQUE constraint')) {
			throw kitError(409, 'UUID already linked');
		}
		throw err;
	}

	if (updated.length === 0) {
		throw kitError(404, 'No matching TRMNL installation found for token');
	}

	return json({ ok: true });
};
