CREATE TABLE `calendar_booking_handles` (
	`handle` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`team_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "calendar_booking_handles_whose" CHECK(("calendar_booking_handles"."user_id" IS NULL) <> ("calendar_booking_handles"."team_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_booking_handles_user_id_unique` ON `calendar_booking_handles` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_booking_handles_team_id_unique` ON `calendar_booking_handles` (`team_id`);--> statement-breakpoint
CREATE TABLE `calendar_booking_types` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`team_id` text,
	`hosting` text,
	`host_ids` text,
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
	`calendar_id` text,
	`mailbox_id` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendar_calendars`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "calendar_booking_types_whose" CHECK(("calendar_booking_types"."user_id" IS NULL) <> ("calendar_booking_types"."team_id" IS NULL)
        AND ("calendar_booking_types"."hosting" IS NULL) = ("calendar_booking_types"."team_id" IS NULL)
        AND ("calendar_booking_types"."calendar_id" IS NULL) = ("calendar_booking_types"."hosting" IS 'any'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_booking_types_slug_idx` ON `calendar_booking_types` (`user_id`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_booking_types_team_slug_idx` ON `calendar_booking_types` (`team_id`,`slug`);--> statement-breakpoint
CREATE TABLE `calendar_bookings` (
	`id` text PRIMARY KEY NOT NULL,
	`type_id` text NOT NULL,
	`host_user_id` text NOT NULL,
	`co_host_ids` text DEFAULT '[]' NOT NULL,
	`event_id` text,
	`guest_name` text NOT NULL,
	`guest_email` text NOT NULL,
	`guest_time_zone` text,
	`notes` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`moves` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`type_id`) REFERENCES `calendar_booking_types`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`host_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_bookings_host_idx` ON `calendar_bookings` (`host_user_id`,`start_at`);--> statement-breakpoint
CREATE INDEX `calendar_bookings_type_idx` ON `calendar_bookings` (`type_id`,`start_at`);--> statement-breakpoint
CREATE INDEX `calendar_bookings_guest_idx` ON `calendar_bookings` (`guest_email`,`created_at`);--> statement-breakpoint
CREATE TABLE `calendar_calendars` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text,
	`team_id` text,
	`name` text,
	`color` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`feed_token_hash` text,
	`dav_name` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "calendar_calendars_whose" CHECK(("calendar_calendars"."owner_user_id" IS NULL) <> ("calendar_calendars"."team_id" IS NULL)
        AND ("calendar_calendars"."name" IS NULL) = ("calendar_calendars"."owner_user_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_calendars_team_id_unique` ON `calendar_calendars` (`team_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_calendars_feed_token_hash_unique` ON `calendar_calendars` (`feed_token_hash`);--> statement-breakpoint
CREATE INDEX `calendar_calendars_owner_idx` ON `calendar_calendars` (`owner_user_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_calendars_dav_name_idx` ON `calendar_calendars` (`owner_user_id`,`dav_name`);--> statement-breakpoint
CREATE TABLE `calendar_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`dav_name` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `calendar_changes_calendar_idx` ON `calendar_changes` (`calendar_id`,`id`);--> statement-breakpoint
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
	`removed` text DEFAULT '[]' NOT NULL,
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
CREATE TABLE `calendar_hidden` (
	`user_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	PRIMARY KEY(`user_id`, `calendar_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`calendar_id`) REFERENCES `calendar_calendars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_hidden_calendar_idx` ON `calendar_hidden` (`calendar_id`);--> statement-breakpoint
CREATE TABLE `calendar_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`message_id` text NOT NULL,
	`method` text NOT NULL,
	`uid` text NOT NULL,
	`recurrence_id` integer DEFAULT 0 NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`event` text NOT NULL,
	`overrides` text DEFAULT '[]' NOT NULL,
	`from_address` text,
	`verified` integer DEFAULT false NOT NULL,
	`applied` integer DEFAULT false NOT NULL,
	`answer` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_invitations_message_idx` ON `calendar_invitations` (`mailbox_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `calendar_invitations_uid_idx` ON `calendar_invitations` (`mailbox_id`,`uid`);--> statement-breakpoint
CREATE TABLE `calendar_mail_events` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`message_id` text NOT NULL,
	`title` text NOT NULL,
	`start` text NOT NULL,
	`end` text,
	`time_zone` text,
	`location` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`source` text NOT NULL,
	`model` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_mail_events_message_idx` ON `calendar_mail_events` (`mailbox_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `calendar_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`time_zone` text DEFAULT 'UTC' NOT NULL,
	`time_zone_set` integer DEFAULT false NOT NULL,
	`week_start` text DEFAULT 'monday' NOT NULL,
	`default_calendar_id` text,
	`booking_secret` text,
	`booking_started` integer DEFAULT false NOT NULL,
	`mail_events` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `calendar_reminder_state` (
	`id` text PRIMARY KEY NOT NULL,
	`sent_until` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `calendar_removals` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`uid` text NOT NULL,
	`rows` text NOT NULL,
	`due_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_removals_uid_idx` ON `calendar_removals` (`user_id`,`uid`);--> statement-breakpoint
CREATE INDEX `calendar_removals_due_idx` ON `calendar_removals` (`due_at`);--> statement-breakpoint
CREATE TABLE `calendar_sync_floor` (
	`id` text PRIMARY KEY NOT NULL,
	`change_id` integer NOT NULL
);
--> statement-breakpoint
-- Written by hand, as Drizzle has no triggers: every change to an event is recorded (calendar_changes in worker/schema.ts).
CREATE TRIGGER `calendar_events_inserted` AFTER INSERT ON `calendar_events` BEGIN
	INSERT INTO `calendar_changes` (`calendar_id`, `uid`, `dav_name`, `at`) VALUES (NEW.`calendar_id`, NEW.`uid`, NEW.`dav_name`, unixepoch() * 1000);
END;
--> statement-breakpoint
CREATE TRIGGER `calendar_events_updated` AFTER UPDATE ON `calendar_events` BEGIN
	INSERT INTO `calendar_changes` (`calendar_id`, `uid`, `dav_name`, `at`) SELECT OLD.`calendar_id`, OLD.`uid`, OLD.`dav_name`, unixepoch() * 1000 WHERE OLD.`calendar_id` <> NEW.`calendar_id` OR OLD.`uid` <> NEW.`uid`;
	INSERT INTO `calendar_changes` (`calendar_id`, `uid`, `dav_name`, `at`) VALUES (NEW.`calendar_id`, NEW.`uid`, NEW.`dav_name`, unixepoch() * 1000);
END;
--> statement-breakpoint
CREATE TRIGGER `calendar_events_deleted` AFTER DELETE ON `calendar_events` BEGIN
	INSERT INTO `calendar_changes` (`calendar_id`, `uid`, `dav_name`, `at`) VALUES (OLD.`calendar_id`, OLD.`uid`, OLD.`dav_name`, unixepoch() * 1000);
END;
