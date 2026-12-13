import { env } from 'cloudflare:workers';
import { error, fail, redirect } from '@sveltejs/kit';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { sitesTable, trmnlDevicesTable, userEnergySitesTable } from '../../../db/schema';
import { isJwtExpiringSoon } from '#lib/jwt.ts';
import { decryptSecret } from '#lib/server/crypto.ts';
import { getDb, type AppDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from '#lib/server/origin.ts';
import { verifyTrmnlManagementJwt } from '#lib/server/trmnlJwt.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import { normalizeViewMode } from '#lib/trmnlMarkup.ts';
import type { Actions, PageServerLoad } from './$types';

export interface LinkedTrmnlDeviceSummary {
	id: number;
	uuid: string | null;
	view_mode: string;
	instance_label: string | null;
	energy_site_id: string | null;
}

function isDevOrTestRuntime(): boolean {
	return (
		Boolean(import.meta.env?.DEV) ||
		(typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')
	);
}

function getFormText(formData: FormData, key: string, fallback = ''): string {
	const value = formData.get(key);
	return typeof value === 'string' ? value : fallback;
}

async function evaluateUnclaimedDeviceAuthorization(
	db: AppDb,
	device: typeof trmnlDevicesTable.$inferSelect,
	effectiveUuid: string,
	jwtParam: string,
	user: { id: string; email: string }
): Promise<{ authorized: boolean; error: string | null }> {
	if (jwtParam && effectiveUuid) {
		const jwtResult = await verifyTrmnlManagementJwt(jwtParam, {
			expectedUuid: effectiveUuid,
			expectedAudience: env.TRMNL_CLIENT_ID || null,
			requireAudience: !isDevOrTestRuntime()
		});
		if (jwtResult.valid) {
			return { authorized: true, error: null };
		}
		logWarn('trmnl_settings_jwt_invalid', {
			uuid: effectiveUuid,
			reason: jwtResult.reason
		});
		return {
			authorized: false,
			error:
				'Invalid or expired TRMNL authorization link. Open this page again from your TRMNL plugin settings.'
		};
	}

	if (device.energy_site_id) {
		const [ownedSite, legacyOwnedSite] = await Promise.all([
			db
				.select({ id: sitesTable.id })
				.from(sitesTable)
				.where(
					and(eq(sitesTable.user_id, user.id), eq(sitesTable.tesla_site_id, device.energy_site_id))
				)
				.limit(1),
			db
				.select({ id: userEnergySitesTable.id })
				.from(userEnergySitesTable)
				.where(
					and(
						eq(userEnergySitesTable.user_email, user.email),
						eq(userEnergySitesTable.site_id, device.energy_site_id)
					)
				)
				.limit(1)
		]);
		if (ownedSite.length > 0 || legacyOwnedSite.length > 0) {
			return { authorized: true, error: null };
		}
	}

	return {
		authorized: false,
		error:
			'Open this page from your TRMNL plugin settings (with a valid signed link) to claim an unlinked device.'
	};
}

export const load: PageServerLoad = async ({ url, request, cookies, locals }) => {
	const uuidParam = url.searchParams.get('uuid')?.trim() || '';
	const jwtParam = url.searchParams.get('jwt')?.trim() || '';
	const hasTeslaClientId = Boolean(env.CLIENT_ID || env.TESLA_CLIENT_ID);

	if (!locals.user) {
		if (!uuidParam) {
			return {
				requiresAuth: false,
				loginUrl: null,
				device: null,
				pendingClaim: null,
				linkedDevices: [] as LinkedTrmnlDeviceSummary[],
				jwtError: null as string | null,
				hasTeslaClientId,
				defaultInstanceLabel: url.hostname,
				signedInEmail: null
			};
		}

		return {
			requiresAuth: true,
			loginUrl: `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`,
			device: null,
			pendingClaim: null,
			linkedDevices: [] as LinkedTrmnlDeviceSummary[],
			jwtError: null as string | null,
			hasTeslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: null
		};
	}

	const db = getDb();
	const linkedDevices = await db
		.select({
			id: trmnlDevicesTable.id,
			uuid: trmnlDevicesTable.uuid,
			view_mode: trmnlDevicesTable.view_mode,
			instance_label: trmnlDevicesTable.instance_label,
			energy_site_id: trmnlDevicesTable.energy_site_id
		})
		.from(trmnlDevicesTable)
		.where(eq(trmnlDevicesTable.user_id, locals.user.id))
		.orderBy(desc(trmnlDevicesTable.updated_at));

	let device: typeof trmnlDevicesTable.$inferSelect | null = null;
	if (uuidParam) {
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.uuid, uuidParam))
			.limit(1);
		device = rows[0] ?? null;
	} else if (linkedDevices.length > 0) {
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.id, linkedDevices[0].id))
			.limit(1);
		device = rows[0] ?? null;
	}

	if (!device) {
		return {
			requiresAuth: false,
			loginUrl: null,
			device: null,
			pendingClaim: null,
			linkedDevices,
			jwtError: null as string | null,
			hasTeslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: locals.user.email
		};
	}

	if (device.user_id && device.user_id !== locals.user.id) {
		throw error(403, 'Forbidden: you do not own this TRMNL device');
	}

	const effectiveUuid = device.uuid || uuidParam;

	// Never mutate device ownership on GET; verify authorization and present an explicit POST claim confirmation.
	if (!device.user_id) {
		const claimCheck = await evaluateUnclaimedDeviceAuthorization(
			db,
			device,
			effectiveUuid,
			jwtParam,
			locals.user
		);
		if (!claimCheck.authorized) {
			return {
				requiresAuth: false,
				loginUrl: null,
				device: null,
				pendingClaim: null,
				linkedDevices,
				jwtError: claimCheck.error,
				hasTeslaClientId,
				defaultInstanceLabel: url.hostname,
				signedInEmail: locals.user.email
			};
		}

		return {
			requiresAuth: false,
			loginUrl: null,
			device: null,
			pendingClaim: {
				uuid: effectiveUuid,
				jwt: jwtParam || null,
				instanceLabel: device.instance_label || url.hostname
			},
			linkedDevices,
			jwtError: null as string | null,
			hasTeslaClientId,
			defaultInstanceLabel: url.hostname,
			signedInEmail: locals.user.email
		};
	}

	const origin = resolveRequestOrigin(
		url,
		request,
		parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
	);
	const isHttps = isHttpsOrigin(origin);

	const currentAccess = await decryptSecret(device.access_token);
	const currentRefresh = await decryptSecret(device.refresh_token);

	if (currentRefresh && (!currentAccess || isJwtExpiringSoon(currentAccess))) {
		try {
			const token = await refreshTeslaToken(currentRefresh, {
				uuid: effectiveUuid || undefined,
				userId: locals.user.id,
				email: locals.user.email
			});
			device.access_token = token.access_token;
			device.refresh_token = token.refresh_token || currentRefresh;
		} catch (e) {
			logError('trmnl_tesla_token_refresh_failed', { uuid: effectiveUuid }, e);
		}
	}

	if (effectiveUuid) {
		cookies.set('uuid', effectiveUuid, {
			path: '/',
			httpOnly: true,
			secure: isHttps,
			sameSite: 'lax'
		});
	}

	return {
		requiresAuth: false,
		loginUrl: null,
		device: {
			id: device.id,
			uuid: device.uuid,
			energy_site_id: device.energy_site_id,
			hasTeslaToken: Boolean(device.access_token),
			view_mode: normalizeViewMode(device.view_mode),
			instance_label: device.instance_label || url.hostname,
			user_email: device.user_email
		},
		pendingClaim: null,
		linkedDevices,
		jwtError: null as string | null,
		hasTeslaClientId,
		defaultInstanceLabel: url.hostname,
		signedInEmail: locals.user.email
	};
};

export const actions: Actions = {
	claim_device: async ({ request, url, cookies, locals }) => {
		if (!locals.user) {
			return fail(401, { error: 'Please sign in to claim this TRMNL device.' });
		}

		const formData = await request.formData();
		const uuid = getFormText(formData, 'uuid', url.searchParams.get('uuid') || '').trim();
		const jwtParam = getFormText(formData, 'jwt', url.searchParams.get('jwt') || '').trim();

		if (!uuid) {
			return fail(400, { error: 'Missing TRMNL device UUID.' });
		}

		const db = getDb();
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.uuid, uuid))
			.limit(1);

		const device = rows[0];
		if (!device) {
			return fail(404, { error: 'TRMNL device not found.' });
		}

		if (device.user_id === locals.user.id) {
			throw redirect(303, `/trmnl/settings?uuid=${encodeURIComponent(uuid)}`);
		}
		if (device.user_id) {
			return fail(403, { error: 'This TRMNL device has already been claimed.' });
		}

		const claimCheck = await evaluateUnclaimedDeviceAuthorization(
			db,
			device,
			uuid,
			jwtParam,
			locals.user
		);
		if (!claimCheck.authorized) {
			return fail(403, { error: claimCheck.error || 'Unauthorized to claim this TRMNL device.' });
		}

		const nowIso = new Date().toISOString();
		const claimed = await db
			.update(trmnlDevicesTable)
			.set({
				user_id: locals.user.id,
				user_email: locals.user.email,
				updated_at: nowIso
			})
			.where(and(eq(trmnlDevicesTable.id, device.id), isNull(trmnlDevicesTable.user_id)))
			.returning({ id: trmnlDevicesTable.id });

		if (claimed.length === 0) {
			return fail(403, {
				error: 'This TRMNL device has already been claimed. Reload its settings.'
			});
		}

		const origin = resolveRequestOrigin(
			url,
			request,
			parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN])
		);
		cookies.set('uuid', uuid, {
			path: '/',
			httpOnly: true,
			secure: isHttpsOrigin(origin),
			sameSite: 'lax'
		});

		throw redirect(303, `/trmnl/settings?uuid=${encodeURIComponent(uuid)}`);
	},

	save_settings: async ({ request, url, locals }) => {
		if (!locals.user) {
			return fail(401, { error: 'Please sign in to update TRMNL settings.' });
		}

		const formData = await request.formData();
		const uuid = getFormText(formData, 'uuid', url.searchParams.get('uuid') || '').trim();
		const viewMode = normalizeViewMode(getFormText(formData, 'view_mode', 'powerwall'));
		const instanceLabel = getFormText(formData, 'instance_label').trim() || url.hostname;

		if (!uuid) {
			return fail(400, { error: 'Missing TRMNL device UUID' });
		}

		const db = getDb();
		const rows = await db
			.select()
			.from(trmnlDevicesTable)
			.where(eq(trmnlDevicesTable.uuid, uuid))
			.limit(1);

		const device = rows[0];
		if (!device) {
			return fail(404, { error: 'TRMNL device not found.' });
		}

		if (device.user_id !== locals.user.id) {
			return fail(403, { error: 'Forbidden: you do not own this TRMNL device.' });
		}

		const updated = await db
			.update(trmnlDevicesTable)
			.set({
				view_mode: viewMode,
				instance_label: instanceLabel,
				updated_at: new Date().toISOString()
			})
			.where(
				and(eq(trmnlDevicesTable.id, device.id), eq(trmnlDevicesTable.user_id, locals.user.id))
			)
			.returning({ id: trmnlDevicesTable.id });
		if (updated.length === 0) {
			return fail(403, { error: 'This TRMNL device is no longer linked to your account.' });
		}

		return {
			success: true,
			message: `TRMNL display settings saved (${viewMode}).`
		};
	}
};
