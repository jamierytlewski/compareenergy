import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test';
import * as schema from '../db/schema';

vi.mock('cloudflare:workers', () => ({
	env: {
		ENPHASE_BASE_URL: 'https://api.enphaseenergy.com',
		ENPHASE_API_KEY: 'test-enphase-api-key',
		ENPHASE_CLIENT_ID: 'test-enphase-client-id',
		ENPHASE_CLIENT_SECRET: 'test-enphase-client-secret',
		TRUSTED_ORIGINS: 'https://energy.example.com',
		ORIGIN: 'https://energy.example.com'
	}
}));

import {
	EnphaseApiError,
	buildEnphaseDateChunks,
	getEnphaseAuthUrl,
	exchangeEnphaseCode,
	refreshEnphaseToken,
	getEnphaseSystems,
	getEnphaseSummary,
	getEnphaseEnergyLifetime,
	getEnphaseProductionTelemetry,
	parseEnphaseLifetimeRecords,
	resolveEnphaseOperationalDate,
	resolveRedirectUri,
	shiftIsoDate,
	splitEnphaseChunk,
	syncEnphaseHourly
} from './enphase';

function createEnphaseTestDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE enphase_tokens (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			user_email text,
			system_id text,
			system_name text,
			access_token text NOT NULL,
			refresh_token text NOT NULL,
			expires_at integer,
			last_sync_at text,
			created_at text NOT NULL,
			updated_at text NOT NULL
		);
		CREATE TABLE enphase_energy_table (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			system_id text NOT NULL,
			date text NOT NULL,
			production_wh real NOT NULL,
			micro_production_wh real,
			meter_production_wh real,
			last_report_at text,
			created_at text NOT NULL,
			updated_at text NOT NULL
		);
		CREATE UNIQUE INDEX enphase_system_date_unique ON enphase_energy_table (system_id, date);
	`);

	const makeStmt = (sqlText: string, params: unknown[] = []) => {
		const stmt = sqlite.prepare(sqlText);
		const bound = () => params;
		return {
			bind: (...args: unknown[]) => makeStmt(sqlText, args),
			all: async () => ({ results: stmt.all(...bound()), success: true, meta: {} }),
			raw: async () => stmt.raw(true).all(...bound()),
			run: async () => {
				const info = stmt.run(...bound());
				return { results: [], success: true, meta: { changes: info.changes } };
			},
			first: async () => stmt.get(...bound()) ?? null
		};
	};

	const d1Mock = {
		prepare: (sqlText: string) => makeStmt(sqlText),
		batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
			const results = [];
			for (const s of stmts) {
				results.push(await s.run());
			}
			return results;
		}
	};

	return { db: drizzle(d1Mock as unknown as D1Database, { schema }), sqlite };
}

describe('Enphase Client Library', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('builds the correct authorization URL', () => {
		const redirectUri = 'https://energy.example.com/enphase/callback';
		const authUrl = getEnphaseAuthUrl(redirectUri, 'test-state');

		expect(authUrl).toContain('https://api.enphaseenergy.com/oauth/authorize');
		expect(authUrl).toContain('response_type=code');
		expect(authUrl).toContain('client_id=test-enphase-client-id');
		expect(authUrl).toContain('redirect_uri=https%3A%2F%2Fenergy.example.com%2Fenphase%2Fcallback');
		expect(authUrl).toContain('state=test-state');
	});

	it('exchanges authorization code using Basic auth header and x-www-form-urlencoded body', async () => {
		const mockResponse = {
			access_token: 'mock_access_token_123',
			token_type: 'bearer',
			refresh_token: 'mock_refresh_token_456',
			expires_in: 86400
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockResponse
		});
		globalThis.fetch = fetchMock;

		const result = await exchangeEnphaseCode(
			'auth_code_xyz',
			'https://energy.example.com/enphase/callback'
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];

		expect(url).toBe('https://api.enphaseenergy.com/oauth/token');
		expect(options.method).toBe('POST');
		expect(options.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
		// Basic auth with client_id:client_secret
		expect(options.headers['Authorization']).toMatch(/^Basic /);

		expect(result.access_token).toBe('mock_access_token_123');
		expect(result.refresh_token).toBe('mock_refresh_token_456');
	});

	it('refreshes token with grant_type refresh_token', async () => {
		const mockResponse = {
			access_token: 'new_access_token_789',
			token_type: 'bearer',
			refresh_token: 'new_refresh_token_012',
			expires_in: 86400
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockResponse
		});
		globalThis.fetch = fetchMock;

		const result = await refreshEnphaseToken('old_refresh_token');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url] = fetchMock.mock.calls[0];

		expect(url).toBe('https://api.enphaseenergy.com/oauth/token');
		expect(result.access_token).toBe('new_access_token_789');
	});

	it('fetches systems list using key and bearer token', async () => {
		const mockSystems = {
			total: 1,
			count: 1,
			systems: [
				{
					system_id: 12345,
					name: 'Home Solar',
					status: 'normal'
				}
			]
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockSystems
		});
		globalThis.fetch = fetchMock;

		const result = await getEnphaseSystems('test_access_token');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('https://api.enphaseenergy.com/api/v4/systems');
		expect(url).not.toContain('key=');
		expect(options.headers['Authorization']).toBe('Bearer test_access_token');
		expect(options.headers['key']).toBe('test-enphase-api-key');
		expect(result.systems[0].system_id).toBe(12345);
	});

	it('fetches summary for a system', async () => {
		const mockSummary = {
			system_id: 12345,
			current_power: 3200,
			energy_today: 18450,
			energy_lifetime: 12500000,
			status: 'normal'
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockSummary
		});
		globalThis.fetch = fetchMock;

		const result = await getEnphaseSummary(12345, 'test_access_token', '2026-09-09');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe(
			'https://api.enphaseenergy.com/api/v4/systems/12345/summary?summary_date=2026-09-09'
		);
		expect(options.headers['key']).toBe('test-enphase-api-key');
		expect(result.energy_today).toBe(18450);
		expect(result.current_power).toBe(3200);
	});

	it('fetches daily energy lifetime series', async () => {
		const mockLifetime = {
			system_id: 12345,
			start_date: '2026-09-01',
			production: [15200, 18400, 21000]
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockLifetime
		});

		globalThis.fetch = fetchMock;

		const result = await getEnphaseEnergyLifetime(
			12345,
			'test_access_token',
			'2026-09-01',
			'2026-09-03'
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe(
			'https://api.enphaseenergy.com/api/v4/systems/12345/energy_lifetime?production=all&start_date=2026-09-01&end_date=2026-09-03'
		);
		expect(options.headers['key']).toBe('test-enphase-api-key');
		expect(result.production.length).toBe(3);
	});

	it('fetches week-long production meter telemetry and preserves 15-minute readings', async () => {
		const intervals = [
			{ end_at: 1700000100, devices_reporting: 1, wh_del: 123 },
			{ end_at: 1700001000, devices_reporting: 1, wh_del: 135 }
		];
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ total_devices: 1, intervals })
		});
		globalThis.fetch = fetchMock;
		const result = await getEnphaseProductionTelemetry(12345, 'token', 1700000000);
		expect(fetchMock.mock.calls[0][0]).toBe(
			'https://api.enphaseenergy.com/api/v4/systems/12345/telemetry/production_meter?granularity=week&start_at=1700000000'
		);
		expect(result.intervals).toEqual(intervals);
	});

	it('rejects invalid telemetry instead of storing fabricated readings', async () => {
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ total_devices: 1, intervals: [{ end_at: 1, devices_reporting: 1 }] })
		});
		await expect(getEnphaseProductionTelemetry(12345, 'token', 1)).rejects.toThrow(
			'invalid production interval'
		);
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ total_devices: 0, intervals: [] })
		});
		await expect(getEnphaseProductionTelemetry(12345, 'token', 1)).rejects.toThrow(
			'no production meter'
		);
	});

	it('preserves rate-limit errors from production telemetry', async () => {
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 429,
			headers: new Headers({ 'Retry-After': '60' }),
			text: async () => 'quota exceeded'
		});
		await expect(getEnphaseProductionTelemetry(12345, 'token', 1)).rejects.toMatchObject({
			status: 429,
			retryAfterSeconds: 60
		});
	});

	it('resolves redirect URI from trusted origin allowlist and ignores spoofed x-forwarded-host', () => {
		const req = new Request('https://energy.example.com/enphase/connect', {
			headers: { 'x-forwarded-host': 'evil.example.com', 'x-forwarded-proto': 'http' }
		});
		expect(resolveRedirectUri(new URL('https://energy.example.com/enphase/connect'), req)).toBe(
			'https://energy.example.com/enphase/callback'
		);
		expect(resolveRedirectUri(new URL('https://untrusted.example.com/enphase/connect'), req)).toBe(
			'https://energy.example.com/enphase/callback'
		);
	});

	it('fetches full lifetime energy_lifetime without start_date or end_date params', async () => {
		const mockLifetime = {
			system_id: 12345,
			start_date: '2024-11-14',
			production: [11000, 12500]
		};

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => mockLifetime
		});
		globalThis.fetch = fetchMock;

		const result = await getEnphaseEnergyLifetime(12345, 'test_access_token');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url] = fetchMock.mock.calls[0];
		expect(url).toBe(
			'https://api.enphaseenergy.com/api/v4/systems/12345/energy_lifetime?production=all'
		);
		expect(result.start_date).toBe('2024-11-14');
	});

	it('throws EnphaseApiError with status and Retry-After on 422 and 429', async () => {
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 422,
			headers: new Headers(),
			text: async () => 'Requested date range is invalid for this system'
		});

		await expect(
			getEnphaseEnergyLifetime(12345, 'test_access_token', '2020-01-01', '2026-11-25')
		).rejects.toMatchObject({
			name: 'EnphaseApiError',
			status: 422,
			retryAfterSeconds: null
		});

		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 429,
			headers: new Headers({ 'Retry-After': '45' }),
			text: async () => 'Rate limit exceeded'
		});

		try {
			await getEnphaseEnergyLifetime(12345, 'test_access_token');
			expect.unreachable('Expected EnphaseApiError');
		} catch (err) {
			expect(err).toBeInstanceOf(EnphaseApiError);
			const apiErr = err as EnphaseApiError;
			expect(apiErr.status).toBe(429);
			expect(apiErr.retryAfterSeconds).toBe(45);
		}
	});

	it('parses multi-year lifetime records and aligns meter_production by meter_start_date', () => {
		const parsed = parseEnphaseLifetimeRecords({
			system_id: 12345,
			start_date: '2024-11-14',
			meter_start_date: '2024-11-16',
			production: [10000, 11000, 12000, 13000],
			micro_production: [10100, 11100, 12100, 13100],
			meter_production: [11950, 12950]
		});

		expect(parsed.startDate).toBe('2024-11-14');
		expect(parsed.endDate).toBe('2024-11-17');
		expect(parsed.records).toEqual([
			{
				date: '2024-11-14',
				production_wh: 10000,
				micro_production_wh: 10100,
				meter_production_wh: null
			},
			{
				date: '2024-11-15',
				production_wh: 11000,
				micro_production_wh: 11100,
				meter_production_wh: null
			},
			{
				date: '2024-11-16',
				production_wh: 12000,
				micro_production_wh: 12100,
				meter_production_wh: 11950
			},
			{
				date: '2024-11-17',
				production_wh: 13000,
				micro_production_wh: 13100,
				meter_production_wh: 12950
			}
		]);
	});

	it('builds contiguous non-overlapping <=365-day chunks across multi-year spans', () => {
		const chunks = buildEnphaseDateChunks('2024-11-14', '2026-11-25');
		expect(chunks).toEqual([
			{ startDate: '2024-11-14', endDate: '2025-11-13' },
			{ startDate: '2025-11-14', endDate: '2026-11-13' },
			{ startDate: '2026-11-14', endDate: '2026-11-25' }
		]);

		expect(buildEnphaseDateChunks('2026-05-01', '2026-05-01')).toEqual([
			{ startDate: '2026-05-01', endDate: '2026-05-01' }
		]);
		expect(buildEnphaseDateChunks('2026-05-02', '2026-05-01')).toEqual([]);
		expect(buildEnphaseDateChunks('invalid', '2026-05-01')).toEqual([]);
	});

	it('splits chunks cleanly for adaptive 422 bisection and handles 1-day chunks', () => {
		expect(splitEnphaseChunk({ startDate: '2024-11-14', endDate: '2024-11-17' })).toEqual([
			{ startDate: '2024-11-14', endDate: '2024-11-15' },
			{ startDate: '2024-11-16', endDate: '2024-11-17' }
		]);
		expect(splitEnphaseChunk({ startDate: '2024-11-14', endDate: '2024-11-14' })).toBeNull();
	});

	it('resolves operational_at epoch seconds into YYYY-MM-DD in target timezone', () => {
		// 2024-11-14T15:00:00Z -> 2024-11-14 in America/Detroit
		const epoch = Math.floor(Date.parse('2024-11-14T15:00:00Z') / 1000);
		expect(resolveEnphaseOperationalDate(epoch, 'America/Detroit')).toBe('2024-11-14');
		expect(resolveEnphaseOperationalDate(null)).toBeNull();
		expect(resolveEnphaseOperationalDate(0)).toBeNull();
	});

	it('builds chronologically forward contiguous chunks across a multi-decade span', () => {
		const chunks = buildEnphaseDateChunks('2016-03-01', '2026-11-25');
		expect(chunks.length).toBe(11);
		expect(chunks[0].startDate).toBe('2016-03-01');
		expect(chunks[chunks.length - 1].endDate).toBe('2026-11-25');

		for (let i = 0; i < chunks.length; i++) {
			expect(chunks[i].startDate <= chunks[i].endDate).toBe(true);
			if (i > 0) {
				expect(chunks[i].startDate).toBe(shiftIsoDate(chunks[i - 1].endDate, 1));
			}
		}
	});

	it('syncEnphaseHourly uses the provided timeZone and updates last_sync_at without clobbering tokens', async () => {
		// 2026-07-16T05:00:00Z is 2026-07-16 01:00 EDT in Detroit, but 2026-07-15 22:00 PDT in Los Angeles
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-16T05:00:00Z'));

		const { db, sqlite } = createEnphaseTestDb();
		const nowEpoch = Math.floor(Date.now() / 1000);
		await db.insert(schema.enphaseTokensTable).values({
			user_email: 'jamie@example.com',
			system_id: '12345',
			system_name: 'Home',
			access_token: 'valid_access',
			refresh_token: 'valid_refresh',
			expires_at: nowEpoch + 7200,
			created_at: '2026-07-01T00:00:00Z',
			updated_at: '2026-07-01T00:00:00Z'
		});

		const fetchMock = vi.fn().mockImplementation(async (url: string) => {
			// Simulate a concurrent token refresh updating the row while summary fetch is in flight
			sqlite
				.prepare('UPDATE enphase_tokens SET access_token = ?, refresh_token = ? WHERE id = 1')
				.run('newer_access', 'newer_refresh');
			expect(url).toContain('summary_date=2026-07-15');
			return {
				ok: true,
				json: async () => ({
					system_id: 12345,
					current_power: 1500,
					energy_today: 24500,
					energy_lifetime: 5000000
				})
			};
		});
		globalThis.fetch = fetchMock;

		const res = await syncEnphaseHourly(db, 'jamie@example.com', false, 'America/Los_Angeles');
		expect(res.synced).toBe(true);
		expect(res.energyTodayWh).toBe(24500);

		const row = sqlite
			.prepare('SELECT access_token, refresh_token, last_sync_at FROM enphase_tokens WHERE id = 1')
			.get() as { access_token: string; refresh_token: string; last_sync_at: string | null };
		expect(row.access_token).toBe('newer_access');
		expect(row.refresh_token).toBe('newer_refresh');
		expect(row.last_sync_at).toBe('2026-07-16T05:00:00.000Z');

		const daily = sqlite
			.prepare('SELECT date, production_wh FROM enphase_energy_table WHERE system_id = ?')
			.get('12345') as { date: string; production_wh: number };
		expect(daily.date).toBe('2026-07-15');
		expect(daily.production_wh).toBe(24500);
	});
});
