function firstHeaderValue(raw: string | null): string {
	if (!raw) return '';
	return raw.split(',')[0]?.trim() ?? '';
}

function parseUrlSafe(raw: string | null | undefined): URL | null {
	if (!raw) return null;
	try {
		return new URL(raw.trim());
	} catch {
		return null;
	}
}

function parseForwardedHeader(raw: string | null): { proto?: string; host?: string } {
	const first = firstHeaderValue(raw);
	if (!first) return {};

	const result: { proto?: string; host?: string } = {};
	for (const part of first.split(';')) {
		const eqIdx = part.indexOf('=');
		if (eqIdx === -1) continue;
		const key = part.slice(0, eqIdx).trim().toLowerCase();
		let val = part.slice(eqIdx + 1).trim();
		if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
			val = val.slice(1, -1);
		}
		if (key === 'proto' && val) {
			result.proto = val.toLowerCase();
		} else if (key === 'host' && val) {
			result.host = val;
		}
	}
	return result;
}

function parseCfVisitorScheme(raw: string | null): string {
	if (!raw) return '';
	try {
		const parsed = JSON.parse(raw) as { scheme?: unknown };
		return typeof parsed.scheme === 'string' ? parsed.scheme.toLowerCase() : '';
	} catch {
		return '';
	}
}

function parseValidPort(raw: string | null): string {
	const first = firstHeaderValue(raw);
	if (!/^\d+$/.test(first)) return '';
	const num = Number(first);
	return num >= 1 && num <= 65535 ? String(num) : '';
}

function parseTrustedOriginUrls(trustedOrigins?: readonly string[]): URL[] {
	if (!trustedOrigins) return [];
	const urls: URL[] = [];
	for (const entry of trustedOrigins) {
		const parsed = parseUrlSafe(entry);
		if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
			urls.push(parsed);
		}
	}
	return urls;
}

function formatOrigin(protocol: string, hostname: string, port: string): string {
	const formattedHost = hostname.includes(':') ? `[${hostname}]` : hostname;
	const authority = port ? `${formattedHost}:${port}` : formattedHost;
	return new URL(`${protocol}//${authority}`).origin;
}

/**
 * Resolves the public request origin (scheme, host, and port) safely behind
 * TLS-terminating reverse proxies without trusting spoofed untrusted hosts
 * and without downgrading an `https:` request to `http:`.
 */
export function resolveRequestOrigin(
	url: URL,
	request?: Request,
	trustedOrigins?: readonly string[]
): string {
	let protocol: 'http:' | 'https:' = url.protocol === 'https:' ? 'https:' : 'http:';
	let hostname = url.hostname;
	let port = url.port;

	const trustedUrls = parseTrustedOriginUrls(trustedOrigins);
	const trustedOriginSet = new Set(trustedUrls.map((u) => u.origin));

	if (request) {
		const headers = request.headers;
		const xForwardedProto = firstHeaderValue(headers.get('x-forwarded-proto')).toLowerCase();
		const forwarded = parseForwardedHeader(headers.get('forwarded'));
		const cfVisitorScheme = parseCfVisitorScheme(headers.get('cf-visitor'));
		const originUrl = parseUrlSafe(headers.get('origin'));
		const refererUrl = parseUrlSafe(headers.get('referer'));

		// 1. Upgrade scheme http: -> https: only; never downgrade https: -> http:.
		if (
			xForwardedProto === 'https' ||
			forwarded.proto === 'https' ||
			cfVisitorScheme === 'https' ||
			(originUrl?.hostname === hostname && originUrl.protocol === 'https:') ||
			(refererUrl?.hostname === hostname && refererUrl.protocol === 'https:')
		) {
			protocol = 'https:';
		}

		// 2. Respect public host & port only from trusted or same-hostname sources.
		const rawForwardedHost =
			firstHeaderValue(headers.get('x-forwarded-host')) || forwarded.host || '';
		const forwardedHostUrl = rawForwardedHost
			? parseUrlSafe(`${protocol}//${rawForwardedHost}`)
			: null;

		let portFromSameHostUrl = false;
		let portExplicitlySetByForwardedHost = false;

		if (
			forwardedHostUrl &&
			(forwardedHostUrl.hostname === hostname || trustedOriginSet.has(forwardedHostUrl.origin))
		) {
			hostname = forwardedHostUrl.hostname;
			port = forwardedHostUrl.port;
			if (forwardedHostUrl.port) {
				portExplicitlySetByForwardedHost = true;
			}
		} else if (originUrl && originUrl.hostname === hostname && originUrl.protocol === protocol) {
			port = originUrl.port;
			portFromSameHostUrl = true;
		} else if (refererUrl && refererUrl.hostname === hostname && refererUrl.protocol === protocol) {
			port = refererUrl.port;
			portFromSameHostUrl = true;
		}

		const xForwardedPort = parseValidPort(headers.get('x-forwarded-port'));
		if (xForwardedPort && !portFromSameHostUrl && !portExplicitlySetByForwardedHost) {
			if (
				(protocol === 'https:' && xForwardedPort === '443') ||
				(protocol === 'http:' && xForwardedPort === '80')
			) {
				port = '';
			} else {
				port = xForwardedPort;
			}
		}
	}

	// 3. Fallback: if still http: and trustedOrigins exclusively trusts https: for this hostname,
	// upgrade to that trusted https: origin (e.g. when a local TLS proxy omits X-Forwarded-* on GET).
	if (protocol === 'http:') {
		const matchingHttps = trustedUrls.filter(
			(t) => t.hostname === hostname && t.protocol === 'https:'
		);
		const hasMatchingHttp = trustedUrls.some(
			(t) => t.hostname === hostname && t.protocol === 'http:'
		);
		if (matchingHttps.length > 0 && !hasMatchingHttp) {
			return matchingHttps[0].origin;
		}
	}

	return formatOrigin(protocol, hostname, port);
}

export function isHttpsOrigin(origin: string): boolean {
	const parsed = parseUrlSafe(origin);
	return parsed?.protocol === 'https:';
}

export function parseOriginList(values: readonly (string | null | undefined)[]): string[] {
	const origins: string[] = [];
	for (const raw of values) {
		if (!raw) continue;
		for (const item of raw.split(',')) {
			const parsed = parseUrlSafe(item);
			if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
				origins.push(parsed.origin);
			}
		}
	}
	return Array.from(new Set(origins));
}
