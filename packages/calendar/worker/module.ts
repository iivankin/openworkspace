import type { WorkspaceModule, AppEnv } from "@open-workspace/core/module";
import { createDb } from "@open-workspace/core/module";
import { Hono } from "hono";

import {
  CALDAV_PATH,
  CALENDAR_MODULE,
  calendarOauthScopes,
  calendarPermissions,
  REMINDER_CRON,
  calendarWebhookEvents,
} from "../shared/module.ts";
import { calendarHttpApi } from "./api.ts";
import { calendarBackup } from "./backup.ts";
import { bookingHostRoutes, bookingRoutes } from "./booking-pages.ts";
import { bookingHost } from "./booking-types.ts";
import { pruneBookings } from "./booking.ts";
import { calendarBootstrap } from "./bootstrap.ts";
import { caldavRoutes } from "./caldav.ts";
import { seedCalendarDemo } from "./demo.ts";
import { feedRoutes, stopFeedsOf } from "./feeds.ts";
import { receivedMail } from "./inbound.ts";
import { findMailEvent, pruneMailEvents } from "./mail-events.ts";
import { profileRoutes } from "./profile.ts";
import { sendReminders } from "./reminders.ts";
import { sendDueRemovals } from "./removals.ts";
import { pruneChanges } from "./sync.ts";

/** The calendar's Worker part: `Calendar()` points the generated Worker entry at this factory (../index.ts). */
export function calendar() {
  return {
    name: CALENDAR_MODULE,
    httpApi: calendarHttpApi,
    // What Home and the calendar show first, in the app's first answer.
    bootstrap: calendarBootstrap,
    oauthScopes: calendarOauthScopes,
    permissions: calendarPermissions,
    webhookEvents: calendarWebhookEvents,
    // The booking pages, subscription feeds, CalDAV and the profiles that
    // set it up, outside /api.
    routes: new Hono<AppEnv>()
      .route("/", bookingRoutes)
      .route("/", feedRoutes)
      .route("/", caldavRoutes)
      .route("/", profileRoutes),
    // Booking pages on a hostname of their own (`Calendar({ bookingHostname })`).
    host: { name: bookingHost, routes: bookingHostRoutes },
    // Calendar apps get tokens for CalDAV alone (caldav.ts checks them), or
    // sign in with an app password: Apple Calendar knows no other way.
    protectedResources: [
      {
        path: CALDAV_PATH,
        name: "Calendar (CalDAV)",
        appPasswords: true,
      },
    ],
    on: {
      // Invitations, replies and cancellations mail brings, and the
      // appointments plain mail names (mail-events.ts).
      "email.received": async (env, event) => {
        await Promise.all([
          receivedMail(env, event),
          findMailEvent(env, event),
        ]);
      },
    },
    scheduled: async (controller, env) => {
      // Every minute, reminders and the notices of CalDAV deletes; on
      // core's hourly run, old CalDAV changes, bookings and appointments
      // read from mail go.
      await (controller.cron === REMINDER_CRON
        ? Promise.all([
            sendReminders(env, controller.scheduledTime),
            sendDueRemovals(env, controller.scheduledTime),
          ])
        : Promise.all([
            pruneChanges(env),
            pruneBookings(env),
            pruneMailEvents(env),
          ]));
    },
    mcpTools: () =>
      import("./mcp.ts").then((tools) => tools.registerCalendarTools),
    // Each person's calendars, events and booking pages in the daily backup.
    backup: calendarBackup,
    hooks: {
      sessionsRevoked: stopFeedsOf,
      seedDemo: (env, { userId }) =>
        seedCalendarDemo(env, createDb(env.DB), userId),
    },
  } satisfies WorkspaceModule;
}
