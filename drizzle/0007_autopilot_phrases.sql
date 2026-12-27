CREATE TABLE `autopilot_phrases` (
	`id` text PRIMARY KEY NOT NULL,
	`pattern` text NOT NULL,
	`meaning` text NOT NULL,
	`uses` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autopilot_phrases_pattern_unique` ON `autopilot_phrases` (`pattern`);
