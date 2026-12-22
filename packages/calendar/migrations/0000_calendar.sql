CREATE TABLE `calendar_booking_types` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`duration` integer NOT NULL,
	`interval` integer NOT NULL,
	`buffer_before` integer DEFAULT 0 NOT NULL,
	`buffer_after` integer DEFAULT 0 NOT NULL,
	`notice` integer DEFAULT 0 NOT NULL,
	`horizon` integer DEFAULT 60 NOT NULL,
	`daily_cap` integer,
	`weekly` text NOT NULL,
	`overrides` text DEFAULT '{}' NOT NULL,
	`time_zone` text NOT NULL,
	`calendar_id` text NOT NULL,
	`mailbox_id` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendar_calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_booking_types_slug_idx` ON `calendar_booking_types` (`user_id`,`slug`);--> statement-breakpoint
CREATE TABLE `calendar_bookings` (
	`id` text PRIMARY KEY NOT NULL,
	`type_id` text NOT NULL,
	`host_user_id` text NOT NULL,
	`event_id` text,
	`guest_name` text NOT NULL,
	`guest_email` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`type_id`) REFERENCES `calendar_booking_types`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`host_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_bookings_host_idx` ON `calendar_bookings` (`host_user_id`,`start_at`);--> statement-breakpoint
CREATE TABLE `calendar_calendars` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`feed_token_hash` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_calendars_feed_token_hash_unique` ON `calendar_calendars` (`feed_token_hash`);--> statement-breakpoint
CREATE INDEX `calendar_calendars_owner_idx` ON `calendar_calendars` (`owner_user_id`,`position`);--> statement-breakpoint
CREATE TABLE `calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`recurrence_id` integer DEFAULT 0 NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`all_day` integer DEFAULT false NOT NULL,
	`time_zone` text NOT NULL,
	`rrule` text,
	`exdates` text DEFAULT '[]' NOT NULL,
	`last_end_at` integer,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`busy` integer DEFAULT true NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`reminders` text DEFAULT '[]' NOT NULL,
	`organizer` text,
	`attendees` text DEFAULT '[]' NOT NULL,
	`reply_mailbox_id` text,
	`reply_address` text,
	`dav_name` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendar_calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_events_uid_idx` ON `calendar_events` (`calendar_id`,`uid`,`recurrence_id`);--> statement-breakpoint
CREATE INDEX `calendar_events_range_idx` ON `calendar_events` (`calendar_id`,`start_at`);--> statement-breakpoint
CREATE TABLE `calendar_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`message_id` text NOT NULL,
	`method` text NOT NULL,
	`uid` text NOT NULL,
	`recurrence_id` integer DEFAULT 0 NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`event` text NOT NULL,
	`from_address` text,
	`verified` integer DEFAULT false NOT NULL,
	`applied` integer DEFAULT false NOT NULL,
	`answer` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_invitations_message_idx` ON `calendar_invitations` (`mailbox_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `calendar_invitations_uid_idx` ON `calendar_invitations` (`mailbox_id`,`uid`);--> statement-breakpoint
CREATE TABLE `calendar_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`time_zone` text DEFAULT 'UTC' NOT NULL,
	`time_zone_set` integer DEFAULT false NOT NULL,
	`week_start` text DEFAULT 'monday' NOT NULL,
	`default_calendar_id` text,
	`handle` text,
	`booking_secret` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_preferences_handle_unique` ON `calendar_preferences` (`handle`);--> statement-breakpoint
CREATE TABLE `calendar_reminder_state` (
	`id` text PRIMARY KEY NOT NULL,
	`sent_until` integer NOT NULL
);
