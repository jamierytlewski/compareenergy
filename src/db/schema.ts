import { int, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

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
	(table) => {
		return {
			siteTimestampUnique: unique('site_timestamp_unique').on(table.site_id, table.timestamp)
		};
	}
);

export const userEnergySitesTable = sqliteTable('user_energy_sites', {
	id: int().primaryKey({ autoIncrement: true }),
	user_email: text().notNull(),
	site_id: text().notNull(),
	site_name: text()
});
