import { createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teams } from "@open-workspace/core/schema";
import { and, eq, gt, sql } from "drizzle-orm";

import { calendarColors } from "../shared/module.ts";
import type { CalendarColor } from "../shared/module.ts";
import { bookings, bookingTypes, calendars, events } from "./schema.ts";
import { CalendarError, colorOf } from "./store.ts";

/** A team's calendar, turned on and off on the team's page in Administration. */

/** A team's calendar and how many events it has; null while it's off. */
export async function teamCalendar(db: Database, teamId: string) {
  const [row] = await db
    .select({
      id: calendars.id,
      color: calendars.color,
      events: sql<number>`(SELECT count(*) FROM calendar_events WHERE calendar_id = calendar_calendars.id)`,
    })
    .from(calendars)
    .where(eq(calendars.teamId, teamId));

  return row === undefined ? null : { ...row, color: colorOf(row.color) };
}

/** Turns a team's calendar on, in a color no other team's has if there is one, or changes its color. */
export async function saveTeamCalendar(
  db: Database,
  teamId: string,
  color?: CalendarColor
) {
  const [team] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(eq(teams.id, teamId));

  if (!team) throw new CalendarError("NOT_FOUND", "Team not found");

  const others = await db
    .select({ color: calendars.color })
    .from(calendars)
    .where(sql`${calendars.teamId} IS NOT NULL`);

  // The first is what everyone's own calendar starts with.
  const [, ...free] = calendarColors.filter(
    (item) => item === "c1" || !others.some((other) => other.color === item)
  );

  await db
    .insert(calendars)
    .values({ id: createId("cal"), teamId, color: color ?? free[0] ?? "c2" })
    .onConflictDoNothing();

  if (color !== undefined) {
    await db
      .update(calendars)
      .set({ color })
      .where(eq(calendars.teamId, teamId));
  }

  const saved = await teamCalendar(db, teamId);

  if (!saved) throw new Error("The team's calendar is there");

  return saved;
}

/**
 * Turns a team's calendar off: it and its events are deleted. Guests
 * aren't emailed: each event went out from someone's own mailbox, which an
 * administrator may not send from. The app says so first. One that
 * meetings are booked on stays: a guest would still come.
 */
export async function deleteTeamCalendar(db: Database, teamId: string) {
  const [page] = await db
    .select({ title: bookingTypes.title })
    .from(bookingTypes)
    .innerJoin(calendars, eq(calendars.id, bookingTypes.calendarId))
    .where(eq(calendars.teamId, teamId))
    .limit(1);

  if (page) {
    throw new CalendarError(
      "CONFLICT",
      `Meetings booked on “${page.title}” go on this calendar. Delete that booking page first, or have any free host take its meetings.`
    );
  }

  const [booked] = await db
    .select({ title: events.title })
    .from(bookings)
    .innerJoin(events, eq(events.id, bookings.eventId))
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(
      and(
        eq(calendars.teamId, teamId),
        eq(bookings.status, "confirmed"),
        gt(bookings.endAt, Date.now())
      )
    )
    .limit(1);

  if (booked) {
    throw new CalendarError(
      "CONFLICT",
      `A guest is still coming to “${booked.title}”. Cancel it first.`
    );
  }

  await db.delete(calendars).where(eq(calendars.teamId, teamId));
}
