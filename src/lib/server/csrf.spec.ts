import { describe, expect, it } from 'vite-plus/test';
import { isCsrfForbidden } from './csrf';

describe('isCsrfForbidden', () => {
	const trustedOrigins = ['https://energy.example.com'];

	it('allows server-to-server webhook and cron POSTs without an Origin header', () => {
		const exemptCases: Array<{ path: string; contentType?: string }> = [
			{ path: '/trmnl/markup', contentType: 'application/x-www-form-urlencoded' },
			{ path: '/trmnl/success', contentType: 'application/json' },
			{ path: '/trmnl/uninstall', contentType: 'application/json' },
			{ path: '/utilityapi/webhook', contentType: 'application/json' },
			{ path: '/api/cron/sync' }
		];

		for (const testCase of exemptCases) {
			const url = new URL(`https://energy.example.com${testCase.path}`);
			const headers = new Headers();
			if (testCase.contentType) {
				headers.set('content-type', testCase.contentType);
			}
			const req = new Request(url, { method: 'POST', headers });
			expect(isCsrfForbidden(req, url, trustedOrigins)).toBe(false);
		}
	});

	it('allows same-origin browser form POSTs and proxy-forwarded HTTPS same-origin POSTs', () => {
		const directUrl = new URL('https://energy.example.com/trmnl/settings');
		const directReq = new Request(directUrl, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: 'https://energy.example.com'
			}
		});
		expect(isCsrfForbidden(directReq, directUrl, trustedOrigins)).toBe(false);

		const proxiedUrl = new URL('http://energy.example.com/trmnl/settings');
		const proxiedReq = new Request(proxiedUrl, {
			method: 'POST',
			headers: {
				'content-type': 'multipart/form-data; boundary=----abc',
				'x-forwarded-proto': 'https',
				origin: 'https://energy.example.com'
			}
		});
		expect(isCsrfForbidden(proxiedReq, proxiedUrl, trustedOrigins)).toBe(false);
	});

	it('blocks cross-site, cross-port same-host, and missing-Origin form POSTs on protected browser routes', () => {
		const url = new URL('https://energy.example.com/trmnl/settings');

		const crossSiteReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: 'https://evil.example.com'
			}
		});
		expect(isCsrfForbidden(crossSiteReq, url, trustedOrigins)).toBe(true);

		const crossPortReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: 'https://energy.example.com:8443'
			}
		});
		expect(isCsrfForbidden(crossPortReq, url, trustedOrigins)).toBe(true);

		const localUrl = new URL('http://localhost:5173/trmnl/settings');
		const localCrossPortReq = new Request(localUrl, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: 'http://localhost:3000'
			}
		});
		expect(isCsrfForbidden(localCrossPortReq, localUrl, ['http://localhost:5173'])).toBe(true);

		const missingOriginReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded'
			}
		});
		expect(isCsrfForbidden(missingOriginReq, url, trustedOrigins)).toBe(true);
	});

	it('blocks untrusted Origin even on application/json POSTs, while allowing Origin-less JSON, Bearer ce_ tokens, and GETs', () => {
		const url = new URL('https://energy.example.com/api/bills/save');

		const crossSiteJsonReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json; charset=utf-8',
				origin: 'https://evil.example.com'
			}
		});
		expect(isCsrfForbidden(crossSiteJsonReq, url, trustedOrigins)).toBe(true);

		const jsonReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json; charset=utf-8'
			}
		});
		expect(isCsrfForbidden(jsonReq, url, trustedOrigins)).toBe(false);

		const cliReq = new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				authorization: 'Bearer ce_secret_token_123'
			}
		});
		expect(isCsrfForbidden(cliReq, url, trustedOrigins)).toBe(false);

		const getReq = new Request(url, { method: 'GET' });
		expect(isCsrfForbidden(getReq, url, trustedOrigins)).toBe(false);
	});
});
