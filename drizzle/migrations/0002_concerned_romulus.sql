CREATE TABLE IF NOT EXISTS `enphase_energy_table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`system_id` text NOT NULL,
	`date` text NOT NULL,
	`production_wh` real NOT NULL,
	`micro_production_wh` real,
	`meter_production_wh` real,
	`last_report_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `enphase_system_date_unique` ON `enphase_energy_table` (`system_id`,`date`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `enphase_tokens` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_email` text,
	`system_id` text,
	`system_name` text,
	`access_token` text NOT NULL,
	`refresh_token` text NOT NULL,
	`expires_at` integer,
	`last_sync_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
