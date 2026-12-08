import { resolveRequestOrigin } from './origin';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const CSRF_EXEMPT_PATHS = new Set([
	'/trmnl/markup',
	'/trmnl/success',
	'/trmnl/uninstall',
	'/utilityapi/webhook',
	'/api/cron/sync'
]);

const SIMPLE_CONTENT_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain',
	'text/ping'
]);

function canSkipPreflight(request: Request): boolean {
	const rawContentType = request.headers.get('content-type');
	if (!rawContentType) return true;
	const mediaType = rawContentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
	return SIMPLE_CONTENT_TYPES.has(mediaType);
}

/**
 * Checks whether a mutating request should be rejected as a cross-site form submission,
 * exempting secret/token-authenticated server-to-server webhooks, cron triggers, and CLI Bearer tokens.
 */
export function isCsrfForbidden(
	request: Request,
	url: URL,
	trustedOrigins: readonly string[]
): boolean {
	if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
		return false;
	}

	if (CSRF_EXEMPT_PATHS.has(url.pathname)) {
		return false;
	}

	const authHeader = request.headers.get('authorization');
	const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
	if (bearerToken.startsWith('ce_')) {
		return false;
	}

	if (!canSkipPreflight(request)) {
		return false;
	}

	const selfOrigin = resolveRequestOrigin(url, request, trustedOrigins);
	const requestOrigin = request.headers.get('origin');

	if (requestOrigin === selfOrigin) {
		return false;
	}
	if (requestOrigin !== null && trustedOrigins.includes(requestOrigin)) {
		return false;
	}

	return true;
}
