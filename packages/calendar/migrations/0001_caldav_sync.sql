CREATE TABLE `calendar_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`calendar_id` text NOT NULL,
	`uid` text NOT NULL,
	`dav_name` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `calendar_changes_calendar_idx` ON `calendar_changes` (`calendar_id`,`id`);--> statement-breakpoint
CREATE TABLE `calendar_sync_floor` (
	`id` text PRIMARY KEY NOT NULL,
	`change_id` integer NOT NULL
);
--> statement-breakpoint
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
