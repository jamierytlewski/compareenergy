import { getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { eq } from 'drizzle-orm';
import * as schema from '../../db/schema';
import { getDb } from './db';
import { parseOriginList, resolveRequestOrigin } from './origin';

function isDevOrTestRuntime(): boolean {
	return (
		Boolean(import.meta.env?.DEV) ||
		(typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')
	);
}

function parseAllowedEmails(raw?: string): Set<string> | null {
	if (!raw || !raw.trim()) return null;
	const list = raw
		.split(',')
		.map((email) => email.trim().toLowerCase())
		.filter(Boolean);
	return list.length > 0 ? new Set(list) : null;
}

export function isEmailAllowed(email: string | null | undefined): boolean {
	const allowed = parseAllowedEmails(env.ALLOWED_EMAILS);
	if (!allowed) {
		// Fail closed in production unless open registration is explicitly opted in.
		if (!isDevOrTestRuntime() && env.ALLOW_OPEN_REGISTRATION !== 'true') {
			return false;
		}
		return Boolean(email?.trim());
	}
	const normalized = email?.trim().toLowerCase();
	if (!normalized) return false;
	return allowed.has(normalized);
}

function parseTrustedOrigins(isDevOrTest: boolean): string[] {
	const defaults = isDevOrTest ? ['http://localhost:5173'] : [];
	const configured = parseOriginList([env.TRUSTED_ORIGINS, env.BETTER_AUTH_URL, env.ORIGIN]);
	return Array.from(new Set([...defaults, ...configured]));
}

/**
 * Creates a request-scoped Better Auth instance backed by Cloudflare D1 (Drizzle SQLite).
 * Reads secrets dynamically from `cloudflare:workers` `env` so builds never fail when secrets are unset.
 */
export function createAuth(requestOriginOrUrl?: string | URL, request?: Request) {
	const db = getDb();

	const socialProviders: {
		google?: { clientId: string; clientSecret: string };
		github?: { clientId: string; clientSecret: string };
	} = {};

	if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
		socialProviders.google = {
			clientId: env.GOOGLE_CLIENT_ID,
			clientSecret: env.GOOGLE_CLIENT_SECRET
		};
	}

	if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
		socialProviders.github = {
			clientId: env.GITHUB_CLIENT_ID,
			clientSecret: env.GITHUB_CLIENT_SECRET
		};
	}

	const isDevOrTest = isDevOrTestRuntime();
	const secret =
		env.BETTER_AUTH_SECRET || (isDevOrTest ? 'compareenergy-dev-secret-replace-in-production' : '');
	if (!secret) {
		throw new Error('BETTER_AUTH_SECRET must be configured in production');
	}

	const trustedOrigins = parseTrustedOrigins(isDevOrTest);
	const resolvedOrigin =
		requestOriginOrUrl instanceof URL
			? resolveRequestOrigin(requestOriginOrUrl, request, trustedOrigins)
			: requestOriginOrUrl;
	const baseURL =
		resolvedOrigin && (isDevOrTest || trustedOrigins.includes(resolvedOrigin))
			? resolvedOrigin
			: env.BETTER_AUTH_URL || env.ORIGIN || (isDevOrTest ? 'http://localhost:5173' : '');
	const effectiveTrustedOrigins =
		isDevOrTest && baseURL && !trustedOrigins.includes(baseURL)
			? [...trustedOrigins, baseURL]
			: trustedOrigins;

	return betterAuth({
		baseURL,
		secret,
		trustedOrigins: effectiveTrustedOrigins,
		database: drizzleAdapter(db, {
			provider: 'sqlite',
			schema: {
				user: schema.user,
				session: schema.session,
				account: schema.account,
				verification: schema.verification
			}
		}),
		socialProviders,
		databaseHooks: {
			user: {
				create: {
					before: async (userRecord) => {
						if (!userRecord.emailVerified || !isEmailAllowed(userRecord.email)) {
							throw new APIError('FORBIDDEN', {
								message: 'This CompareEnergy instance is restricted to authorized household emails.'
							});
						}
					}
				}
			},
			session: {
				create: {
					before: async (sessionRecord) => {
						const [userRow] = await db
							.select({ email: schema.user.email, emailVerified: schema.user.emailVerified })
							.from(schema.user)
							.where(eq(schema.user.id, sessionRecord.userId))
							.limit(1);
						if (!userRow?.emailVerified || !isEmailAllowed(userRow.email)) {
							throw new APIError('FORBIDDEN', {
								message: 'This CompareEnergy instance is restricted to authorized household emails.'
							});
						}
					}
				}
			}
		},
		plugins: [sveltekitCookies(getRequestEvent)]
	});
}

export function getEnabledSocialProviders() {
	return {
		google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
		github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
	};
}
