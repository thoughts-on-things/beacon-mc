CREATE TABLE `app_session` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_session_token_hash_unique` ON `app_session` (`token_hash`);--> statement-breakpoint
CREATE INDEX `app_session_user_id_idx` ON `app_session` (`user_id`);--> statement-breakpoint
CREATE INDEX `app_session_expires_at_idx` ON `app_session` (`expires_at`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_events` (
	`id` text PRIMARY KEY NOT NULL,
	`ts` integer NOT NULL,
	`kind` text NOT NULL,
	`mc_username` text,
	`mc_username_lower` text,
	`mc_uuid` text,
	`world` text,
	`pos_x` real,
	`pos_y` real,
	`pos_z` real,
	`payload_json` text,
	`dedupe_key` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activity_events_dedupe_key_unique` ON `activity_events` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `activity_events_ts_idx` ON `activity_events` (`ts`);--> statement-breakpoint
CREATE INDEX `activity_events_kind_idx` ON `activity_events` (`kind`);--> statement-breakpoint
CREATE INDEX `activity_events_mc_username_lower_idx` ON `activity_events` (`mc_username_lower`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`ts` integer NOT NULL,
	`actor_user_id` text,
	`verb` text NOT NULL,
	`args_json` text,
	`result_status` text NOT NULL,
	`result_summary` text,
	`request_id` text,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_log_ts_idx` ON `audit_log` (`ts`);--> statement-breakpoint
CREATE TABLE `chat_ingest_cursor` (
	`id` text PRIMARY KEY NOT NULL,
	`file_path` text NOT NULL,
	`inode` integer,
	`byte_offset` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `chat_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`source` text NOT NULL,
	`body` text NOT NULL,
	`author_display_name` text NOT NULL,
	`author_user_id` text,
	`author_mc_username` text,
	`deleted_at` integer,
	`deleted_by_user_id` text,
	`meta_json` text,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`deleted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `chat_messages_created_at_idx` ON `chat_messages` (`created_at`);--> statement-breakpoint
CREATE INDEX `chat_messages_source_idx` ON `chat_messages` (`source`);--> statement-breakpoint
CREATE INDEX `chat_messages_author_user_id_idx` ON `chat_messages` (`author_user_id`);--> statement-breakpoint
CREATE TABLE `daily_summaries` (
	`date` text NOT NULL,
	`scope` text NOT NULL,
	`payload_json` text NOT NULL,
	`generated_at` integer NOT NULL,
	PRIMARY KEY(`date`, `scope`)
);
--> statement-breakpoint
CREATE INDEX `daily_summaries_date_idx` ON `daily_summaries` (`date`);--> statement-breakpoint
CREATE TABLE `invite_links` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`label` text,
	`max_uses` integer DEFAULT 1 NOT NULL,
	`use_count` integer DEFAULT 0 NOT NULL,
	`expires_at` integer,
	`created_by_user_id` text NOT NULL,
	`approval_mode` text DEFAULT 'manual' NOT NULL,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_links_token_hash_unique` ON `invite_links` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invite_links_expires_at_idx` ON `invite_links` (`expires_at`);--> statement-breakpoint
CREATE TABLE `invite_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`invite_link_id` text NOT NULL,
	`user_id` text,
	`used_at` integer NOT NULL,
	FOREIGN KEY (`invite_link_id`) REFERENCES `invite_links`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `invite_uses_invite_link_id_idx` ON `invite_uses` (`invite_link_id`);--> statement-breakpoint
CREATE TABLE `mc_player_presence` (
	`mc_username_lower` text PRIMARY KEY NOT NULL,
	`mc_username` text NOT NULL,
	`mc_uuid` text,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`online` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mc_player_presence_last_seen_idx` ON `mc_player_presence` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX `mc_player_presence_online_idx` ON `mc_player_presence` (`online`);--> statement-breakpoint
CREATE TABLE `mc_player_stats` (
	`mc_uuid` text PRIMARY KEY NOT NULL,
	`mc_username_lower` text,
	`play_time_ticks` integer DEFAULT 0 NOT NULL,
	`deaths` integer DEFAULT 0 NOT NULL,
	`mob_kills` integer DEFAULT 0 NOT NULL,
	`distance_cm` integer DEFAULT 0 NOT NULL,
	`blocks_mined` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mc_player_stats_username_lower_idx` ON `mc_player_stats` (`mc_username_lower`);--> statement-breakpoint
CREATE TABLE `operation_log_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`operation_id` text NOT NULL,
	`seq` integer NOT NULL,
	`ts` integer NOT NULL,
	`level` text NOT NULL,
	`message` text NOT NULL,
	`phase` text,
	FOREIGN KEY (`operation_id`) REFERENCES `operations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `operation_log_entries_op_seq_unique` ON `operation_log_entries` (`operation_id`,`seq`);--> statement-breakpoint
CREATE INDEX `operation_log_entries_operation_id_idx` ON `operation_log_entries` (`operation_id`);--> statement-breakpoint
CREATE TABLE `operations` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`phase` text,
	`progress` real,
	`requested_by_user_id` text,
	`request_id` text,
	`args_json` text,
	`result_json` text,
	`error_message` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`ended_at` integer,
	FOREIGN KEY (`requested_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `operations_status_idx` ON `operations` (`status`);--> statement-breakpoint
CREATE INDEX `operations_kind_idx` ON `operations` (`kind`);--> statement-breakpoint
CREATE INDEX `operations_created_at_idx` ON `operations` (`created_at`);--> statement-breakpoint
CREATE TABLE `scheduled_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`last_run_at` integer,
	`last_status` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text DEFAULT '{}' NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_profile` (
	`user_id` text PRIMARY KEY NOT NULL,
	`role` text DEFAULT 'player' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`mc_username` text,
	`mc_uuid` text,
	`atlas_subject` text,
	`verified_at` integer,
	`mc_sync_status` text DEFAULT 'pending' NOT NULL,
	`mc_sync_detail` text,
	`mc_sync_checked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_profile_mc_uuid_unique` ON `user_profile` (`mc_uuid`);--> statement-breakpoint
CREATE TABLE `waypoints` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`map_id` text NOT NULL,
	`x` integer NOT NULL,
	`y` integer NOT NULL,
	`z` integer NOT NULL,
	`icon` text DEFAULT 'pin' NOT NULL,
	`visibility` text DEFAULT 'public' NOT NULL,
	`created_by_user_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `waypoints_map_id_idx` ON `waypoints` (`map_id`);--> statement-breakpoint
CREATE INDEX `waypoints_created_by_idx` ON `waypoints` (`created_by_user_id`);