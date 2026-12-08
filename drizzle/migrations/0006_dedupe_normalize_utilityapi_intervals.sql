CREATE TABLE `utilityapi_intervals_dedup` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`meter_uid` text NOT NULL,
	`site_id` text,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`fwd_kwh` real,
	`rev_kwh` real,
	`net_kwh` real,
	`created_at` text NOT NULL
);--> statement-breakpoint
INSERT INTO `utilityapi_intervals_dedup` (
	`meter_uid`,
	`site_id`,
	`start`,
	`end`,
	`fwd_kwh`,
	`rev_kwh`,
	`net_kwh`,
	`created_at`
)
WITH normalized AS (
	SELECT
		id,
		meter_uid,
		site_id,
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', start), start) AS norm_start,
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', end), end) AS norm_end,
		fwd_kwh,
		CASE WHEN rev_kwh IS NOT NULL THEN ABS(rev_kwh) ELSE NULL END AS norm_rev,
		net_kwh,
		created_at
	FROM `utilityapi_intervals`
),
ranked AS (
	SELECT
		meter_uid,
		MAX(site_id) OVER (PARTITION BY meter_uid, norm_start) AS merged_site_id,
		norm_start,
		norm_end,
		fwd_kwh,
		norm_rev,
		CASE
			WHEN fwd_kwh IS NOT NULL AND norm_rev IS NOT NULL THEN ROUND(fwd_kwh - norm_rev, 6)
			WHEN fwd_kwh IS NOT NULL AND norm_rev IS NULL THEN COALESCE(net_kwh, fwd_kwh)
			WHEN fwd_kwh IS NULL AND norm_rev IS NOT NULL THEN COALESCE(net_kwh, -norm_rev)
			ELSE net_kwh
		END AS norm_net,
		created_at,
		ROW_NUMBER() OVER (
			PARTITION BY meter_uid, norm_start
			ORDER BY
				CASE WHEN site_id IS NOT NULL THEN 0 ELSE 1 END,
				CASE WHEN fwd_kwh IS NOT NULL AND norm_rev IS NOT NULL THEN 0 ELSE 1 END,
				COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', created_at), created_at) DESC,
				id DESC
		) AS rn
	FROM normalized
)
SELECT
	meter_uid,
	merged_site_id,
	norm_start,
	norm_end,
	fwd_kwh,
	norm_rev,
	norm_net,
	created_at
FROM ranked
WHERE rn = 1;--> statement-breakpoint
DROP TABLE `utilityapi_intervals`;--> statement-breakpoint
ALTER TABLE `utilityapi_intervals_dedup` RENAME TO `utilityapi_intervals`;--> statement-breakpoint
CREATE UNIQUE INDEX `utilityapi_meter_start_unique` ON `utilityapi_intervals` (`meter_uid`,`start`);--> statement-breakpoint
CREATE INDEX `utilityapi_site_start_idx` ON `utilityapi_intervals` (`site_id`,`start`);
