export function getJwtExpiry(token: string): number | null {
	try {
		const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());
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
