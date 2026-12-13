ALTER TABLE `profile` ADD COLUMN `last_export_at` integer;
--> statement-breakpoint
CREATE TABLE `drive_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`processed_at` integer
);
