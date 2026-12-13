/**
 * Reads the `exp` claim from an already-trusted outbound OAuth JWT (e.g. Tesla Fleet API)
 * to decide whether to proactively refresh it.
 *
 * SECURITY: Never use this helper for inbound authentication or authorization decisions —
 * it does NOT verify the JWT signature.
 */
export function getJwtExpiry(token: string): number | null {
	try {
		const part = token.split('.')[1];
		if (!part) return null;
		const normalized = part.replaceAll('-', '+').replaceAll('_', '/');
		const padLen = (4 - (normalized.length % 4)) % 4;
		const binary = atob(normalized + '='.repeat(padLen));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		const payload = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: unknown };
		return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
			? payload.exp * 1000
			: null;
	} catch {
		return null;
	}
}

export function isJwtExpiringSoon(token: string, windowMs = 60000): boolean {
	const expiry = getJwtExpiry(token);
	if (!expiry) return true;
	return Date.now() > expiry - windowMs;
}
