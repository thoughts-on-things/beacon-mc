CREATE TABLE `launcher_session` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`label` text,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `launcher_session_token_hash_unique` ON `launcher_session` (`token_hash`);--> statement-breakpoint
CREATE INDEX `launcher_session_user_id_idx` ON `launcher_session` (`user_id`);--> statement-breakpoint
CREATE INDEX `launcher_session_expires_at_idx` ON `launcher_session` (`expires_at`);