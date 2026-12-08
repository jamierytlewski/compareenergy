CREATE INDEX IF NOT EXISTS `ecobee_site_timestamp_idx` ON `ecobee_runtime_intervals` (`site_id`,`timestamp`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `utilityapi_site_start_idx` ON `utilityapi_intervals` (`site_id`,`start`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `utility_bill_charges_bill_id_idx` ON `utility_bill_charges` (`bill_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `utility_bills_site_start_date_idx` ON `utility_bills` (`site_id`,`start_date`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `utility_bills_user_email_idx` ON `utility_bills` (`user_email`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `user_energy_sites_email_site_idx` ON `user_energy_sites` (`user_email`,`site_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `enphase_tokens_email_updated_idx` ON `enphase_tokens` (`user_email`,`updated_at`);
