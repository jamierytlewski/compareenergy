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
