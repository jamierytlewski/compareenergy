interface RateLimitBucket {
	timestamps: number[];
	lastSeenAt: number;
}

const MAX_TRACKED_KEYS = 1000;
const buckets = new Map<string, RateLimitBucket>();

function pruneStaleBuckets(now: number, maxAgeMs: number): void {
	for (const [key, bucket] of buckets) {
		if (now - bucket.lastSeenAt > maxAgeMs || bucket.timestamps.length === 0) {
			buckets.delete(key);
		}
	}
	if (buckets.size >= MAX_TRACKED_KEYS) {
		const oldestKeys = Array.from(buckets.entries())
			.sort((a, b) => a[1].lastSeenAt - b[1].lastSeenAt)
			.slice(0, buckets.size - MAX_TRACKED_KEYS + 1)
			.map(([key]) => key);
		for (const key of oldestKeys) {
			buckets.delete(key);
		}
	}
}

/**
 * Bounded in-memory sliding-window rate limiter for per-isolate abuse throttling.
 */
export function checkRateLimit(
	key: string,
	options: { limit: number; windowMs: number; nowMs?: number }
): { allowed: boolean; retryAfterSec: number } {
	const now = options.nowMs ?? Date.now();
	const cutoff = now - options.windowMs;
	const existing = buckets.get(key);
	const activeTimestamps = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

	if (activeTimestamps.length >= options.limit) {
		const oldestActive = activeTimestamps[0] ?? now;
		const retryAfterMs = Math.max(1000, oldestActive + options.windowMs - now);
		buckets.set(key, { timestamps: activeTimestamps, lastSeenAt: now });
		return {
			allowed: false,
			retryAfterSec: Math.ceil(retryAfterMs / 1000)
		};
	}

	if (!existing && buckets.size >= MAX_TRACKED_KEYS) {
		pruneStaleBuckets(now, options.windowMs);
	}

	activeTimestamps.push(now);
	buckets.set(key, { timestamps: activeTimestamps, lastSeenAt: now });
	return { allowed: true, retryAfterSec: 0 };
}

export function clearRateLimits(): void {
	buckets.clear();
}
