CREATE TABLE `enphase_interval_sync` (
	`system_id` text PRIMARY KEY NOT NULL,
	`last_sync_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `enphase_production_intervals` (
	`system_id` text NOT NULL,
	`end_at` integer NOT NULL,
	`production_wh` real NOT NULL,
	`devices_reporting` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enphase_production_interval_unique` ON `enphase_production_intervals` (`system_id`,`end_at`);