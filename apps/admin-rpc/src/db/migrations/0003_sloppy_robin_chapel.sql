CREATE TABLE `loadout_handoffs` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`loadout_id` text NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `loadout_handoffs_token_hash_unique` ON `loadout_handoffs` (`token_hash`);--> statement-breakpoint
CREATE INDEX `loadout_handoffs_loadout_id_idx` ON `loadout_handoffs` (`loadout_id`);--> statement-breakpoint
CREATE INDEX `loadout_handoffs_expires_at_idx` ON `loadout_handoffs` (`expires_at`);--> statement-breakpoint
CREATE INDEX `loadout_handoffs_user_id_idx` ON `loadout_handoffs` (`user_id`);