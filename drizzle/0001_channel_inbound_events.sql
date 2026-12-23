CREATE TABLE IF NOT EXISTS `channel_inbound_events` (
	`connection_id` text NOT NULL,
	`external_event_id` text NOT NULL,
	`expires_at_ms` integer NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`connection_id`, `external_event_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_channel_inbound_events_expires_at` ON `channel_inbound_events` (`expires_at_ms`);
