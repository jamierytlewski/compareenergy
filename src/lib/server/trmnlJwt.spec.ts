import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { clearTrmnlJwksCache, verifyTrmnlManagementJwt } from './trmnlJwt';

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) {
		binary += String.fromCharCode(b);
	}
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function encodeJsonB64Url(obj: unknown): string {
	return toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function generateRsaFixture(kid: string) {
	const pair = await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256'
		},
		true,
		['sign', 'verify']
	);
	const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey & {
		kid?: string;
		use?: string;
		alg?: string;
	};
	publicJwk.kid = kid;
	publicJwk.use = 'sig';
	publicJwk.alg = 'RS256';
	return { privateKey: pair.privateKey, publicJwk };
}

async function signJwt(
	privateKey: CryptoKey,
	header: Record<string, unknown>,
	payload: Record<string, unknown>
): Promise<string> {
	const headerB64 = encodeJsonB64Url(header);
	const payloadB64 = encodeJsonB64Url(payload);
	const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
	const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, signingInput);
	return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(signature))}`;
}

describe('verifyTrmnlManagementJwt', () => {
	beforeEach(() => {
		clearTrmnlJwksCache();
		vi.restoreAllMocks();
	});

	it('verifies a valid RS256 TRMNL management JWT', async () => {
		const { privateKey, publicJwk } = await generateRsaFixture('trmnl-prod-1');
		const nowSec = Math.floor(Date.now() / 1000);
		const token = await signJwt(
			privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', iat: nowSec, exp: nowSec + 120 }
		);

		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ keys: [publicJwk] })
		});

		const result = await verifyTrmnlManagementJwt(token, {
			expectedUuid: 'dev-uuid-1',
			expectedAudience: 'client-abc'
		});
		expect(result.valid).toBe(true);
		if (result.valid) {
			expect(result.claims.sub).toBe('dev-uuid-1');
		}
	});

	it('rejects expired, sub-mismatched, aud-mismatched, unsupported alg, and tampered JWTs', async () => {
		const { privateKey, publicJwk } = await generateRsaFixture('trmnl-prod-1');
		const nowSec = 1_800_000_000;

		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ keys: [publicJwk] })
		});

		const expiredJwt = await signJwt(
			privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', exp: nowSec - 60 }
		);
		expect(
			await verifyTrmnlManagementJwt(expiredJwt, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'expired' });

		const wrongSubJwt = await signJwt(
			privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'other-uuid', aud: 'client-abc', exp: nowSec + 120 }
		);
		expect(
			await verifyTrmnlManagementJwt(wrongSubJwt, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'sub_mismatch' });

		const wrongAudJwt = await signJwt(
			privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'wrong-client', exp: nowSec + 120 }
		);
		expect(
			await verifyTrmnlManagementJwt(wrongAudJwt, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'aud_mismatch' });

		const hsJwt = `${encodeJsonB64Url({ alg: 'HS256' })}.${encodeJsonB64Url({ sub: 'dev-uuid-1', exp: nowSec + 120 })}.sig`;
		expect(
			await verifyTrmnlManagementJwt(hsJwt, {
				expectedUuid: 'dev-uuid-1',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'unsupported_alg' });

		const validJwt = await signJwt(
			privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', exp: nowSec + 120 }
		);
		const parts = validJwt.split('.');
		const tamperedPayload = encodeJsonB64Url({
			sub: 'dev-uuid-1',
			aud: 'client-abc',
			exp: nowSec + 9999
		});
		const tamperedJwt = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
		expect(
			await verifyTrmnlManagementJwt(tamperedJwt, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'invalid_signature' });
	});

	it('refreshes cached JWKS when encountering a rotated kid', async () => {
		const key1 = await generateRsaFixture('trmnl-prod-1');
		const key2 = await generateRsaFixture('trmnl-prod-2');
		const nowSec = Math.floor(Date.now() / 1000);

		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ keys: [key1.publicJwk] })
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ keys: [key1.publicJwk, key2.publicJwk] })
			});
		globalThis.fetch = fetchMock;

		const token1 = await signJwt(
			key1.privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', exp: nowSec + 120 }
		);
		expect(await verifyTrmnlManagementJwt(token1, { expectedUuid: 'dev-uuid-1' })).toMatchObject({
			valid: true
		});

		const token2 = await signJwt(
			key2.privateKey,
			{ kid: 'trmnl-prod-2', alg: 'RS256' },
			{ sub: 'dev-uuid-1', exp: nowSec + 120 }
		);
		expect(await verifyTrmnlManagementJwt(token2, { expectedUuid: 'dev-uuid-1' })).toMatchObject({
			valid: true
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('throttles repeated JWKS force-refreshes for unknown kids and fails closed when requireAudience is set', async () => {
		const key1 = await generateRsaFixture('trmnl-prod-1');
		const nowSec = Math.floor(Date.now() / 1000);

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ keys: [key1.publicJwk] })
		});
		globalThis.fetch = fetchMock;

		const unknownKidA = await signJwt(
			key1.privateKey,
			{ kid: 'unknown-kid-a', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', exp: nowSec + 120 }
		);
		const unknownKidB = await signJwt(
			key1.privateKey,
			{ kid: 'unknown-kid-b', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', exp: nowSec + 120 }
		);

		expect(
			await verifyTrmnlManagementJwt(unknownKidA, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'key_not_found' });

		// Second unknown kid within 60s must reuse cached JWKS without triggering another fetch
		expect(
			await verifyTrmnlManagementJwt(unknownKidB, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: 'client-abc',
				nowMs: nowSec * 1000 + 1000
			})
		).toEqual({ valid: false, reason: 'key_not_found' });
		expect(fetchMock).toHaveBeenCalledTimes(2);

		const validToken = await signJwt(
			key1.privateKey,
			{ kid: 'trmnl-prod-1', alg: 'RS256' },
			{ sub: 'dev-uuid-1', aud: 'client-abc', exp: nowSec + 120 }
		);
		expect(
			await verifyTrmnlManagementJwt(validToken, {
				expectedUuid: 'dev-uuid-1',
				expectedAudience: null,
				requireAudience: true,
				nowMs: nowSec * 1000
			})
		).toEqual({ valid: false, reason: 'missing_expected_audience' });
	});
});
