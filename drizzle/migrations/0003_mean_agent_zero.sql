CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`last_used_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `api_tokens_user_id_idx` ON `api_tokens` (`user_id`);--> statement-breakpoint
CREATE TABLE `ecobee_runtime_intervals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`thermostat_id` text NOT NULL,
	`site_id` text,
	`timestamp` text NOT NULL,
	`comp_cool_1_sec` integer DEFAULT 0 NOT NULL,
	`comp_cool_2_sec` integer DEFAULT 0 NOT NULL,
	`comp_heat_1_sec` integer DEFAULT 0 NOT NULL,
	`comp_heat_2_sec` integer DEFAULT 0 NOT NULL,
	`aux_heat_1_sec` integer DEFAULT 0 NOT NULL,
	`fan_sec` integer DEFAULT 0 NOT NULL,
	`outdoor_temp_f` real,
	`indoor_temp_f` real,
	`estimated_kwh` real
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ecobee_thermostat_timestamp_unique` ON `ecobee_runtime_intervals` (`thermostat_id`,`timestamp`);--> statement-breakpoint
CREATE TABLE `hvac_equipment_profiles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`cool_stage1_kw` real DEFAULT 3.5 NOT NULL,
	`cool_stage2_kw` real DEFAULT 4.5 NOT NULL,
	`heat_stage1_kw` real DEFAULT 3 NOT NULL,
	`heat_stage2_kw` real DEFAULT 4 NOT NULL,
	`aux_is_gas` integer DEFAULT 1 NOT NULL,
	`aux_electric_kw` real DEFAULT 0 NOT NULL,
	`fan_kw` real DEFAULT 0.4 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hvac_equipment_profiles_site_id_unique` ON `hvac_equipment_profiles` (`site_id`);--> statement-breakpoint
CREATE TABLE `provider_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`site_id` text,
	`provider` text NOT NULL,
	`external_account_id` text,
	`access_token` text NOT NULL,
	`refresh_token` text,
	`expires_at` integer,
	`last_sync_at` text,
	`metadata_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `provider_conn_user_provider_idx` ON `provider_connections` (`user_id`,`provider`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_conn_user_site_provider_unique` ON `provider_connections` (`user_id`,`site_id`,`provider`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE TABLE `sites` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`timezone` text DEFAULT 'America/Detroit' NOT NULL,
	`utility_name` text,
	`tesla_site_id` text,
	`enphase_system_id` text,
	`utilityapi_meter_uid` text,
	`ecobee_thermostat_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sites_user_id_idx` ON `sites` (`user_id`);--> statement-breakpoint
CREATE TABLE `trmnl_devices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`uuid` text,
	`user_id` text,
	`user_email` text,
	`site_id` text,
	`trmnl_access_token` text,
	`access_token` text,
	`refresh_token` text,
	`energy_site_id` text,
	`view_mode` text DEFAULT 'powerwall' NOT NULL,
	`instance_label` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trmnl_devices_uuid_unique` ON `trmnl_devices` (`uuid`);--> statement-breakpoint
CREATE UNIQUE INDEX `trmnl_devices_trmnl_access_token_unique` ON `trmnl_devices` (`trmnl_access_token`);--> statement-breakpoint
CREATE INDEX `trmnl_devices_user_id_idx` ON `trmnl_devices` (`user_id`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `utilityapi_intervals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`meter_uid` text NOT NULL,
	`site_id` text,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`fwd_kwh` real,
	`rev_kwh` real,
	`net_kwh` real,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `utilityapi_meter_start_unique` ON `utilityapi_intervals` (`meter_uid`,`start`);--> statement-breakpoint
CREATE TABLE `utilityapi_webhooks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`payload_json` text NOT NULL,
	`received_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
ALTER TABLE `utility_bills` ADD `r2_object_key` text;--> statement-breakpoint
ALTER TABLE `utility_bills` ADD `parser_used` text;