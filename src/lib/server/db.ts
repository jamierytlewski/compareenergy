import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../../db/schema';

/**
 * Returns a request-scoped Drizzle D1 client bound to `env.compare_energy`.
 */
export function getDb() {
	if (!env.compare_energy) {
		throw new Error('Cloudflare D1 binding "compare_energy" is unavailable');
	}
	return drizzle(env.compare_energy, { schema });
}

export type AppDb = ReturnType<typeof getDb>;
