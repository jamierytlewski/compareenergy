CREATE TABLE IF NOT EXISTS `system_financial_settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`user_email` text,
	`net_system_cost` real,
	`install_date` text,
	`notes` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `system_financial_settings_site_id_unique` ON `system_financial_settings` (`site_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `utility_bill_charges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bill_id` integer NOT NULL,
	`charge_category` text NOT NULL,
	`charge_name` text NOT NULL,
	`start_date` text,
	`end_date` text,
	`start_time` text,
	`end_time` text,
	`is_all_day` integer DEFAULT 1 NOT NULL,
	`days_of_week` text DEFAULT 'all' NOT NULL,
	`rate` real,
	`fixed_amount` real,
	`billed_kwh` real,
	`billed_amount` real,
	`is_credit` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`bill_id`) REFERENCES `utility_bills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `utility_bills` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` text NOT NULL,
	`user_email` text,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`season` text NOT NULL,
	`meter_number` text,
	`interval_usage_kwh` real,
	`generated_usage_kwh` real,
	`total_electric_billed` real,
	`generation_credit_applied` real,
	`carry_forward_credit` real,
	`calculated_avoided_cost` real,
	`calculated_export_credit` real,
	`calculated_net_savings` real,
	`counterfactual_bill` real,
	`pdf_filename` text,
	`raw_extracted_json` text,
	`created_at` text NOT NULL
);
