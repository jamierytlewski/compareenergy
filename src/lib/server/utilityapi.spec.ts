import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../db/schema';

vi.mock('cloudflare:workers', () => ({
	env: {
		UTILITY_API_KEY: 'env-fallback-token',
		UTILITY_API_BASE_URL: 'https://mock.utilityapi.test/api/v2'
	}
}));

import {
	fetchAndSyncUtilityApiIntervals,
	fetchUtilityApiMeters,
	resolveUtilityApiToken,
	syncUtilityApiMeterIncremental,
	upsertUtilityApiIntervals,
	UTILITYAPI_ENV_TOKEN_SENTINEL
} from './utilityapi';

function createD1TestDb() {
	const sqlite = new Database(':memory:');
	sqlite.exec(`
		CREATE TABLE utilityapi_intervals (
			id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
			meter_uid text NOT NULL,
			site_id text,
			start text NOT NULL,
			end text NOT NULL,
			fwd_kwh real,
			rev_kwh real,
			net_kwh real,
			created_at text NOT NULL
		);
		CREATE UNIQUE INDEX utilityapi_meter_start_unique ON utilityapi_intervals (meter_uid, start);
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

describe('UtilityAPI service', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('resolves explicit token vs env fallback sentinel', () => {
		expect(resolveUtilityApiToken('user-token-123')).toBe('user-token-123');
		expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL)).toBe('env-fallback-token');
		expect(resolveUtilityApiToken('')).toBe('env-fallback-token');
	});

	it('fetches paginated meters from UtilityAPI', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					meters: [{ uid: 'm_1', utility: 'CE', status: 'updated' }],
					next: 'https://mock.utilityapi.test/api/v2/meters?page=2'
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					meters: [{ uid: 'm_2', utility: 'CE', status: 'pending' }],
					next: null
				})
			});
		globalThis.fetch = fetchMock;

		const meters = await fetchUtilityApiMeters('custom-token');
		expect(meters).toHaveLength(2);
		expect(meters.map((m) => m.uid)).toEqual(['m_1', 'm_2']);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer custom-token');
	});

	it('batch-upserts intervals in <=25 chunks using db.batch and handles conflicts', async () => {
		const { db, sqlite } = createD1TestDb();
		const batchSpy = vi.spyOn(db, 'batch');

		const readings = Array.from({ length: 60 }, (_, idx) => {
			const hour = Math.floor(idx / 4);
			const min = (idx % 4) * 15;
			const hh = String(hour).padStart(2, '0');
			const mm = String(min).padStart(2, '0');
			return {
				start: `2026-07-01T${hh}:${mm}:00Z`,
				end: `2026-07-01T${hh}:${mm}:59Z`,
				datapoints: [
					{ type: 'fwd' as const, value: 1.25, unit: 'kWh' },
					{ type: 'rev' as const, value: 0.25, unit: 'kWh' },
					{ type: 'net' as const, value: 1.0, unit: 'kWh' }
				]
			};
		});

		const res1 = await upsertUtilityApiIntervals(db, 'meter_1', readings, 'site_1');
		expect(res1.count).toBe(60);
		// 60 rows packed at 12 rows/statement -> 5 INSERT statements inside 1 db.batch call
		expect(batchSpy).toHaveBeenCalledTimes(1);

		// Upsert updated values for first reading
		await upsertUtilityApiIntervals(
			db,
			'meter_1',
			[
				{
					start: '2026-07-01T00:00:00Z',
					end: '2026-07-01T00:15:00Z',
					datapoints: [
						{ type: 'fwd' as const, value: 2.5, unit: 'kWh' },
						{ type: 'rev' as const, value: 0.0, unit: 'kWh' },
						{ type: 'net' as const, value: 2.5, unit: 'kWh' }
					]
				}
			],
			'site_1'
		);

		const countRow = sqlite.prepare('SELECT COUNT(*) as c FROM utilityapi_intervals').get() as {
			c: number;
		};
		expect(countRow.c).toBe(60);

		const firstRow = sqlite
			.prepare('SELECT fwd_kwh, net_kwh FROM utilityapi_intervals WHERE start = ?')
			.get('2026-07-01T00:00:00Z') as { fwd_kwh: number; net_kwh: number };
		expect(firstRow.fwd_kwh).toBe(2.5);
		expect(firstRow.net_kwh).toBe(2.5);
	});

	it('fetches paginated intervals and performs incremental sync from latest stored timestamp', async () => {
		const { db } = createD1TestDb();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					intervals: [
						{
							uid: 'int_1',
							meter_id: 'meter_abc',
							readings: [
								{
									start: '2026-08-10T04:00:00Z',
									end: '2026-08-10T05:00:00Z',
									datapoints: [
										{ type: 'fwd', value: 1.5 },
										{ type: 'rev', value: 0.4 },
										{ type: 'net', value: 1.1 }
									]
								}
							]
						}
					],
					next: 'https://mock.utilityapi.test/api/v2/intervals?page=2'
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					intervals: [
						{
							uid: 'int_2',
							meter_id: 'meter_abc',
							readings: [
								{
									start: '2026-08-12T04:00:00Z',
									end: '2026-08-12T05:00:00Z',
									datapoints: [
										{ type: 'fwd', value: 0.8 },
										{ type: 'rev', value: 1.2 },
										{ type: 'net', value: -0.4 }
									]
								}
							]
						}
					],
					next: null
				})
			})
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					intervals: [],
					next: null
				})
			});
		globalThis.fetch = fetchMock;

		const syncResult = await fetchAndSyncUtilityApiIntervals(db, {
			meterUid: 'meter_abc',
			siteId: 'site_1',
			start: '2026-08-10',
			end: '2026-08-13'
		});

		expect(syncResult.syncedCount).toBe(2);
		expect(syncResult.pagesFetched).toBe(2);
		expect(syncResult.earliestStart).toBe('2026-08-10T04:00:00Z');
		expect(syncResult.latestEnd).toBe('2026-08-12T05:00:00Z');

		await syncUtilityApiMeterIncremental(db, { meterUid: 'meter_abc', siteId: 'site_1' });
		// Incremental sync should start 1 day before latest stored start ('2026-08-12' -> '2026-08-11')
		expect(fetchMock.mock.calls[2][0]).toContain('start=2026-08-11');
	});

	it('stops pagination if next URL points to a different origin', async () => {
		const { db } = createD1TestDb();
		const fetchMock = vi.fn().mockResolvedValueOnce({
			ok: true,
			json: async () => ({
				intervals: [],
				next: 'https://evil.example.com/steal-token'
			})
		});
		globalThis.fetch = fetchMock;

		const res = await fetchAndSyncUtilityApiIntervals(db, {
			meterUid: 'meter_sec',
			siteId: 'site_1'
		});
		expect(res.pagesFetched).toBe(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
