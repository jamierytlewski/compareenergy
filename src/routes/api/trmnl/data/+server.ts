import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { getDb } from '#lib/server/db.ts';
import { buildTrmnlRecipePayload, normalizeRecipeRange } from '#lib/server/trmnlData.ts';

export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) {
		return json({ error: 'Unauthorized: Bearer API token or session required' }, { status: 401 });
	}

	const range = normalizeRecipeRange(url.searchParams.get('range'));
	const siteId = url.searchParams.get('siteId');
	const db = getDb();

	const payload = await buildTrmnlRecipePayload(db, locals.user, {
		range,
		siteId,
		audience: env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com',
		fetchLiveBattery: true
	});

	const response = json(payload);
	response.headers.set('Cache-Control', 'no-store');
	return response;
};
