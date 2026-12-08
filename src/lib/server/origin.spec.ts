import { describe, expect, it } from 'vite-plus/test';
import { isHttpsOrigin, parseOriginList, resolveRequestOrigin } from './origin';

describe('resolveRequestOrigin', () => {
	it('preserves http and non-default port on localhost', () => {
		const url = new URL('http://localhost:5173/api/auth/sign-in/social');
		const req = new Request(url);
		expect(resolveRequestOrigin(url, req, ['http://localhost:5173'])).toBe('http://localhost:5173');
	});

	it('upgrades http to https when X-Forwarded-Proto is https', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/sign-in/social');
		const req = new Request(url, {
			headers: { 'x-forwarded-proto': 'https' }
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://local.rytlew.ski');
	});

	it('drops internal dev port when X-Forwarded-Proto is https and X-Forwarded-Port is 443', () => {
		const url = new URL('http://local.rytlew.ski:5173/api/auth/sign-in/social');
		const req = new Request(url, {
			headers: {
				'x-forwarded-proto': 'https',
				'x-forwarded-port': '443'
			}
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://local.rytlew.ski');
	});

	it('preserves custom public port from X-Forwarded-Port', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/sign-in/social');
		const req = new Request(url, {
			headers: {
				'x-forwarded-proto': 'https',
				'x-forwarded-port': '8443'
			}
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://local.rytlew.ski:8443');
	});

	it('upgrades scheme from same-host Origin header when X-Forwarded-Proto is omitted', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/sign-in/social');
		const req = new Request(url, {
			headers: { origin: 'https://local.rytlew.ski' }
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://local.rytlew.ski');
	});

	it('preserves custom port from same-host Origin header', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/sign-in/social');
		const req = new Request(url, {
			headers: { origin: 'https://local.rytlew.ski:8443' }
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://local.rytlew.ski:8443');
	});

	it('falls back to trustedOrigins https origin when proxy omits forwarded headers', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/callback/github');
		const req = new Request(url);
		expect(
			resolveRequestOrigin(url, req, ['http://localhost:5173', 'https://local.rytlew.ski'])
		).toBe('https://local.rytlew.ski');
	});

	it('supports CF-Visitor and Forwarded headers for https scheme', () => {
		const url = new URL('http://local.rytlew.ski/api/auth/sign-in/social');
		const cfReq = new Request(url, {
			headers: { 'cf-visitor': '{"scheme":"https"}' }
		});
		expect(resolveRequestOrigin(url, cfReq)).toBe('https://local.rytlew.ski');

		const forwardedReq = new Request(url, {
			headers: { forwarded: 'for=127.0.0.1;proto=https;host=local.rytlew.ski' }
		});
		expect(resolveRequestOrigin(url, forwardedReq)).toBe('https://local.rytlew.ski');
	});

	it('never downgrades https request to http even if X-Forwarded-Proto is http', () => {
		const url = new URL('https://energy.example.com/enphase/connect');
		const req = new Request(url, {
			headers: { 'x-forwarded-proto': 'http' }
		});
		expect(resolveRequestOrigin(url, req)).toBe('https://energy.example.com');
	});

	it('ignores spoofed untrusted X-Forwarded-Host', () => {
		const url = new URL('https://energy.example.com/enphase/connect');
		const req = new Request(url, {
			headers: {
				'x-forwarded-host': 'evil.example.com',
				'x-forwarded-proto': 'http'
			}
		});
		expect(resolveRequestOrigin(url, req, ['https://energy.example.com'])).toBe(
			'https://energy.example.com'
		);
	});
});

describe('isHttpsOrigin & parseOriginList', () => {
	it('detects https origins and normalizes origin lists', () => {
		expect(isHttpsOrigin('https://local.rytlew.ski')).toBe(true);
		expect(isHttpsOrigin('http://localhost:5173')).toBe(false);
		expect(
			parseOriginList([
				'http://localhost:5173, https://local.rytlew.ski/path',
				'invalid',
				undefined
			])
		).toEqual(['http://localhost:5173', 'https://local.rytlew.ski']);
	});
});
