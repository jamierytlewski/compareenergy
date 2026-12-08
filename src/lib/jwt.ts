export function getJwtExpiry(token: string): number | null {
	try {
		const part = token.split('.')[1];
		if (!part) return null;
		const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
		return payload.exp ? payload.exp * 1000 : null;
	} catch {
		return null;
	}
}

export function isJwtExpiringSoon(token: string, windowMs = 60000): boolean {
	const expiry = getJwtExpiry(token);
	if (!expiry) return true;
	return Date.now() > expiry - windowMs;
}
