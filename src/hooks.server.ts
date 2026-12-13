import { building } from '$app/env';
import type { Handle } from '@sveltejs/kit/hooks';
import { env, waitUntil } from 'cloudflare:workers';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { eq } from 'drizzle-orm';
import { apiTokensTable, user as userTable } from './db/schema';
import { createAuth, isEmailAllowed } from './lib/server/auth';
import { sha256Hex } from './lib/server/crypto';
import { isCsrfForbidden } from './lib/server/csrf';
import { getDb } from './lib/server/db';
import { logWarn } from './lib/server/log';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from './lib/server/origin';

const STRICT_REFERRER_PATHS = new Set(['/trmnl/settings', '/redirect', '/enphase/callback']);

function withSecurityHeaders(
	response: Response,
	url: URL,
	request: Request,
	trustedOrigins: readonly string[]
): Response {
	const headers = new Headers(response.headers);
	const isTrmnlSettings = url.pathname === '/trmnl/settings';

	if (!headers.has('X-Content-Type-Options')) {
		headers.set('X-Content-Type-Options', 'nosniff');
	}
	if (!headers.has('Referrer-Policy')) {
		headers.set(
			'Referrer-Policy',
			STRICT_REFERRER_PATHS.has(url.pathname) ? 'no-referrer' : 'strict-origin-when-cross-origin'
		);
	}
	if (!headers.has('Permissions-Policy')) {
		headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	}
	if (
		!headers.has('Strict-Transport-Security') &&
		isHttpsOrigin(resolveRequestOrigin(url, request, trustedOrigins))
	) {
		headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
	}
	if (!isTrmnlSettings && !headers.has('X-Frame-Options')) {
		headers.set('X-Frame-Options', 'DENY');
	}
	if (!headers.has('Content-Security-Policy')) {
		const frameAncestors = isTrmnlSettings
			? "'self' https://trmnl.com https://usetrmnl.com"
			: "'none'";
		headers.set(
			'Content-Security-Policy',
			`default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors ${frameAncestors}; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self' https:`
		);
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.user = null;
	event.locals.session = null;

	if (building) {
		return resolve(event);
	}

	const trustedOrigins = parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN]);
	const finalize = (res: Response) =>
		withSecurityHeaders(res, event.url, event.request, trustedOrigins);

	if (isCsrfForbidden(event.request, event.url, trustedOrigins)) {
		const message = `Cross-site ${event.request.method} form submissions are forbidden`;
		if (event.request.headers.get('accept') === 'application/json') {
			return finalize(Response.json({ message }, { status: 403 }));
		}
		return finalize(
			new Response(message, {
				status: 403,
				headers: { 'content-type': 'text/plain; charset=utf-8' }
			})
		);
	}

	if (event.url.pathname.startsWith('/api/cron/')) {
		return finalize(await resolve(event));
	}

	const auth = createAuth(event.url, event.request);

	if (event.url.pathname === '/api/auth' || event.url.pathname.startsWith('/api/auth/')) {
		return finalize(await svelteKitHandler({ auth, event, resolve, building }));
	}

	const authHeader = event.request.headers.get('authorization');
	const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

	if (!bearerToken.startsWith('ce_')) {
		try {
			const sessionData = await auth.api.getSession({
				headers: event.request.headers
			});

			if (
				sessionData?.user &&
				sessionData?.session &&
				sessionData.user.emailVerified &&
				isEmailAllowed(sessionData.user.email)
			) {
				event.locals.user = sessionData.user;
				event.locals.session = sessionData.session;
				return finalize(await resolve(event));
			}
		} catch (err) {
			logWarn('auth_session_lookup_failed', { path: event.url.pathname }, err);
		}
	}

	// Fallback: Bearer API token authentication (used by Bun TUI & CLI scripts)
	if (bearerToken.startsWith('ce_')) {
		try {
			const db = getDb();
			const tokenHash = await sha256Hex(bearerToken);
			const rows = await db
				.select({
					tokenRow: apiTokensTable,
					userRow: userTable
				})
				.from(apiTokensTable)
				.innerJoin(userTable, eq(apiTokensTable.user_id, userTable.id))
				.where(eq(apiTokensTable.token_hash, tokenHash))
				.limit(1);

			if (rows.length > 0) {
				const { tokenRow, userRow } = rows[0];
				const expiresMs = tokenRow.expires_at ? Date.parse(tokenRow.expires_at) : null;
				const isExpired =
					expiresMs !== null && Number.isFinite(expiresMs) && expiresMs <= Date.now();
				if (!isExpired && userRow.emailVerified && isEmailAllowed(userRow.email)) {
					let ipAddress: string | null = null;
					try {
						ipAddress = event.getClientAddress();
					} catch {
						ipAddress = null;
					}
					event.locals.user = {
						id: userRow.id,
						name: userRow.name,
						email: userRow.email,
						emailVerified: userRow.emailVerified,
						image: userRow.image ?? undefined,
						createdAt: userRow.createdAt,
						updatedAt: userRow.updatedAt
					};
					event.locals.session = {
						id: `api_token_${tokenRow.id}`,
						userId: userRow.id,
						token: tokenRow.id,
						expiresAt: expiresMs ? new Date(expiresMs) : new Date(Date.now() + 86_400_000),
						createdAt: new Date(tokenRow.created_at),
						updatedAt: new Date(tokenRow.created_at),
						ipAddress,
						userAgent: event.request.headers.get('user-agent')
					};

					waitUntil(
						db
							.update(apiTokensTable)
							.set({ last_used_at: new Date().toISOString() })
							.where(eq(apiTokensTable.id, tokenRow.id))
							.catch((err) =>
								logWarn('api_token_last_used_update_failed', { tokenId: tokenRow.id }, err)
							)
					);
				}
			}
		} catch (err) {
			logWarn('api_token_lookup_failed', { path: event.url.pathname }, err);
		}
	}

	return finalize(await resolve(event));
};
