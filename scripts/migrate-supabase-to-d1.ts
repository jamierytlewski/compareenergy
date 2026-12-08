/**
 * One-time Supabase -> Cloudflare D1 migration script using native `fetch`.
 *
 * Usage:
 *   bun run migrate:supabase --dry-run
 *   bun run migrate:supabase
 *
 * Required environment variables:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY)
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_DATABASE_ID
 *   CLOUDFLARE_D1_TOKEN
 */

interface SupabaseTrmnlRow {
	id?: number;
	created_at?: string;
	uuid?: string | null;
	trmnl_access_token?: string | null;
	access_token?: string | null;
	refresh_token?: string | null;
	energy_site_id?: string | null;
	user_email?: string | null;
	view_mode?: string | null;
	instance_label?: string | null;
}

interface SupabaseIntervalRow {
	id?: number;
	meter_uid: string;
	start: string;
	end: string;
	fwd?: number | null;
	rev?: number | null;
	net?: number | null;
	created_at?: string;
}

interface SupabaseWebhookRow {
	id?: number;
	created_at?: string;
	data?: unknown;
}

interface D1QueryResponse {
	success: boolean;
	errors?: Array<{ message: string }>;
	result?: Array<{
		results?: Array<Record<string, unknown>>;
		success: boolean;
		meta?: { changes?: number };
	}>;
}

const dryRun = process.argv.includes('--dry-run');

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		throw new Error(`Missing required environment variable: ${name}`);
	}
	return value;
}

async function fetchSupabaseTable<T>(
	supabaseUrl: string,
	supabaseKey: string,
	table: string,
	orderCol: string
): Promise<T[]> {
	const pageSize = 1000;
	let offset = 0;
	const rows: T[] = [];

	while (true) {
		const url = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(table)}?select=*&order=${encodeURIComponent(orderCol)}.asc`;
		const res = await fetch(url, {
			headers: {
				apikey: supabaseKey,
				Authorization: `Bearer ${supabaseKey}`,
				Range: `${offset}-${offset + pageSize - 1}`,
				Prefer: 'count=exact'
			}
		});

		if (!res.ok) {
			throw new Error(`Failed to fetch Supabase table ${table} (${res.status})`);
		}

		const batch = (await res.json()) as T[];
		rows.push(...batch);
		if (batch.length < pageSize) {
			break;
		}
		offset += pageSize;
	}

	return rows;
}

async function queryD1(
	accountId: string,
	databaseId: string,
	token: string,
	sqlText: string,
	params: unknown[] = []
): Promise<D1QueryResponse> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
	const res = await fetch(url, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({ sql: sqlText, params })
	});

	const payload = (await res.json()) as D1QueryResponse;
	if (!res.ok || !payload.success) {
		throw new Error(`Cloudflare D1 query error (${res.status})`);
	}
	return payload;
}

async function main() {
	const supabaseUrl = requireEnv('SUPABASE_URL');
	const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || requireEnv('SUPABASE_ANON_KEY');
	const cfAccountId = dryRun
		? process.env.CLOUDFLARE_ACCOUNT_ID || ''
		: requireEnv('CLOUDFLARE_ACCOUNT_ID');
	const cfDatabaseId = dryRun
		? process.env.CLOUDFLARE_DATABASE_ID || ''
		: requireEnv('CLOUDFLARE_DATABASE_ID');
	const cfToken = dryRun
		? process.env.CLOUDFLARE_D1_TOKEN || ''
		: requireEnv('CLOUDFLARE_D1_TOKEN');

	console.log(`[migrate] Starting Supabase -> D1 migration (dryRun=${dryRun})`);

	const [trmnlRows, intervalRows, webhookRows] = await Promise.all([
		fetchSupabaseTable<SupabaseTrmnlRow>(supabaseUrl, supabaseKey, 'Trmnl', 'id'),
		fetchSupabaseTable<SupabaseIntervalRow>(
			supabaseUrl,
			supabaseKey,
			'UtilityApiIntervals',
			'start'
		),
		fetchSupabaseTable<SupabaseWebhookRow>(supabaseUrl, supabaseKey, 'UtilityApiWebhook', 'id')
	]);

	console.log(
		`[migrate] Fetched from Supabase: Trmnl=${trmnlRows.length}, UtilityApiIntervals=${intervalRows.length}, UtilityApiWebhook=${webhookRows.length}`
	);

	if (dryRun) {
		const sample = trmnlRows[0];
		console.log(
			'[migrate] Dry-run sample Trmnl metadata:',
			sample
				? {
						id: sample.id ?? null,
						uuid: sample.uuid ?? null,
						energySiteId: sample.energy_site_id ?? null,
						viewMode: sample.view_mode ?? null,
						hasTrmnlAccessToken: Boolean(sample.trmnl_access_token),
						hasAccessToken: Boolean(sample.access_token),
						hasRefreshToken: Boolean(sample.refresh_token)
					}
				: null
		);
		console.log('[migrate] Dry-run sample Interval row:', intervalRows[0] ?? null);
		console.log('[migrate] Dry-run complete. No writes performed.');
		return;
	}

	// Build email -> Better Auth user.id map if any users already exist in D1
	const usersRes = await queryD1(cfAccountId, cfDatabaseId, cfToken, 'SELECT id, email FROM user');
	const emailToUserId = new Map<string, string>();
	for (const row of usersRes.result?.[0]?.results ?? []) {
		if (typeof row.email === 'string' && typeof row.id === 'string') {
			emailToUserId.set(row.email.toLowerCase(), row.id);
		}
	}

	const nowIso = new Date().toISOString();

	// 1. Migrate Trmnl -> trmnl_devices
	let migratedTrmnl = 0;
	for (const row of trmnlRows) {
		if (!row.uuid && !row.trmnl_access_token) continue;
		const matchedUserId = row.user_email
			? (emailToUserId.get(row.user_email.toLowerCase()) ?? null)
			: null;
		const viewMode =
			row.view_mode === 'solar_compare' || row.view_mode === 'savings'
				? row.view_mode
				: 'powerwall';

		await queryD1(
			cfAccountId,
			cfDatabaseId,
			cfToken,
			`INSERT INTO trmnl_devices (
				uuid, user_id, user_email, site_id, trmnl_access_token, access_token,
				refresh_token, energy_site_id, view_mode, instance_label, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(uuid) DO UPDATE SET
				user_id = COALESCE(excluded.user_id, trmnl_devices.user_id),
				user_email = COALESCE(excluded.user_email, trmnl_devices.user_email),
				trmnl_access_token = COALESCE(excluded.trmnl_access_token, trmnl_devices.trmnl_access_token),
				access_token = COALESCE(excluded.access_token, trmnl_devices.access_token),
				refresh_token = COALESCE(excluded.refresh_token, trmnl_devices.refresh_token),
				energy_site_id = COALESCE(excluded.energy_site_id, trmnl_devices.energy_site_id),
				updated_at = excluded.updated_at`,
			[
				row.uuid ?? null,
				matchedUserId,
				row.user_email ?? null,
				row.energy_site_id ?? null,
				row.trmnl_access_token ?? null,
				row.access_token ?? null,
				row.refresh_token ?? null,
				row.energy_site_id ?? null,
				viewMode,
				row.instance_label ?? null,
				row.created_at ?? nowIso,
				nowIso
			]
		);
		migratedTrmnl++;
	}
	console.log(`[migrate] Upserted ${migratedTrmnl} trmnl_devices rows`);

	// 2. Migrate UtilityApiIntervals -> utilityapi_intervals in batches of 14 (14 * 7 = 98 <= D1's 100-param limit)
	const toCanonicalIso = (ts: string): string => {
		const trimmed = ts.trim();
		const parsed = new Date(trimmed);
		return !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : trimmed;
	};

	const batchSize = 14;
	let migratedIntervals = 0;
	for (let i = 0; i < intervalRows.length; i += batchSize) {
		const chunk = intervalRows.slice(i, i + batchSize);
		const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
		const params: unknown[] = [];
		for (const item of chunk) {
			const fwd = item.fwd ?? null;
			const rev = item.rev != null ? Math.abs(item.rev) : null;
			const net = fwd != null && rev != null ? Number((fwd - rev).toFixed(6)) : (item.net ?? null);
			params.push(
				item.meter_uid,
				toCanonicalIso(item.start),
				toCanonicalIso(item.end),
				fwd,
				rev,
				net,
				item.created_at ?? nowIso
			);
		}
		await queryD1(
			cfAccountId,
			cfDatabaseId,
			cfToken,
			`INSERT INTO utilityapi_intervals (
				meter_uid, start, end, fwd_kwh, rev_kwh, net_kwh, created_at
			) VALUES ${placeholders}
			ON CONFLICT(meter_uid, start) DO UPDATE SET
				end = excluded.end,
				fwd_kwh = excluded.fwd_kwh,
				rev_kwh = excluded.rev_kwh,
				net_kwh = excluded.net_kwh`,
			params
		);
		migratedIntervals += chunk.length;
		if (migratedIntervals % 500 === 0 || migratedIntervals === intervalRows.length) {
			console.log(`[migrate] Upserted ${migratedIntervals}/${intervalRows.length} intervals`);
		}
	}

	// 3. Migrate UtilityApiWebhook -> utilityapi_webhooks
	let migratedWebhooks = 0;
	for (const row of webhookRows) {
		await queryD1(
			cfAccountId,
			cfDatabaseId,
			cfToken,
			`INSERT INTO utilityapi_webhooks (payload_json, received_at) VALUES (?, ?)`,
			[JSON.stringify(row.data ?? {}), row.created_at ?? nowIso]
		);
		migratedWebhooks++;
	}
	console.log(`[migrate] Inserted ${migratedWebhooks} utilityapi_webhooks rows`);
	console.log('[migrate] Migration completed successfully!');
}

main().catch((err) => {
	console.error('[migrate] Fatal error:', err);
	process.exit(1);
});
