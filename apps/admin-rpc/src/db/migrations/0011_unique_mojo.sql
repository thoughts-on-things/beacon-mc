CREATE TABLE `map_client_token` (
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
CREATE UNIQUE INDEX `map_client_token_token_hash_unique` ON `map_client_token` (`token_hash`);--> statement-breakpoint
CREATE INDEX `map_client_token_user_id_idx` ON `map_client_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `map_client_token_expires_at_idx` ON `map_client_token` (`expires_at`);