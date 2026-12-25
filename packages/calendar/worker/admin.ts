import { createDb } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { and, eq, gt, inArray, sql } from "drizzle-orm";

import { cancelBooking } from "./booking.ts";
import {
  bookingHandles,
  bookings,
  bookingTypes,
  calendars,
  changes,
  events,
  hiddenCalendars,
  preferences,
  removals,
  syncFloor,
} from "./schema.ts";
import { hostedBy } from "./store.ts";

/** What a person has in the calendar, for their page in Administration; null for one who never opened it. */
export async function calendarPerson(
  db: Database,
  userId: string,
  now = Date.now()
) {
  // The id itself, not `preferences.userId`: without a join Drizzle leaves
  // out a selected column's table, and it would be the subquery's own.
  const own = (table: string, column: string) =>
    sql<number>`(SELECT count(*) FROM ${sql.raw(table)} WHERE ${sql.raw(column)} = ${userId})`;

  const [row] = await db
    .select({
      calendars: own("calendar_calendars", "owner_user_id"),
      events: sql<number>`(SELECT count(*) FROM calendar_events WHERE calendar_id IN (SELECT id FROM calendar_calendars WHERE owner_user_id = ${userId}))`,
      bookingTypes: own("calendar_booking_types", "user_id"),
      upcomingBookings: sql<number>`(SELECT count(*) FROM calendar_bookings WHERE ${hostedBy([userId])} AND status = 'confirmed' AND start_at > ${now})`,
    })
    .from(preferences)
    .where(eq(preferences.userId, userId));

  return row ?? null;
}

/**
 * Deletes a person's calendar data: their own calendars and events,
 * booking pages and bookings, and their booking link. What they added to a
 * team's calendar is the team's and stays. Guests with a booking still to
 * come, also of a team's page they host, hear it's cancelled first.
 * Opening the calendar again starts them afresh. The number of bookings
 * cancelled.
 */
export async function eraseCalendarData(env: Env, userId: string) {
  const db = createDb(env.DB);
  const now = Date.now();

  const coming = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        hostedBy([userId]),
        eq(bookings.status, "confirmed"),
        gt(bookings.startAt, now)
      )
    );

  // Each mails its guest.
  await Promise.all(
    coming.map((booking) => cancelBooking(env, booking.id, { host: userId }))
  );

  const owned = db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId));

  // In one transaction. The deleted events' CalDAV changes (triggers
  // record them) go after them, while their calendars still name them.
  await db.batch([
    db.delete(bookings).where(eq(bookings.hostUserId, userId)),
    db.delete(bookingTypes).where(eq(bookingTypes.userId, userId)),
    db.delete(bookingHandles).where(eq(bookingHandles.userId, userId)),
    db.delete(events).where(inArray(events.calendarId, owned)),
    db.delete(changes).where(inArray(changes.calendarId, owned)),
    db.delete(syncFloor).where(inArray(syncFloor.id, owned)),
    db.delete(calendars).where(eq(calendars.ownerUserId, userId)),
    db.delete(hiddenCalendars).where(eq(hiddenCalendars.userId, userId)),
    db.delete(removals).where(eq(removals.userId, userId)),
    db.delete(preferences).where(eq(preferences.userId, userId)),
  ]);

  return coming.length;
}
