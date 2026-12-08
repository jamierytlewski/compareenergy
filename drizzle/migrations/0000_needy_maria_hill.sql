CREATE TABLE IF NOT EXISTS `tesla_energy_table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`timestamp` text NOT NULL,
	`solar_energy_exported` real,
	`generator_energy_exported` real,
	`grid_energy_imported` real,
	`grid_services_energy_imported` real,
	`grid_services_energy_exported` real,
	`grid_energy_exported_from_solar` real,
	`grid_energy_exported_from_generator` real,
	`grid_energy_exported_from_battery` real,
	`battery_energy_exported` real,
	`battery_energy_imported_from_grid` real,
	`battery_energy_imported_from_solar` real,
	`battery_energy_imported_from_generator` real,
	`consumer_energy_imported_from_grid` real,
	`consumer_energy_imported_from_solar` real,
	`consumer_energy_imported_from_battery` real,
	`consumer_energy_imported_from_generator` real
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `site_timestamp_unique` ON `tesla_energy_table` (`site_id`,`timestamp`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `user_energy_sites` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_email` text NOT NULL,
	`site_id` text NOT NULL,
	`site_name` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `users_table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`refresh_token` text NOT NULL,
	`access_token` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `users_table_email_unique` ON `users_table` (`email`);