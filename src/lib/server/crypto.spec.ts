import { describe, it, expect } from 'vite-plus/test';
import { generateApiToken, sha256Hex, verifySecretConstantTime } from './crypto.ts';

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
});
