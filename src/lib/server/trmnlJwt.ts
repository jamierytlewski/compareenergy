export const TRMNL_JWKS_URL = 'https://trmnl.com/.well-known/jwks.json';

const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;
const JWKS_FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;

export interface TrmnlJwtClaims {
	sub: string;
	aud?: string | string[];
	iss?: string;
	exp: number;
	iat?: number;
	nbf?: number;
	[key: string]: unknown;
}

export type TrmnlJwtVerifyResult =
	| { valid: true; claims: TrmnlJwtClaims }
	| { valid: false; reason: string };

interface JwkWithKid extends JsonWebKey {
	kid?: string;
	use?: string;
	alg?: string;
}

interface JwksPayload {
	keys?: JwkWithKid[];
}

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkWithKid[] }>();
const lastForceRefreshAt = new Map<string, number>();
const inFlightJwksFetches = new Map<string, Promise<JwkWithKid[]>>();

export function clearTrmnlJwksCache(): void {
	jwksCache.clear();
	lastForceRefreshAt.clear();
	inFlightJwksFetches.clear();
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
	const normalized = input.replaceAll('-', '+').replaceAll('_', '/');
	const padLen = (4 - (normalized.length % 4)) % 4;
	const binary = atob(normalized + '='.repeat(padLen));
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function decodeJsonSegment<T>(segment: string): T | null {
	try {
		const bytes = base64UrlToUint8Array(segment);
		const text = new TextDecoder().decode(bytes);
		return JSON.parse(text) as T;
	} catch {
		return null;
	}
}

async function fetchJwksKeys(
	jwksUrl: string,
	forceRefresh: boolean,
	nowMs = Date.now()
): Promise<JwkWithKid[]> {
	const cached = jwksCache.get(jwksUrl);
	if (!forceRefresh && cached && nowMs - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
		return cached.keys;
	}

	if (forceRefresh) {
		const lastForce = lastForceRefreshAt.get(jwksUrl);
		if (cached && lastForce !== undefined && nowMs - lastForce < JWKS_FORCE_REFRESH_COOLDOWN_MS) {
			return cached.keys;
		}
		lastForceRefreshAt.set(jwksUrl, nowMs);
	}

	const existingInFlight = inFlightJwksFetches.get(jwksUrl);
	if (existingInFlight) {
		return existingInFlight;
	}

	const fetchPromise = (async () => {
		const res = await fetch(jwksUrl, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(5000)
		});
		if (!res.ok) {
			throw new Error(`JWKS fetch failed (${res.status})`);
		}

		const data = (await res.json()) as JwksPayload;
		const keys = Array.isArray(data.keys) ? data.keys : [];
		jwksCache.set(jwksUrl, { fetchedAt: Date.now(), keys });
		return keys;
	})();

	inFlightJwksFetches.set(jwksUrl, fetchPromise);
	try {
		return await fetchPromise;
	} finally {
		inFlightJwksFetches.delete(jwksUrl);
	}
}

function selectSigningJwk(keys: JwkWithKid[], kid?: string): JwkWithKid | null {
	const rsaKeys = keys.filter((k) => k.kty === 'RSA' && (!k.use || k.use === 'sig'));
	if (kid) {
		return rsaKeys.find((k) => k.kid === kid) ?? null;
	}
	return rsaKeys.length === 1 ? rsaKeys[0] : (rsaKeys[0] ?? null);
}

function audienceMatches(aud: unknown, expectedAud: string): boolean {
	if (typeof aud === 'string') return aud === expectedAud;
	if (Array.isArray(aud)) return aud.some((entry) => entry === expectedAud);
	return false;
}

/**
 * Verifies a TRMNL Plugin Management RS256 JWT against TRMNL's JWKS endpoint,
 * validating `sub`, `aud`, optional `iss`, and `exp`/`nbf` timestamps.
 */
export async function verifyTrmnlManagementJwt(
	token: string,
	options: {
		expectedUuid: string;
		expectedAudience?: string | null;
		requireAudience?: boolean;
		expectedIssuer?: string | null;
		jwksUrl?: string;
		nowMs?: number;
		clockSkewSec?: number;
	}
): Promise<TrmnlJwtVerifyResult> {
	const trimmed = token.trim();
	const parts = trimmed.split('.');
	if (parts.length !== 3 || parts.some((p) => !p)) {
		return { valid: false, reason: 'malformed_jwt' };
	}

	const [headerB64, payloadB64, sigB64] = parts;
	const header = decodeJsonSegment<{ alg?: unknown; kid?: unknown }>(headerB64);
	const payload = decodeJsonSegment<Record<string, unknown>>(payloadB64);
	if (!header || !payload) {
		return { valid: false, reason: 'malformed_json' };
	}

	if (header.alg !== 'RS256') {
		return { valid: false, reason: 'unsupported_alg' };
	}

	if (typeof payload.sub !== 'string' || payload.sub !== options.expectedUuid) {
		return { valid: false, reason: 'sub_mismatch' };
	}

	const expectedAud = options.expectedAudience?.trim();
	if (options.requireAudience && !expectedAud) {
		return { valid: false, reason: 'missing_expected_audience' };
	}
	if (expectedAud && !audienceMatches(payload.aud, expectedAud)) {
		return { valid: false, reason: 'aud_mismatch' };
	}

	const expectedIss = options.expectedIssuer?.trim();
	if (expectedIss && (typeof payload.iss !== 'string' || payload.iss !== expectedIss)) {
		return { valid: false, reason: 'iss_mismatch' };
	}

	const nowMs = options.nowMs ?? Date.now();
	const nowSec = Math.floor(nowMs / 1000);
	const clockSkewSec = options.clockSkewSec ?? 30;

	if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
		return { valid: false, reason: 'missing_exp' };
	}
	if (nowSec >= payload.exp + clockSkewSec) {
		return { valid: false, reason: 'expired' };
	}

	if (
		typeof payload.nbf === 'number' &&
		Number.isFinite(payload.nbf) &&
		nowSec + clockSkewSec < payload.nbf
	) {
		return { valid: false, reason: 'not_yet_valid' };
	}

	const jwksUrl = options.jwksUrl ?? TRMNL_JWKS_URL;
	const kid = typeof header.kid === 'string' ? header.kid : undefined;

	let keys: JwkWithKid[];
	try {
		keys = await fetchJwksKeys(jwksUrl, false, nowMs);
		if (kid && !selectSigningJwk(keys, kid)) {
			keys = await fetchJwksKeys(jwksUrl, true, nowMs);
		}
	} catch {
		return { valid: false, reason: 'jwks_unavailable' };
	}

	const jwk = selectSigningJwk(keys, kid);
	if (!jwk) {
		return { valid: false, reason: 'key_not_found' };
	}

	let sigBytes: Uint8Array<ArrayBuffer>;
	try {
		sigBytes = base64UrlToUint8Array(sigB64);
	} catch {
		return { valid: false, reason: 'malformed_signature' };
	}

	try {
		const cryptoKey = await crypto.subtle.importKey(
			'jwk',
			jwk,
			{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
			false,
			['verify']
		);
		const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
		const isValid = await crypto.subtle.verify(
			'RSASSA-PKCS1-v1_5',
			cryptoKey,
			sigBytes,
			signingInput
		);
		if (!isValid) {
			return { valid: false, reason: 'invalid_signature' };
		}
	} catch {
		return { valid: false, reason: 'verification_error' };
	}

	return {
		valid: true,
		claims: payload as TrmnlJwtClaims
	};
}
