CREATE TABLE `mc_player_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`mc_username` text NOT NULL,
	`mc_username_lower` text NOT NULL,
	`ip` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`seen_count` integer DEFAULT 1 NOT NULL,
	`last_event` text DEFAULT 'login' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mc_player_connection_user_ip_unique` ON `mc_player_connection` (`mc_username_lower`,`ip`);--> statement-breakpoint
CREATE INDEX `mc_player_connection_last_seen_idx` ON `mc_player_connection` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX `mc_player_connection_ip_idx` ON `mc_player_connection` (`ip`);