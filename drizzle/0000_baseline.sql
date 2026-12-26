CREATE TABLE `agent_lessons` (
	`id` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`failure_pattern` text NOT NULL,
	`lesson_rule` text NOT NULL,
	`status` text NOT NULL,
	`source_run_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `agent_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`role_prompt` text NOT NULL,
	`model_role` text NOT NULL,
	`token_budget` integer NOT NULL,
	`allowed_mcp_servers_json` text NOT NULL,
	`skill_ids_json` text NOT NULL,
	`prompt_version` integer NOT NULL,
	`enabled` integer NOT NULL,
	`is_system` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`action_type` text NOT NULL,
	`target_server` text NOT NULL,
	`summary` text NOT NULL,
	`payload_json` text NOT NULL,
	`requested_by_role` text NOT NULL,
	`status` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_role` text NOT NULL,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`detail_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`sender` text NOT NULL,
	`content` text NOT NULL,
	`run_id` text,
	`meta_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `provider_circuit_breakers` (
	`provider_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`consecutive_failures` integer NOT NULL,
	`last_error_class` text,
	`opened_at_ms` integer,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `provider_probe_snapshots` (
	`provider_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`http_status` integer,
	`latency_ms` integer,
	`error_class` text,
	`error_message` text,
	`checked_at` text,
	`discovered_models_json` text NOT NULL,
	`discovery_source` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `research_citations` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`citation_id` text NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`snippet` text NOT NULL,
	`published_date` text,
	FOREIGN KEY (`run_id`) REFERENCES `research_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `research_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`query` text NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`max_sub_agents` integer NOT NULL,
	`plan_json` text,
	`critique_json` text,
	`report_json` text,
	`error_message` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `research_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`query` text NOT NULL,
	`cron_expression` text NOT NULL,
	`time_zone` text NOT NULL,
	`role` text NOT NULL,
	`max_sub_agents` integer NOT NULL,
	`params_json` text,
	`enabled` integer NOT NULL,
	`last_run_at` text,
	`last_run_id` text,
	`next_run_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `research_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`step_name` text NOT NULL,
	`sub_query_id` text,
	`status` text NOT NULL,
	`payload_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `research_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `runtime_telemetry` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`role` text NOT NULL,
	`model` text,
	`provider_id` text,
	`start_tier` text NOT NULL,
	`final_tier` text,
	`attempts` integer NOT NULL,
	`fallbacks_used` integer NOT NULL,
	`latency_ms` integer NOT NULL,
	`outcome` text NOT NULL,
	`error_class` text,
	`skipped_count` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `skills` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`instructions` text NOT NULL,
	`tags_json` text NOT NULL,
	`version` integer NOT NULL,
	`enabled` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`agent_profile_id` text,
	`role` text NOT NULL,
	`platform` text NOT NULL DEFAULT 'web',
	`connection_id` text,
	`external_channel_id` text,
	`external_thread_id` text,
	`external_user_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_threads_external_thread` ON `threads` (`connection_id`,`external_thread_id`) WHERE `connection_id` IS NOT NULL AND `external_thread_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `usage_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`agent_role` text NOT NULL,
	`model` text NOT NULL,
	`estimated_input_tokens` integer NOT NULL,
	`estimated_output_tokens` integer NOT NULL,
	`estimated_cost_usd` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `prompt_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`version` integer NOT NULL,
	`role_prompt` text NOT NULL,
	`created_by_role` text NOT NULL,
	`change_note` text,
	`gate_status` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agent_profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_prompt_versions_agent_version` ON `prompt_versions` (`agent_id`,`version`);
