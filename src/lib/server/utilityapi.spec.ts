import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../db/schema';
import { env } from 'cloudflare:workers';

vi.mock('cloudflare:workers', () => ({
	env: {
		UTILITY_API_KEY: 'env-fallback-token',
		ALLOWED_EMAILS: 'owner@example.com',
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

	it('resolves shared tokens only for the sole allowed email and never for missing input', () => {
		expect(resolveUtilityApiToken('user-token-123')).toBe('user-token-123');
		expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL)).toBe('');
		expect(resolveUtilityApiToken('')).toBe('');
		expect(resolveUtilityApiToken(undefined, 'owner@example.com')).toBe('');
		expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL, 'other@example.com')).toBe('');
		expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL, 'owner@example.com')).toBe(
			'env-fallback-token'
		);
		const previous = env.ALLOWED_EMAILS;
		try {
			env.ALLOWED_EMAILS = 'owner@example.com,other@example.com';
			expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL, 'owner@example.com')).toBe('');
			env.ALLOWED_EMAILS = '';
			expect(resolveUtilityApiToken(UTILITYAPI_ENV_TOKEN_SENTINEL, 'owner@example.com')).toBe('');
		} finally {
			env.ALLOWED_EMAILS = previous;
		}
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
			.get('2026-07-01T00:00:00.000Z') as { fwd_kwh: number; net_kwh: number };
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
			end: '2026-08-13',
			token: 'owner-token'
		});

		expect(syncResult.syncedCount).toBe(2);
		expect(syncResult.pagesFetched).toBe(2);
		expect(syncResult.earliestStart).toBe('2026-08-10T04:00:00.000Z');
		expect(syncResult.latestEnd).toBe('2026-08-12T05:00:00.000Z');

		await syncUtilityApiMeterIncremental(db, {
			meterUid: 'meter_abc',
			siteId: 'site_1',
			token: 'owner-token'
		});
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
			siteId: 'site_1',
			token: 'owner-token'
		});
		expect(res.pagesFetched).toBe(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('normalizes equivalent timestamps across formats into a single canonical UTC row', async () => {
		const { db, sqlite } = createD1TestDb();

		const variants = [
			'2026-12-05T05:00:00+00:00',
			'2026-12-05T00:00:00-05:00',
			'2026-12-05T00:00:00.000000-05:00',
			'2026-12-05T05:00:00Z'
		];

		for (const start of variants) {
			await upsertUtilityApiIntervals(
				db,
				'1603695',
				[
					{
						start,
						end: '2026-12-05T01:00:00.000000-05:00',
						datapoints: [
							{ type: 'fwd', value: 0.49, unit: 'kwh' },
							{ type: 'rev', value: 0, unit: 'kwh' },
							{ type: 'net', value: 0.49, unit: 'kwh' }
						]
					}
				],
				'site_1'
			);
		}

		const rows = sqlite
			.prepare('SELECT start, end, fwd_kwh, rev_kwh, net_kwh FROM utilityapi_intervals')
			.all() as Array<{
			start: string;
			end: string;
			fwd_kwh: number;
			rev_kwh: number;
			net_kwh: number;
		}>;
		expect(rows).toHaveLength(1);
		expect(rows[0]).toEqual({
			start: '2026-12-05T05:00:00.000Z',
			end: '2026-12-05T06:00:00.000Z',
			fwd_kwh: 0.49,
			rev_kwh: 0,
			net_kwh: 0.49
		});
	});

	it('normalizes negative rev datapoints to non-negative export magnitude and fwd - rev net', async () => {
		const { db, sqlite } = createD1TestDb();

		await upsertUtilityApiIntervals(
			db,
			'1603695',
			[
				{
					start: '2026-09-10T14:00:00.000000-04:00',
					end: '2026-09-10T15:00:00.000000-04:00',
					datapoints: [
						{ type: 'fwd', value: 0.002, unit: 'kwh' },
						{ type: 'rev', value: -0.834, unit: 'kwh' },
						{ type: 'net', value: 0.836, unit: 'kwh' }
					]
				},
				{
					start: '2026-07-01T00:00:00Z',
					end: '2026-07-01T01:00:00Z',
					datapoints: [
						{ type: 'fwd', value: 1.25, unit: 'kwh' },
						{ type: 'rev', value: 0.25, unit: 'kwh' },
						{ type: 'net', value: 1.0, unit: 'kwh' }
					]
				}
			],
			'site_1'
		);

		const exportRow = sqlite
			.prepare('SELECT fwd_kwh, rev_kwh, net_kwh FROM utilityapi_intervals WHERE start = ?')
			.get('2026-09-10T18:00:00.000Z') as {
			fwd_kwh: number;
			rev_kwh: number;
			net_kwh: number;
		};
		expect(exportRow).toEqual({
			fwd_kwh: 0.002,
			rev_kwh: 0.834,
			net_kwh: -0.832
		});

		const positiveRevRow = sqlite
			.prepare('SELECT fwd_kwh, rev_kwh, net_kwh FROM utilityapi_intervals WHERE start = ?')
			.get('2026-07-01T00:00:00.000Z') as {
			fwd_kwh: number;
			rev_kwh: number;
			net_kwh: number;
		};
		expect(positiveRevRow).toEqual({
			fwd_kwh: 1.25,
			rev_kwh: 0.25,
			net_kwh: 1.0
		});
	});

	it('migration 0006 deduplicates mixed timestamp formats, preserves site_id, and fixes rev/net signs', () => {
		const { sqlite } = createD1TestDb();
		sqlite.exec(`
			INSERT INTO utilityapi_intervals (meter_uid, site_id, start, end, fwd_kwh, rev_kwh, net_kwh, created_at)
			VALUES
				('1603695', 'site_1', '2026-09-10T14:00:00-04:00', '2026-09-10T15:00:00-04:00', 0.002, 0.834, -0.832, '2026-11-27T20:01:14.000Z'),
				('1603695', 'site_1', '2026-09-10T14:00:00.000000-04:00', '2026-09-10T15:00:00.000000-04:00', 0.002, -0.834, 0.836, '2026-12-08T02:27:55.057Z'),
				('1603695', NULL, '2026-09-10T18:00:00+00:00', '2026-09-10T19:00:00+00:00', 0.002, -0.834, 0.836, '2026-09-13T01:07:58.100387+00:00'),
				('1603695', NULL, '2026-12-06T04:00:00+00:00', '2026-12-06T05:00:00+00:00', 0.566, 0, 0.566, '2026-12-07T01:06:18.207106+00:00'),
				('1603695', 'site_1', '2026-12-05T23:00:00.000000-05:00', '2026-12-06T00:00:00.000000-05:00', 0.566, 0, 0.566, '2026-12-08T02:20:59.626Z');
		`);

		const migrationSql = readFileSync(
			resolve(process.cwd(), 'drizzle/migrations/0006_dedupe_normalize_utilityapi_intervals.sql'),
			'utf8'
		);
		for (const stmt of migrationSql.split('--> statement-breakpoint')) {
			const trimmed = stmt.trim();
			if (trimmed) sqlite.exec(trimmed);
		}

		const rows = sqlite
			.prepare(
				'SELECT meter_uid, site_id, start, end, fwd_kwh, rev_kwh, net_kwh FROM utilityapi_intervals ORDER BY start'
			)
			.all() as Array<{
			meter_uid: string;
			site_id: string | null;
			start: string;
			end: string;
			fwd_kwh: number;
			rev_kwh: number;
			net_kwh: number;
		}>;

		expect(rows).toEqual([
			{
				meter_uid: '1603695',
				site_id: 'site_1',
				start: '2026-09-10T18:00:00.000Z',
				end: '2026-09-10T19:00:00.000Z',
				fwd_kwh: 0.002,
				rev_kwh: 0.834,
				net_kwh: -0.832
			},
			{
				meter_uid: '1603695',
				site_id: 'site_1',
				start: '2026-12-06T04:00:00.000Z',
				end: '2026-12-06T05:00:00.000Z',
				fwd_kwh: 0.566,
				rev_kwh: 0,
				net_kwh: 0.566
			}
		]);
	});
});
