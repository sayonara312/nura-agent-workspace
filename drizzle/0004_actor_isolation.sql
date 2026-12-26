ALTER TABLE `threads` ADD COLUMN `owner_user_id` text;
--> statement-breakpoint
ALTER TABLE `threads` ADD COLUMN `team_id` text;
--> statement-breakpoint
ALTER TABLE `threads` ADD COLUMN `visibility` text DEFAULT 'private' NOT NULL;
--> statement-breakpoint
ALTER TABLE `research_runs` ADD COLUMN `owner_user_id` text;
--> statement-breakpoint
ALTER TABLE `research_runs` ADD COLUMN `role` text DEFAULT 'viewer' NOT NULL;
--> statement-breakpoint
ALTER TABLE `research_runs` ADD COLUMN `visibility` text DEFAULT 'private' NOT NULL;
