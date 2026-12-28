ALTER TABLE `life_items` ADD COLUMN `done_at` text;
--> statement-breakpoint
ALTER TABLE `life_items` ADD COLUMN `postponed_count` integer DEFAULT 0 NOT NULL;
