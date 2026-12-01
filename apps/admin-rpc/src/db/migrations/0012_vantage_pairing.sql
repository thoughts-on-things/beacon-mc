CREATE TABLE `map_client_pairing_code` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `map_client_pairing_code_user_idx` ON `map_client_pairing_code` (`user_id`);--> statement-breakpoint
CREATE INDEX `map_client_pairing_code_expires_idx` ON `map_client_pairing_code` (`expires_at`);--> statement-breakpoint
ALTER TABLE `map_client_token` ADD `client_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `map_client_token_user_client_unique` ON `map_client_token` (`user_id`,`client_id`);