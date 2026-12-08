import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { DrizzleD1Database } from 'drizzle-orm/d1';

vi.mock('cloudflare:workers', () => ({
	env: {
		ENPHASE_BASE_URL: 'https://api.enphaseenergy.com',
		ENPHASE_API_KEY: 'test-enphase-api-key',
		ENPHASE_CLIENT_ID: 'test-enphase-client-id',
		ENPHASE_CLIENT_SECRET: 'test-enphase-client-secret'
	}
}));

vi.mock('../db/enphase', () => ({
	getEnphaseToken: vi.fn(),
	getEnphaseIntervalSyncTime: vi.fn(),
	saveEnphaseProductionIntervals: vi.fn(),
	setEnphaseIntervalSyncTime: vi.fn(),
	saveEnphaseToken: vi.fn(),
	upsertEnphaseDailyProduction: vi.fn()
}));

import {
	getEnphaseIntervalSyncTime,
	getEnphaseToken,
	saveEnphaseProductionIntervals,
	setEnphaseIntervalSyncTime
} from '../db/enphase';
import { syncEnphaseIntervals } from './enphase';

const db = {} as DrizzleD1Database<any>;
const now = new Date('2026-11-25T12:00:00Z');

describe('Enphase interval sync', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(getEnphaseToken).mockResolvedValue({
			id: 1,
			user_email: 'user@example.com',
			system_id: '123',
			system_name: null,
			access_token: 'token',
			refresh_token: 'refresh',
			expires_at: Math.floor(Date.now() / 1000) + 3600,
			last_sync_at: null,
			created_at: '',
			updated_at: ''
		});
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				total_devices: 1,
				intervals: [{ end_at: 1700000100, wh_del: 25, devices_reporting: 1 }]
			})
		});
	});

	it('throttles recent syncs without making an API request', async () => {
		vi.mocked(getEnphaseIntervalSyncTime).mockResolvedValue('2026-11-25T10:00:00Z');
		expect(await syncEnphaseIntervals(db, 'user@example.com', now)).toEqual({
			synced: false,
			count: 0
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it('stores telemetry before advancing a catch-up checkpoint by one week', async () => {
		vi.mocked(getEnphaseIntervalSyncTime).mockResolvedValue('2026-11-01T12:00:00Z');
		await syncEnphaseIntervals(db, 'user@example.com', now);
		expect(saveEnphaseProductionIntervals).toHaveBeenCalledWith(db, '123', [
			{ end_at: 1700000100, production_wh: 25, devices_reporting: 1 }
		]);
		expect(setEnphaseIntervalSyncTime).toHaveBeenCalledWith(db, '123', '2026-11-08T10:00:00.000Z');
	});

	it('does not advance the checkpoint when storage fails', async () => {
		vi.mocked(getEnphaseIntervalSyncTime).mockResolvedValue(null);
		vi.mocked(saveEnphaseProductionIntervals).mockRejectedValue(new Error('D1 failed'));
		await expect(syncEnphaseIntervals(db, 'user@example.com', now)).rejects.toThrow('D1 failed');
		expect(setEnphaseIntervalSyncTime).not.toHaveBeenCalled();
	});
});
