CREATE TABLE `user_energy_sites` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_email` text NOT NULL,
	`site_id` text NOT NULL,
	`site_name` text
);
--> statement-breakpoint
ALTER TABLE `tesla_energy_table` ADD `site_id` text NOT NULL;