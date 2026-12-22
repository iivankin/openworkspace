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
ALTER TABLE `calendar_preferences` ADD `mail_events` integer DEFAULT true NOT NULL;