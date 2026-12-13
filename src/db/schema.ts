import { index, int, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

// ============================================================================
// Legacy & Existing Core Energy Tables (Preserved for Backward Compatibility)
// ============================================================================

export const usersTable = sqliteTable('users_table', {
	id: int().primaryKey({ autoIncrement: true }),
	email: text().notNull().unique(),
	refresh_token: text().notNull(),
	access_token: text().notNull()
});

export const energyTable = sqliteTable(
	'tesla_energy_table',
	{
		id: int().primaryKey({ autoIncrement: true }),
		site_id: text().notNull(),
		timestamp: text().notNull(),
		solar_energy_exported: real(),
		generator_energy_exported: real(),
		grid_energy_imported: real(),
		grid_services_energy_imported: real(),
		grid_services_energy_exported: real(),
		grid_energy_exported_from_solar: real(),
		grid_energy_exported_from_generator: real(),
		grid_energy_exported_from_battery: real(),
		battery_energy_exported: real(),
		battery_energy_imported_from_grid: real(),
		battery_energy_imported_from_solar: real(),
		battery_energy_imported_from_generator: real(),
		consumer_energy_imported_from_grid: real(),
		consumer_energy_imported_from_solar: real(),
		consumer_energy_imported_from_battery: real(),
		consumer_energy_imported_from_generator: real()
	},
	(table) => [unique('site_timestamp_unique').on(table.site_id, table.timestamp)]
);

export const userEnergySitesTable = sqliteTable(
	'user_energy_sites',
	{
		id: int().primaryKey({ autoIncrement: true }),
		user_email: text().notNull(),
		site_id: text().notNull(),
		site_name: text()
	},
	(table) => [index('user_energy_sites_email_site_idx').on(table.user_email, table.site_id)]
);

export const utilityBillsTable = sqliteTable(
	'utility_bills',
	{
		id: int().primaryKey({ autoIncrement: true }),
		site_id: text().notNull(),
		user_email: text(),
		start_date: text().notNull(),
		end_date: text().notNull(),
		season: text().notNull(), // 'Summer' | 'Non-Summer'
		meter_number: text(),
		interval_usage_kwh: real(),
		generated_usage_kwh: real(),
		total_electric_billed: real(),
		generation_credit_applied: real(),
		carry_forward_credit: real(),
		calculated_avoided_cost: real(),
		calculated_export_credit: real(),
		calculated_net_savings: real(),
		counterfactual_bill: real(),
		pdf_filename: text(),
		r2_object_key: text(),
		parser_used: text(),
		raw_extracted_json: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [
		index('utility_bills_site_start_date_idx').on(table.site_id, table.start_date),
		index('utility_bills_user_email_idx').on(table.user_email)
	]
);

export const utilityBillChargesTable = sqliteTable(
	'utility_bill_charges',
	{
		id: int().primaryKey({ autoIncrement: true }),
		bill_id: int()
			.notNull()
			.references(() => utilityBillsTable.id, { onDelete: 'cascade' }),
		charge_category: text().notNull(), // 'energy' | 'surcharge' | 'credit' | 'fee'
		charge_name: text().notNull(),
		start_date: text(),
		end_date: text(),
		start_time: text(), // e.g. '14:00'
		end_time: text(), // e.g. '19:00'
		is_all_day: int().notNull().default(1), // 1 = true, 0 = false
		days_of_week: text().notNull().default('all'), // 'all' | 'mon-fri'
		rate: real(),
		fixed_amount: real(),
		billed_kwh: real(),
		billed_amount: real(),
		is_credit: int().notNull().default(0) // 1 = credit, 0 = charge
	},
	(table) => [index('utility_bill_charges_bill_id_idx').on(table.bill_id)]
);

export const systemFinancialSettingsTable = sqliteTable('system_financial_settings', {
	id: int().primaryKey({ autoIncrement: true }),
	site_id: text().notNull().unique(),
	user_email: text(),
	net_system_cost: real(),
	install_date: text(),
	notes: text()
});

export const enphaseTokensTable = sqliteTable(
	'enphase_tokens',
	{
		id: int().primaryKey({ autoIncrement: true }),
		user_email: text(),
		system_id: text(),
		system_name: text(),
		access_token: text().notNull(),
		refresh_token: text().notNull(),
		expires_at: int(),
		last_sync_at: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString()),
		updated_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [index('enphase_tokens_email_updated_idx').on(table.user_email, table.updated_at)]
);

export const enphaseEnergyTable = sqliteTable(
	'enphase_energy_table',
	{
		id: int().primaryKey({ autoIncrement: true }),
		system_id: text().notNull(),
		date: text().notNull(), // 'YYYY-MM-DD'
		production_wh: real().notNull(),
		micro_production_wh: real(),
		meter_production_wh: real(),
		last_report_at: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString()),
		updated_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [unique('enphase_system_date_unique').on(table.system_id, table.date)]
);

export const enphaseProductionIntervalsTable = sqliteTable(
	'enphase_production_intervals',
	{
		system_id: text().notNull(),
		end_at: int().notNull(),
		production_wh: real().notNull(),
		devices_reporting: int().notNull()
	},
	(table) => [unique('enphase_production_interval_unique').on(table.system_id, table.end_at)]
);

export const enphaseIntervalSyncTable = sqliteTable('enphase_interval_sync', {
	system_id: text().primaryKey(),
	last_sync_at: text().notNull()
});

// ============================================================================
// Better Auth SQLite Tables
// ============================================================================

export const user = sqliteTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: int('email_verified', { mode: 'boolean' }).default(false).notNull(),
	image: text('image'),
	createdAt: int('created_at', { mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.notNull(),
	updatedAt: int('updated_at', { mode: 'timestamp_ms' })
		.$defaultFn(() => new Date())
		.$onUpdate(() => new Date())
		.notNull()
});

export const session = sqliteTable(
	'session',
	{
		id: text('id').primaryKey(),
		expiresAt: int('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: int('created_at', { mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: int('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => new Date())
			.notNull(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' })
	},
	(table) => [index('session_userId_idx').on(table.userId)]
);

export const account = sqliteTable(
	'account',
	{
		id: text('id').primaryKey(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: int('access_token_expires_at', { mode: 'timestamp_ms' }),
		refreshTokenExpiresAt: int('refresh_token_expires_at', { mode: 'timestamp_ms' }),
		scope: text('scope'),
		password: text('password'),
		createdAt: int('created_at', { mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: int('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => new Date())
			.notNull()
	},
	(table) => [index('account_userId_idx').on(table.userId)]
);

export const verification = sqliteTable(
	'verification',
	{
		id: text('id').primaryKey(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: int('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: int('created_at', { mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.notNull(),
		updatedAt: int('updated_at', { mode: 'timestamp_ms' })
			.$defaultFn(() => new Date())
			.$onUpdate(() => new Date())
			.notNull()
	},
	(table) => [index('verification_identifier_idx').on(table.identifier)]
);

export const apiTokensTable = sqliteTable(
	'api_tokens',
	{
		id: text().primaryKey(),
		user_id: text()
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: text().notNull(),
		token_hash: text().notNull().unique(),
		scopes: text(),
		expires_at: text(),
		last_used_at: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [index('api_tokens_user_id_idx').on(table.user_id)]
);

// ============================================================================
// Unified Sites, Integrations, TRMNL, UtilityAPI & Ecobee Tables
// ============================================================================

export const sitesTable = sqliteTable(
	'sites',
	{
		id: text().primaryKey(),
		user_id: text()
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: text().notNull(),
		timezone: text().notNull().default('America/Detroit'),
		utility_name: text(),
		tesla_site_id: text(),
		enphase_system_id: text(),
		utilityapi_meter_uid: text(),
		ecobee_thermostat_id: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString()),
		updated_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [index('sites_user_id_idx').on(table.user_id)]
);

export const providerConnectionsTable = sqliteTable(
	'provider_connections',
	{
		id: text().primaryKey(),
		user_id: text()
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		site_id: text().references(() => sitesTable.id, { onDelete: 'set null' }),
		provider: text().notNull(), // 'tesla' | 'enphase' | 'utilityapi' | 'ecobee'
		external_account_id: text(),
		access_token: text().notNull(),
		refresh_token: text(),
		expires_at: int(),
		last_sync_at: text(),
		metadata_json: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString()),
		updated_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [
		index('provider_conn_user_provider_idx').on(table.user_id, table.provider),
		unique('provider_conn_user_site_provider_unique').on(
			table.user_id,
			table.site_id,
			table.provider
		)
	]
);

export const trmnlDevicesTable = sqliteTable(
	'trmnl_devices',
	{
		id: int().primaryKey({ autoIncrement: true }),
		uuid: text().unique(),
		user_id: text().references(() => user.id, { onDelete: 'set null' }),
		user_email: text(),
		site_id: text(),
		trmnl_access_token: text().unique(),
		access_token: text(),
		refresh_token: text(),
		energy_site_id: text(),
		view_mode: text().notNull().default('powerwall'), // 'powerwall' | 'solar_compare' | 'savings'
		instance_label: text(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString()),
		updated_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [index('trmnl_devices_user_id_idx').on(table.user_id)]
);

export const utilityapiIntervalsTable = sqliteTable(
	'utilityapi_intervals',
	{
		id: int().primaryKey({ autoIncrement: true }),
		meter_uid: text().notNull(),
		site_id: text(),
		start: text().notNull(),
		end: text().notNull(),
		fwd_kwh: real(),
		rev_kwh: real(),
		net_kwh: real(),
		created_at: text()
			.notNull()
			.$defaultFn(() => new Date().toISOString())
	},
	(table) => [
		unique('utilityapi_meter_start_unique').on(table.meter_uid, table.start),
		index('utilityapi_site_start_idx').on(table.site_id, table.start)
	]
);

export const utilityapiWebhooksTable = sqliteTable('utilityapi_webhooks', {
	id: int().primaryKey({ autoIncrement: true }),
	payload_json: text().notNull(),
	received_at: text()
		.notNull()
		.$defaultFn(() => new Date().toISOString())
});

export const ecobeeRuntimeIntervalsTable = sqliteTable(
	'ecobee_runtime_intervals',
	{
		id: int().primaryKey({ autoIncrement: true }),
		thermostat_id: text().notNull(),
		site_id: text(),
		timestamp: text().notNull(),
		comp_cool_1_sec: int().notNull().default(0),
		comp_cool_2_sec: int().notNull().default(0),
		comp_heat_1_sec: int().notNull().default(0),
		comp_heat_2_sec: int().notNull().default(0),
		aux_heat_1_sec: int().notNull().default(0),
		fan_sec: int().notNull().default(0),
		outdoor_temp_f: real(),
		indoor_temp_f: real(),
		estimated_kwh: real()
	},
	(table) => [
		unique('ecobee_thermostat_timestamp_unique').on(table.thermostat_id, table.timestamp),
		index('ecobee_site_timestamp_idx').on(table.site_id, table.timestamp)
	]
);

export const hvacEquipmentProfilesTable = sqliteTable('hvac_equipment_profiles', {
	id: int().primaryKey({ autoIncrement: true }),
	site_id: text().notNull().unique(),
	cool_stage1_kw: real().notNull().default(3.5),
	cool_stage2_kw: real().notNull().default(4.5),
	heat_stage1_kw: real().notNull().default(3.0),
	heat_stage2_kw: real().notNull().default(4.0),
	aux_is_gas: int().notNull().default(1),
	aux_electric_kw: real().notNull().default(0),
	fan_kw: real().notNull().default(0.4),
	updated_at: text()
		.notNull()
		.$defaultFn(() => new Date().toISOString())
});

// ============================================================================
// Inferred Types
// ============================================================================

export type UtilityBill = typeof utilityBillsTable.$inferSelect;
export type UtilityBillInsert = typeof utilityBillsTable.$inferInsert;
export type UtilityBillCharge = typeof utilityBillChargesTable.$inferSelect;
export type UtilityBillChargeInsert = typeof utilityBillChargesTable.$inferInsert;
export type SystemFinancialSettings = typeof systemFinancialSettingsTable.$inferSelect;
export type SystemFinancialSettingsInsert = typeof systemFinancialSettingsTable.$inferInsert;
export type EnphaseToken = typeof enphaseTokensTable.$inferSelect;
export type EnphaseTokenInsert = typeof enphaseTokensTable.$inferInsert;
export type EnphaseEnergy = typeof enphaseEnergyTable.$inferSelect;
export type EnphaseEnergyInsert = typeof enphaseEnergyTable.$inferInsert;
export type TrmnlDevice = typeof trmnlDevicesTable.$inferSelect;
export type TrmnlDeviceInsert = typeof trmnlDevicesTable.$inferInsert;
export type Site = typeof sitesTable.$inferSelect;
export type ProviderConnection = typeof providerConnectionsTable.$inferSelect;
export type ApiToken = typeof apiTokensTable.$inferSelect;
export type UtilityApiInterval = typeof utilityapiIntervalsTable.$inferSelect;
export type EcobeeRuntimeInterval = typeof ecobeeRuntimeIntervalsTable.$inferSelect;
export type HvacEquipmentProfile = typeof hvacEquipmentProfilesTable.$inferSelect;
