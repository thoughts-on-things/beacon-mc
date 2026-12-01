CREATE TABLE `console_log` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`source` text NOT NULL,
	`level` text DEFAULT 'info' NOT NULL,
	`actor_user_id` text,
	`actor_name` text,
	`message` text NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `console_log_ts_idx` ON `console_log` (`ts`);--> statement-breakpoint
ALTER TABLE `user_profile` ADD `mc_op_opt_out` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `user_profile` ADD `mc_op_sync_status` text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE `user_profile` ADD `mc_op_sync_checked_at` integer;