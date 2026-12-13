import { redirect } from '@sveltejs/kit';
import { getEnabledSocialProviders } from '#lib/server/auth.ts';
import type { PageServerLoad } from './$types';

function hasControlOrBackslash(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f || code === 0x5c) {
			return true;
		}
	}
	return false;
}

function sanitizeRedirect(raw: string | null, origin: string): string {
	if (!raw || hasControlOrBackslash(raw) || !raw.startsWith('/') || raw.startsWith('//')) {
		return '/';
	}
	try {
		const parsed = new URL(raw, origin);
		if (parsed.origin !== origin) {
			return '/';
		}
		return `${parsed.pathname}${parsed.search}${parsed.hash}`;
	} catch {
		return '/';
	}
}

const LOGIN_ERROR_MESSAGES: Record<string, string> = {
	access_denied: 'Sign-in was cancelled or denied by the identity provider.',
	oauth_error: 'OAuth authentication failed. Please try again.',
	unauthorized: 'This CompareEnergy instance is restricted to authorized household emails.',
	session_expired: 'Your session expired. Please sign in again.'
};

function sanitizeLoginError(raw: string | null): string | null {
	if (!raw) return null;
	const normalized = raw.trim().toLowerCase();
	return (
		LOGIN_ERROR_MESSAGES[normalized] ??
		'Authentication could not be completed. Please try signing in again.'
	);
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const safeRedirect = sanitizeRedirect(url.searchParams.get('redirect'), url.origin);

	if (locals.user) {
		redirect(303, safeRedirect);
	}

	return {
		providers: getEnabledSocialProviders(),
		redirectTo: safeRedirect,
		error: sanitizeLoginError(url.searchParams.get('error'))
	};
};
