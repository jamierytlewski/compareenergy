import { readFileSync, readdirSync } from 'node:fs';
import { env } from 'cloudflare:workers';
import type { ServerLoadEvent } from '@sveltejs/kit';
import type { RouteId } from '$app/types';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/d1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import * as schema from '../../db/schema';
import type { AppDb } from './db';

const mocks = vi.hoisted(() => ({
	db: undefined as AppDb | undefined,
	products: vi.fn(),
	systems: vi.fn(),
	managementJwt: vi.fn()
}));
vi.mock('cloudflare:workers', () => ({
	env: {
		UTILITY_API_KEY: 'server-key',
		UTILITY_API_BASE_URL: 'https://utility.test/api/v2',
		ALLOWED_EMAILS: 'owner@example.com',
		TRMNL_CLIENT_ID: ''
	}
}));
vi.mock('./db', () => ({ getDb: () => mocks.db }));
vi.mock('../jwt', () => ({ isJwtExpiringSoon: () => false, getJwtExpiry: () => 9999999999 }));
vi.mock('../tesla', () => ({ getProducts: mocks.products, refreshTeslaToken: vi.fn() }));
vi.mock('../enphase', () => ({
	ENPHASE_ISO_DATE_RE: /^\d{4}-\d{2}-\d{2}$/,
	ENPHASE_MAX_DAYS_PER_CHUNK: 365,
	getEnphaseSystems: mocks.systems,
	getValidEnphaseToken: async () => ({ accessToken: 'enphase-owner-token' }),
	getEnphaseToken: async () => ({ id: 1, access_token: 'enphase-owner-token' })
}));
vi.mock('./trmnlJwt', () => ({ verifyTrmnlManagementJwt: mocks.managementJwt }));

import { actions as teslaActions } from '../../routes/tesla/sites/+page.server';
import { actions as teslaListActions } from '../../routes/tesla/list/+page.server';
import { actions as enphaseActions } from '../../routes/enphase/+page.server';
import { actions as utilityActions } from '../../routes/integrations/utilityapi/+page.server';
import { actions as ecobeeActions } from '../../routes/integrations/ecobee/+page.server';
import {
	actions as trmnlActions,
	load as trmnlLoad
} from '../../routes/trmnl/settings/+page.server';
import { reconcileBillPeriodMeters } from '../savingsEngine';
import { verifyBillOwnership } from './billSites';

function event<Route extends RouteId>(form: FormData, email = 'owner@example.com', query = '') {
	type Event = ServerLoadEvent<
		{},
		{ user: { id: string; name: string; email: string } | null },
		Route
	>;
	const fixture: Partial<Event> = {
		locals: {
			user: {
				id: 'user_1',
				email,
				name: 'Owner',
				emailVerified: true,
				createdAt: new Date(),
				updatedAt: new Date()
			},
			session: null
		},
		request: new Request(`https://energy.test/trmnl/settings${query}`, {
			method: 'POST',
			body: form
		}),
		url: new URL(`https://energy.test/trmnl/settings${query}`),
		cookies: {
			get: () => 'owner-token',
			getAll: () => [],
			set: vi.fn(),
			delete: vi.fn(),
			serialize: () => '',
			parse: () => ({ name: 'test', value: 'owner-token' })
		}
	};
	return fixture as Event;
}

describe('cross-account authorization', () => {
	let sqlite: Database.Database;
	beforeEach(async () => {
		vi.resetAllMocks();
		env.ALLOWED_EMAILS = 'owner@example.com';
		sqlite = new Database(':memory:');
		const migrations = new URL('../../../drizzle/migrations/', import.meta.url);
		for (const name of readdirSync(migrations)
			.filter((name) => name.endsWith('.sql'))
			.sort()) {
			sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'));
		}
		const prepare = (text: string, args: unknown[] = []) => ({
			bind: (...values: unknown[]) => prepare(text, values),
			all: async () => {
				const statement = sqlite.prepare(text);
				if (statement.reader) {
					return { results: statement.all(...args), success: true, meta: {} };
				}
				return { results: [], success: true, meta: { changes: statement.run(...args).changes } };
			},
			raw: async () =>
				sqlite
					.prepare(text)
					.raw(true)
					.all(...args),
			run: async () => ({
				success: true,
				meta: { changes: sqlite.prepare(text).run(...args).changes }
			}),
			first: async () => sqlite.prepare(text).get(...args) ?? null
		});
		const d1 = {
			prepare,
			batch: async (statements: Array<{ all: () => Promise<unknown> }>) => {
				const results = [];
				for (const statement of statements) results.push(await statement.all());
				return results;
			}
		};
		mocks.db = drizzle(d1 as unknown as D1Database, { schema });
		const now = '2026-07-01T00:00:00Z';
		await mocks.db.insert(schema.user).values([
			{
				id: 'user_1',
				name: 'Owner',
				email: 'owner@example.com',
				createdAt: new Date(now),
				updatedAt: new Date(now)
			},
			{
				id: 'user_2',
				name: 'Other',
				email: 'other@example.com',
				createdAt: new Date(now),
				updatedAt: new Date(now)
			}
		]);
		await mocks.db.insert(schema.sitesTable).values([
			{ id: 'site_1', user_id: 'user_1', name: 'Home', created_at: now, updated_at: now },
			{ id: 'site_2', user_id: 'user_2', name: 'Other Home', created_at: now, updated_at: now }
		]);
		sqlite
			.prepare(
				"INSERT INTO enphase_tokens (user_email,access_token,refresh_token,created_at,updated_at) VALUES ('owner@example.com','token','refresh','now','now')"
			)
			.run();
		mocks.products.mockResolvedValue({
			response: [{ energy_site_id: 123, site_name: 'Verified Home' }]
		});
		mocks.systems.mockResolvedValue({ systems: [{ system_id: 123, name: 'Verified Solar' }] });
		mocks.managementJwt.mockResolvedValue({ valid: true });
	});
	afterEach(() => {
		sqlite.close();
		vi.unstubAllGlobals();
	});

	it('rejects foreign Tesla sites before changing saved associations', async () => {
		sqlite
			.prepare(
				"INSERT INTO provider_connections (id,user_id,site_id,provider,access_token,refresh_token,created_at,updated_at) VALUES ('pc_1','user_1','site_1','tesla','owner-token','owner-refresh','now','now')"
			)
			.run();
		sqlite
			.prepare(
				"INSERT INTO user_energy_sites(user_email,site_id,site_name) VALUES ('owner@example.com','123','Original')"
			)
			.run();
		const form = new FormData();
		form.append('energy_site_ids', '456');
		form.set('site_name_456', 'Forged');
		const result = await teslaActions.default(event(form));
		expect(result).toMatchObject({ success: false });
		expect(sqlite.prepare('SELECT site_id,site_name FROM user_energy_sites').all()).toEqual([
			{ site_id: '123', site_name: 'Original' }
		]);
	});

	it('rejects Tesla selection without provider credentials', async () => {
		const form = new FormData();
		form.append('energy_site_ids', '123');
		const request = event(form);
		expect(await teslaActions.default(request)).toMatchObject({ success: false });
		expect(mocks.products).not.toHaveBeenCalled();
		expect(sqlite.prepare('SELECT COUNT(*) AS count FROM user_energy_sites').get()).toEqual({
			count: 0
		});
	});

	it('saves only provider-verified Tesla IDs and names', async () => {
		sqlite
			.prepare(
				"INSERT INTO provider_connections (id,user_id,site_id,provider,access_token,refresh_token,created_at,updated_at) VALUES ('pc_1','user_1','site_1','tesla','owner-token','owner-refresh','now','now')"
			)
			.run();
		const form = new FormData();
		form.append('energy_site_ids', '123');
		form.append('energy_site_ids', '123');
		form.set('site_name_123', 'Forged');
		await expect(teslaActions.default(event(form))).rejects.toMatchObject({
			status: 303,
			location: '/tesla/energy'
		});
		expect(sqlite.prepare('SELECT site_id,site_name FROM user_energy_sites').all()).toEqual([
			{ site_id: '123', site_name: 'Verified Home' }
		]);
	});

	it('rejects unauthorized or path-traversal Tesla sites in POST /tesla/list and binds verified sites', async () => {
		sqlite
			.prepare(
				"INSERT INTO trmnl_devices(uuid,user_id,user_email,access_token,refresh_token,created_at,updated_at) VALUES ('dev-1','user_1','owner@example.com','owner-token','owner-refresh','now','now')"
			)
			.run();

		const traversalForm = new FormData();
		traversalForm.set('uuid', 'dev-1');
		traversalForm.set('energy_site_id', '../vehicles');
		expect(await teslaListActions.default(event(traversalForm))).toMatchObject({ status: 400 });

		const foreignForm = new FormData();
		foreignForm.set('uuid', 'dev-1');
		foreignForm.set('energy_site_id', '999999');
		expect(await teslaListActions.default(event(foreignForm))).toMatchObject({ status: 403 });

		const validForm = new FormData();
		validForm.set('uuid', 'dev-1');
		validForm.set('energy_site_id', '123');
		await expect(teslaListActions.default(event(validForm))).rejects.toMatchObject({
			status: 303,
			location: '/trmnl/settings?uuid=dev-1'
		});
		expect(sqlite.prepare('SELECT energy_site_id,site_id FROM trmnl_devices').get()).toEqual({
			energy_site_id: '123',
			site_id: 'site_1'
		});
	});

	it('ignores untrusted bill.meter_number during reconcileBillPeriodMeters', async () => {
		sqlite
			.prepare(
				"INSERT INTO utilityapi_intervals(meter_uid,site_id,start,end,fwd_kwh,rev_kwh,net_kwh,created_at) VALUES ('victim-meter','site_2','2026-07-10T12:00:00Z','2026-07-10T13:00:00Z',42.5,0,42.5,'now')"
			)
			.run();
		sqlite
			.prepare(
				"INSERT INTO utility_bills(id,site_id,user_email,start_date,end_date,season,meter_number,total_electric_billed,created_at) VALUES (1,'site_1','owner@example.com','2026-07-01','2026-07-31','Summer','victim-meter',100,'now')"
			)
			.run();
		const [bill] = await mocks.db!.select().from(schema.utilityBillsTable);
		const rec = await reconcileBillPeriodMeters(mocks.db!, bill, {
			siteId: 'site_1',
			utilityapiMeterUid: 'owner-meter'
		});
		expect(rec.utilityApi.intervalCount).toBe(0);
		expect(rec.utilityApi.fwdKwh).toBe(0);
	});

	it('does not override an explicit bill owner with a caller site association', async () => {
		sqlite
			.prepare(
				"INSERT INTO user_energy_sites(user_email,site_id) VALUES ('owner@example.com','123')"
			)
			.run();
		sqlite
			.prepare(
				"INSERT INTO utility_bills(site_id,user_email,start_date,end_date,season,created_at) VALUES ('123','other@example.com','2026-07-01','2026-07-31','Summer','now')"
			)
			.run();
		const result = await verifyBillOwnership(mocks.db!, 1, 'owner@example.com', 'user_1');
		expect(result).toMatchObject({ status: 403, bill: null });
		const owner = await verifyBillOwnership(mocks.db!, 1, 'other@example.com', 'user_2');
		expect(owner.status).toBe(200);
	});

	it('always checks Enphase membership even with a supplied name', async () => {
		const form = new FormData();
		form.set('system_id', '456');
		form.set('system_name', 'Forged');
		const request = event<'/enphase'>(form);
		expect(await enphaseActions.select_system(request)).toMatchObject({ status: 403 });
		expect(mocks.systems).toHaveBeenCalledOnce();
		expect(request.cookies.set).not.toHaveBeenCalled();
	});

	it('fails closed when Enphase cannot verify membership', async () => {
		mocks.systems.mockRejectedValueOnce(new Error('Provider unavailable'));
		const form = new FormData();
		form.set('system_id', '123');
		expect(await enphaseActions.select_system(event(form))).toMatchObject({ status: 502 });
	});

	it('accepts the authorized Enphase system with its provider name', async () => {
		const form = new FormData();
		form.set('system_id', '123');
		form.set('system_name', 'Forged');
		expect(await enphaseActions.select_system(event(form))).toMatchObject({ success: true });
		expect(sqlite.prepare('SELECT system_id,system_name FROM enphase_tokens').get()).toEqual({
			system_id: '123',
			system_name: 'Verified Solar'
		});
	});

	it.each(['', '__ENV__'])(
		'does not expose shared UtilityAPI credentials for input %j to another email',
		async (token) => {
			const fetch = vi.fn();
			vi.stubGlobal('fetch', fetch);
			const form = new FormData();
			form.set('api_token', token);
			expect(await utilityActions.discover_meters(event(form, 'other@example.com'))).toMatchObject({
				status: 400
			});
			expect(await utilityActions.save_config(event(form, 'other@example.com'))).toMatchObject({
				status: 400
			});
			expect(fetch).not.toHaveBeenCalled();
		}
	);

	it('preserves the explicitly allowed household shared-token flow', async () => {
		const fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ meters: [{ uid: 'meter_1' }], next: null })
		});
		vi.stubGlobal('fetch', fetch);
		expect(await utilityActions.save_config(event(new FormData()))).toMatchObject({
			success: true
		});
		expect(fetch.mock.calls[0]?.[1]?.headers.Authorization).toBe('Bearer server-key');
	});

	it('namespaces CSV thermostat identifiers and preserves other-site readings', async () => {
		sqlite
			.prepare(
				"INSERT INTO ecobee_runtime_intervals (thermostat_id,site_id,timestamp,estimated_kwh) VALUES ('victim','site_2','2026-07-15T14:00:00',99)"
			)
			.run();
		const form = new FormData();
		form.set('thermostat_id', 'victim');
		form.set(
			'csv_file',
			new File(
				[
					'Date,Time,Cool Stage 1 (sec),Cool Stage 2 (sec),Heat Stage 1 (sec),Heat Stage 2 (sec),Aux Heat (sec),Fan (sec),Outdoor Temp (F),Current Temp (F)\n2026-07-15,14:00:00,300,0,0,0,0,300,88.5,73.0'
				],
				'runtime.csv',
				{ type: 'text/csv' }
			)
		);
		expect(await ecobeeActions.upload_csv(event(form))).toMatchObject({ success: true });
		expect(
			sqlite
				.prepare(
					'SELECT thermostat_id,site_id,estimated_kwh FROM ecobee_runtime_intervals ORDER BY id'
				)
				.all()
		).toEqual([
			{ thermostat_id: 'victim', site_id: 'site_2', estimated_kwh: 99 },
			{ thermostat_id: 'csv:site_1:victim', site_id: 'site_1', estimated_kwh: expect.any(Number) }
		]);
	});

	it('requires existing TRMNL ownership for settings writes, not just knowledge of a UUID', async () => {
		sqlite
			.prepare(
				"INSERT INTO trmnl_devices(uuid,created_at,updated_at) VALUES ('unlinked','now','now')"
			)
			.run();
		const form = new FormData();
		form.set('uuid', 'unlinked');
		expect(await trmnlActions.save_settings(event(form))).toMatchObject({ status: 403 });
		expect(sqlite.prepare('SELECT user_id FROM trmnl_devices').get()).toEqual({ user_id: null });
	});

	it('does not claim an unsigned unlinked TRMNL even on a self-hosted installation', async () => {
		sqlite
			.prepare(
				"INSERT INTO trmnl_devices(uuid,created_at,updated_at) VALUES ('unlinked','now','now')"
			)
			.run();
		const result = await trmnlLoad(event(new FormData(), 'owner@example.com', '?uuid=unlinked'));
		expect(result).toMatchObject({ device: null });
		expect(sqlite.prepare('SELECT user_id FROM trmnl_devices').get()).toEqual({ user_id: null });
	});

	it('requires POST confirmation to claim a TRMNL device and never mutates on GET', async () => {
		sqlite
			.prepare(
				"INSERT INTO trmnl_devices(uuid,created_at,updated_at) VALUES ('unlinked','now','now')"
			)
			.run();
		const getRes = await trmnlLoad(
			event(new FormData(), 'owner@example.com', '?uuid=unlinked&jwt=signed')
		);
		expect(getRes).toMatchObject({
			device: null,
			pendingClaim: { uuid: 'unlinked', jwt: 'signed' }
		});
		expect(sqlite.prepare('SELECT user_id FROM trmnl_devices').get()).toEqual({
			user_id: null
		});

		const claimForm = new FormData();
		claimForm.set('uuid', 'unlinked');
		claimForm.set('jwt', 'signed');
		await expect(trmnlActions.claim_device(event(claimForm))).rejects.toMatchObject({
			status: 303,
			location: '/trmnl/settings?uuid=unlinked'
		});
		expect(sqlite.prepare('SELECT user_id FROM trmnl_devices').get()).toEqual({
			user_id: 'user_1'
		});
		const form = new FormData();
		form.set('uuid', 'unlinked');
		expect(await trmnlActions.save_settings(event(form))).toMatchObject({ success: true });
	});

	it('does not overwrite a concurrent TRMNL claim by another user', async () => {
		sqlite
			.prepare(
				"INSERT INTO trmnl_devices(uuid,created_at,updated_at) VALUES ('unlinked','now','now')"
			)
			.run();
		mocks.managementJwt.mockImplementationOnce(async () => {
			sqlite
				.prepare(
					"UPDATE trmnl_devices SET user_id='user_2',user_email='other@example.com' WHERE uuid='unlinked'"
				)
				.run();
			return { valid: true };
		});
		const claimForm = new FormData();
		claimForm.set('uuid', 'unlinked');
		claimForm.set('jwt', 'signed');
		expect(await trmnlActions.claim_device(event(claimForm, 'owner@example.com'))).toMatchObject({
			status: 403
		});
		expect(sqlite.prepare('SELECT user_id FROM trmnl_devices').get()).toEqual({
			user_id: 'user_2'
		});
	});
});
