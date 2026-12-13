import { describe, it, expect, vi } from 'vite-plus/test';

vi.mock('cloudflare:workers', () => ({
	env: {
		TOKEN_ENCRYPTION_KEY: 'test-token-encryption-key-material',
		BETTER_AUTH_SECRET: 'test-better-auth-secret'
	}
}));

import {
	decryptSecret,
	encryptSecret,
	generateApiToken,
	hashTrmnlAccessToken,
	sha256Hex,
	verifySecretConstantTime,
	verifyTrmnlAccessToken
} from './crypto.ts';

describe('crypto helpers', () => {
	it('verifies matching secrets in constant time', async () => {
		expect(await verifySecretConstantTime('super-secret-123', 'super-secret-123')).toBe(true);
	});

	it('rejects mismatched secrets including different lengths and empty values', async () => {
		expect(await verifySecretConstantTime('wrong', 'super-secret-123')).toBe(false);
		expect(await verifySecretConstantTime('super-secret-124', 'super-secret-123')).toBe(false);
		expect(await verifySecretConstantTime('', 'super-secret-123')).toBe(false);
		expect(await verifySecretConstantTime(null, 'super-secret-123')).toBe(false);
		expect(await verifySecretConstantTime('super-secret-123', undefined)).toBe(false);
	});

	it('hashes and generates prefixed API tokens deterministically', async () => {
		const token = generateApiToken();
		expect(token.startsWith('ce_')).toBe(true);
		expect(token.length).toBe(67);

		const hashA = await sha256Hex(token);
		const hashB = await sha256Hex(token);
		expect(hashA).toBe(hashB);
		expect(hashA).toMatch(/^[0-9a-f]{64}$/);
	});

	it('encrypts and decrypts OAuth tokens with unique random IVs and preserves sentinels/legacy plaintext', async () => {
		const secret = 'tesla-refresh-token-xyz';
		const encA = await encryptSecret(secret);
		const encB = await encryptSecret(secret);

		expect(encA.startsWith('enc:v1:')).toBe(true);
		expect(encB.startsWith('enc:v1:')).toBe(true);
		expect(encA).not.toBe(encB);
		expect(await encryptSecret(encA)).toBe(encA);
		expect(await encryptSecret('__ENV__')).toBe('__ENV__');

		expect(await decryptSecret(encA)).toBe(secret);
		expect(await decryptSecret(encB)).toBe(secret);
		expect(await decryptSecret('legacy-plaintext-token')).toBe('legacy-plaintext-token');
		expect(await decryptSecret(null)).toBeNull();
	});

	it('hashes and verifies TRMNL access tokens in both hashed and legacy plaintext formats', async () => {
		const raw = 'trmnl-secret-token-abc';
		const hashed = await hashTrmnlAccessToken(raw);
		expect(hashed.startsWith('sha256:')).toBe(true);

		expect(await verifyTrmnlAccessToken(raw, hashed)).toBe(true);
		expect(await verifyTrmnlAccessToken(raw, raw)).toBe(true);
		expect(await verifyTrmnlAccessToken('wrong-token', hashed)).toBe(false);
	});
});
