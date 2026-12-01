CREATE TABLE `server_metric_rollups` (
	`bucket_ts` integer PRIMARY KEY NOT NULL,
	`tps1` real,
	`tps5` real,
	`tps15` real,
	`mspt_avg` real,
	`mspt_min` real,
	`mspt_max` real,
	`cpu_percent` real,
	`mem_used_bytes` integer,
	`mem_limit_bytes` integer,
	`net_rx_bytes_per_sec` integer,
	`net_tx_bytes_per_sec` integer,
	`players_online` integer,
	`players_max` integer,
	`ping_ms` integer,
	`sample_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `server_metric_samples` (
	`ts` integer PRIMARY KEY NOT NULL,
	`tps1` real,
	`tps5` real,
	`tps15` real,
	`mspt_avg` real,
	`mspt_min` real,
	`mspt_max` real,
	`cpu_percent` real,
	`mem_used_bytes` integer,
	`mem_limit_bytes` integer,
	`net_rx_bytes_per_sec` integer,
	`net_tx_bytes_per_sec` integer,
	`players_online` integer,
	`players_max` integer,
	`ping_ms` integer
);
