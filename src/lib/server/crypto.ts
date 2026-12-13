const ENCRYPTED_PREFIX = 'enc:v1:';
const TRMNL_HASH_PREFIX = 'sha256:';
const UTILITYAPI_ENV_TOKEN_SENTINEL = '__ENV__';

function isDevOrTestEnv(): boolean {
	return (
		Boolean(import.meta.env?.DEV) ||
		(typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')
	);
}

async function readWorkersEnv(): Promise<Partial<Cloudflare.Env> | null> {
	try {
		const mod = await import('cloudflare:workers');
		return (mod as { env?: Partial<Cloudflare.Env> }).env ?? null;
	} catch {
		return null;
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
	const binary = atob(encoded);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

async function getTokenEncryptionKey(): Promise<CryptoKey> {
	const workersEnv = await readWorkersEnv();
	const rawSecret =
		workersEnv?.TOKEN_ENCRYPTION_KEY ||
		workersEnv?.BETTER_AUTH_SECRET ||
		(isDevOrTestEnv() ? 'compareenergy-dev-secret-replace-in-production' : '');
	if (!rawSecret) {
		throw new Error('TOKEN_ENCRYPTION_KEY or BETTER_AUTH_SECRET must be configured in production');
	}

	const keyMaterial = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(`compareenergy:token-encryption:v1:${rawSecret}`)
	);
	return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, [
		'encrypt',
		'decrypt'
	]);
}

/**
 * Encrypts sensitive third-party OAuth tokens at rest using AES-256-GCM with a random 96-bit IV.
 * Leaves empty values, `__ENV__` sentinels, and already-encrypted payloads untouched.
 */
export async function encryptSecret(value: string): Promise<string> {
	if (!value || value === UTILITYAPI_ENV_TOKEN_SENTINEL || value.startsWith(ENCRYPTED_PREFIX)) {
		return value;
	}
	const key = await getTokenEncryptionKey();
	const iv = new Uint8Array(new ArrayBuffer(12));
	crypto.getRandomValues(iv);
	const plaintext = new TextEncoder().encode(value);
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
	);
	return `${ENCRYPTED_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(ciphertext)}`;
}

/**
 * Decrypts `enc:v1:`-prefixed AES-256-GCM payloads, passing through legacy plaintext rows cleanly.
 */
export async function decryptSecret(value: string | null | undefined): Promise<string | null> {
	if (!value) return null;
	if (!value.startsWith(ENCRYPTED_PREFIX)) {
		return value;
	}
	const payload = value.slice(ENCRYPTED_PREFIX.length);
	const sepIdx = payload.indexOf(':');
	if (sepIdx <= 0) {
		throw new Error('Malformed encrypted token payload');
	}
	const iv = base64ToBytes(payload.slice(0, sepIdx));
	const ciphertext = base64ToBytes(payload.slice(sepIdx + 1));
	const key = await getTokenEncryptionKey();
	const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
	return new TextDecoder().decode(plaintext);
}

/**
 * Constant-time secret verification using SHA-256 digests and `crypto.subtle.timingSafeEqual`
 * (with constant-time byte XOR fallback when running outside Workers in Node/Vitest).
 * Hashing both values to a fixed 32-byte digest avoids leaking expected secret length.
 */
export async function verifySecretConstantTime(
	provided: string | null | undefined,
	expected: string | null | undefined
): Promise<boolean> {
	if (!provided || !expected) {
		return false;
	}

	const encoder = new TextEncoder();
	const [providedDigest, expectedDigest] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(provided)),
		crypto.subtle.digest('SHA-256', encoder.encode(expected))
	]);

	const subtle = crypto.subtle as SubtleCrypto & {
		timingSafeEqual?: (
			a: ArrayBuffer | ArrayBufferView,
			b: ArrayBuffer | ArrayBufferView
		) => boolean;
	};

	if (typeof subtle.timingSafeEqual === 'function') {
		return subtle.timingSafeEqual(providedDigest, expectedDigest);
	}

	const a = new Uint8Array(providedDigest);
	const b = new Uint8Array(expectedDigest);
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a[i] ^ b[i];
	}
	return diff === 0;
}

/**
 * Computes a lowercase hex SHA-256 digest (used for hashing API bearer tokens at rest).
 */
export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

/**
 * Hashes an inbound TRMNL webhook bearer token for storage in `trmnl_devices.trmnl_access_token`.
 */
export async function hashTrmnlAccessToken(token: string): Promise<string> {
	return `${TRMNL_HASH_PREFIX}${await sha256Hex(token)}`;
}

/**
 * Verifies an inbound TRMNL bearer token against either a `sha256:`-hashed or legacy plaintext stored value.
 */
export async function verifyTrmnlAccessToken(
	provided: string | null | undefined,
	stored: string | null | undefined
): Promise<boolean> {
	if (!provided || !stored) return false;
	if (stored.startsWith(TRMNL_HASH_PREFIX)) {
		const providedHash = await hashTrmnlAccessToken(provided);
		return verifySecretConstantTime(providedHash, stored);
	}
	return verifySecretConstantTime(provided, stored);
}

/**
 * Generates a cryptographically secure random bearer token with a `ce_` prefix.
 */
export function generateApiToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	const hex = Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	return `ce_${hex}`;
}
