import { int, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const usersTable = sqliteTable('users_table', {
	id: int().primaryKey({ autoIncrement: true }),
	email: text().notNull().unique(),
	refresh_token: text().notNull(),
	access_token: text().notNull()
});

export const energyTable = sqliteTable('tesla_energy_table', {
	id: int().primaryKey({ autoIncrement: true }),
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
});
