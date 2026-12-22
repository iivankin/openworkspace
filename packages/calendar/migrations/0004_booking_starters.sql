ALTER TABLE `calendar_preferences` ADD `booking_started` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Who set up booking pages already gets no starters.
UPDATE `calendar_preferences` SET `booking_started` = true WHERE `handle` IS NOT NULL OR `user_id` IN (SELECT `user_id` FROM `calendar_booking_types`);
