type LogFields = Record<string, unknown>;

function formatErrorValue(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (typeof err === 'string') return err;
	if (typeof err === 'object' && err !== null) {
		try {
			return JSON.stringify(err);
		} catch {
			return '[unserializable object]';
		}
	}
	return String(err);
}

function formatLogEntry(event: string, data?: LogFields, err?: unknown): string {
	const entry: LogFields = {
		event,
		...data
	};
	if (err !== undefined) {
		entry.error = formatErrorValue(err);
		if (err instanceof Error && err.name && err.name !== 'Error') {
			entry.errorName = err.name;
		}
	}
	return JSON.stringify(entry);
}

/**
 * Emits a structured JSON info log line for Cloudflare Workers Logs.
 */
export function logInfo(event: string, data?: LogFields): void {
	console.log(formatLogEntry(event, data));
}

/**
 * Emits a structured JSON warning log line for Cloudflare Workers Logs.
 */
export function logWarn(event: string, data?: LogFields, err?: unknown): void {
	console.warn(formatLogEntry(event, data, err));
}

/**
 * Emits a structured JSON error log line for Cloudflare Workers Logs.
 */
export function logError(event: string, data?: LogFields, err?: unknown): void {
	console.error(formatLogEntry(event, data, err));
}
