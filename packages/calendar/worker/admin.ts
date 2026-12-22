import { createDb } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";

import { cancelBooking } from "./booking.ts";
import {
  bookings,
  bookingTypes,
  calendars,
  changes,
  events,
  preferences,
  removals,
  syncFloor,
} from "./schema.ts";

/**
 * Administration → Calendars: who has calendar data and how much, a
 * person's booking page address, and deleting what they have.
 */

/** Everyone who opened the calendar, by name, with what they have. */
export function calendarPeople(db: Database, now = Date.now()) {
  const own = (table: string, column: string) =>
    sql<number>`(SELECT count(*) FROM ${sql.raw(table)} WHERE ${sql.raw(column)} = ${preferences.userId})`;

  return db
    .select({
      userId: preferences.userId,
      name: users.name,
      email: users.email,
      handle: preferences.handle,
      calendars: own("calendar_calendars", "owner_user_id"),
      events: sql<number>`(SELECT count(*) FROM calendar_events WHERE calendar_id IN (SELECT id FROM calendar_calendars WHERE owner_user_id = ${preferences.userId}))`,
      bookingTypes: own("calendar_booking_types", "user_id"),
      upcomingBookings: sql<number>`(SELECT count(*) FROM calendar_bookings WHERE host_user_id = ${preferences.userId} AND status = 'confirmed' AND start_at > ${now})`,
    })
    .from(preferences)
    .innerJoin(users, eq(users.id, preferences.userId))
    .orderBy(asc(users.name));
}

/**
 * Deletes a person's calendar data: their calendars and events, booking
 * pages and bookings, and their booking page address. Guests with a
 * booking still to come hear it's cancelled first. Opening the calendar
 * again starts them afresh. The number of bookings cancelled.
 */
export async function eraseCalendarData(env: Env, userId: string) {
  const db = createDb(env.DB);
  const now = Date.now();

  const coming = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.hostUserId, userId),
        eq(bookings.status, "confirmed"),
        gt(bookings.startAt, now)
      )
    );

  // Each mails its guest.
  await Promise.all(
    coming.map((booking) => cancelBooking(env, booking.id, "host"))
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
    db.delete(events).where(inArray(events.calendarId, owned)),
    db.delete(changes).where(inArray(changes.calendarId, owned)),
    db.delete(syncFloor).where(inArray(syncFloor.id, owned)),
    db.delete(calendars).where(eq(calendars.ownerUserId, userId)),
    db.delete(removals).where(eq(removals.userId, userId)),
    db.delete(preferences).where(eq(preferences.userId, userId)),
  ]);

  return coming.length;
}
