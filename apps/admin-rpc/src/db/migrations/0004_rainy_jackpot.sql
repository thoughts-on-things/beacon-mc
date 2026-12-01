CREATE TABLE `loadouts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`world_name` text NOT NULL,
	`env_json` text DEFAULT '{}' NOT NULL,
	`mods_env` text DEFAULT '' NOT NULL,
	`client_mods_json` text DEFAULT '[]' NOT NULL,
	`client_loader_version` text DEFAULT '' NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	`client_pack_name` text,
	`client_pack_summary` text,
	`client_pack_hash` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by_user_id` text
);
--> statement-breakpoint
CREATE INDEX `loadouts_created_at_idx` ON `loadouts` (`created_at`);--> statement-breakpoint
CREATE TABLE `worlds` (
	`name` text PRIMARY KEY NOT NULL,
	`seed` text,
	`level_type` text DEFAULT 'minecraft:normal' NOT NULL,
	`hardcore` integer DEFAULT false NOT NULL,
	`generate_structures` integer DEFAULT true NOT NULL,
	`generator_settings` text DEFAULT '' NOT NULL,
	`staged_at` integer,
	`generated_at` integer,
	`last_version` text,
	`description` text,
	`fields_json` text DEFAULT '[]' NOT NULL,
	`created_at` integer,
	`created_by_user_id` text
);
