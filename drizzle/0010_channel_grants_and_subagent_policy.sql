ALTER TABLE `agent_profiles` ADD COLUMN `allowed_tools_json` text DEFAULT '["*"]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_profiles` ADD COLUMN `allow_dynamic_sub_agents` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `agent_profiles` ADD COLUMN `max_sub_agents` integer DEFAULT 5 NOT NULL;
--> statement-breakpoint
CREATE TABLE `channel_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`platform` text NOT NULL,
	`connection_id` text,
	`scope_label` text DEFAULT '' NOT NULL,
	`user_id` text,
	`team_id` text,
	`default_role` text DEFAULT 'viewer' NOT NULL,
	`allowed_agents_json` text NOT NULL,
	`allowed_mcp_servers_json` text NOT NULL,
	`allowed_tools_json` text NOT NULL,
	`allowed_skills_json` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_channel_grants_platform_conn` ON `channel_grants` (`platform`,`connection_id`);
