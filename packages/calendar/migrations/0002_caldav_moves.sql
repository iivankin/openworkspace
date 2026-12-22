CREATE TABLE `calendar_removals` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`uid` text NOT NULL,
	`rows` text NOT NULL,
	`due_at` integer NOT NULL,
	`claimed_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_removals_uid_idx` ON `calendar_removals` (`user_id`,`uid`);--> statement-breakpoint
CREATE INDEX `calendar_removals_due_idx` ON `calendar_removals` (`due_at`);--> statement-breakpoint
ALTER TABLE `calendar_bookings` ADD `moves` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `calendar_bookings_guest_idx` ON `calendar_bookings` (`host_user_id`,`guest_email`,`created_at`);--> statement-breakpoint
ALTER TABLE `calendar_calendars` ADD `dav_name` text;--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_calendars_dav_name_idx` ON `calendar_calendars` (`owner_user_id`,`dav_name`);--> statement-breakpoint
ALTER TABLE `calendar_invitations` ADD `overrides` text DEFAULT '[]' NOT NULL;