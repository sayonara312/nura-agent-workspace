CREATE TABLE IF NOT EXISTS `autopilot_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`decided_by` text,
	`source` text NOT NULL,
	`payload_json` text NOT NULL,
	`dedupe_key` text,
	`run_id` text,
	`created_at` text NOT NULL,
	`resolved_at` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `autopilot_grants` (
	`kind` text PRIMARY KEY NOT NULL,
	`granted_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `autopilot_routines` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`cron_expression` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `life_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`due_at` text,
	`all_day` integer NOT NULL,
	`amount_vnd` integer,
	`status` text NOT NULL,
	`routine_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS autopilot_actions_dedupe_key_unique ON autopilot_actions (dedupe_key);
