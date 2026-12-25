import { createDb, inJsonList, sendPush } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teamMembership, users } from "@open-workspace/core/schema";
import { and, eq, gte, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";

import { MAX_REMINDER_MINUTES } from "../shared/module.ts";
import { DAY_MS, isoDate } from "../shared/time.ts";
import { attends } from "./hearing.ts";
import { dayLead, lead } from "./reminder-text.ts";
import {
  bookings,
  calendars,
  events,
  hiddenCalendars,
  preferences,
  reminderState,
} from "./schema.ts";
import { expand } from "./series.ts";
import { hostDay } from "./slots.ts";
import { dayStart } from "./store.ts";

/**
 * Reminders, as push notifications to the person's devices. A sweep every
 * minute sends those due since the last sweep; one more than 15 minutes
 * late (the Worker was down) is dropped, as a late reminder only confuses.
 * An event on a team's calendar reminds everyone on the team who shows it;
 * a meeting booked with some of them, those.
 */

const STATE_ID = "sweep";
const LATEST = 15 * 60_000;

/** Someone to remind, and the zone their days run in. */
type Recipient = { readonly userId: string; readonly timeZone: string };

/** Who shows each of some teams' calendars, by calendar. */
async function teamRecipients(db: Database, calendarIds: readonly string[]) {
  const found = new Map<string, Recipient[]>();

  if (calendarIds.length === 0) return found;

  const rows = await db
    .select({
      calendarId: calendars.id,
      userId: users.id,
      timeZone: preferences.timeZone,
    })
    .from(calendars)
    .innerJoin(teamMembership, eq(teamMembership.teamId, calendars.teamId))
    .innerJoin(
      users,
      and(eq(users.id, teamMembership.userId), eq(users.status, "active"))
    )
    .leftJoin(preferences, eq(preferences.userId, users.id))
    .leftJoin(
      hiddenCalendars,
      and(
        eq(hiddenCalendars.calendarId, calendars.id),
        eq(hiddenCalendars.userId, users.id)
      )
    )
    .where(
      and(inJsonList(calendars.id, calendarIds), isNull(hiddenCalendars.userId))
    );

  for (const { calendarId, userId, timeZone } of rows) {
    found.set(calendarId, [
      ...(found.get(calendarId) ?? []),
      { userId, timeZone: timeZone ?? "UTC" },
    ]);
  }

  return found;
}

/** The hosts of the meetings among some events, by event. */
async function bookedHosts(db: Database, eventIds: readonly string[]) {
  const found = new Map<string, Recipient[]>();

  if (eventIds.length === 0) return found;

  const rows = await db
    .select({
      eventId: bookings.eventId,
      userId: users.id,
      timeZone: preferences.timeZone,
    })
    .from(bookings)
    .innerJoin(
      users,
      and(
        or(
          eq(users.id, bookings.hostUserId),
          sql`${users.id} IN (SELECT value FROM json_each(${bookings.coHostIds}))`
        ),
        eq(users.status, "active")
      )
    )
    .leftJoin(preferences, eq(preferences.userId, users.id))
    .where(
      and(
        inJsonList(bookings.eventId, eventIds),
        eq(bookings.status, "confirmed")
      )
    );

  for (const { eventId, userId, timeZone } of rows) {
    if (eventId === null) continue;
    found.set(eventId, [
      ...(found.get(eventId) ?? []),
      { userId, timeZone: timeZone ?? "UTC" },
    ]);
  }

  return found;
}

export async function sendReminders(env: Env, now = Date.now()) {
  const db = createDb(env.DB);

  const [state] = await db
    .select()
    .from(reminderState)
    .where(eq(reminderState.id, STATE_ID));

  const from = Math.max(state?.sentUntil ?? now - 60_000, now - LATEST);
  const to = now;

  if (to <= from) return 0;

  // Claim the window first: a sweep that runs twice sends once.
  const claimed = await db
    .insert(reminderState)
    .values({ id: STATE_ID, sentUntil: to })
    .onConflictDoUpdate({
      target: reminderState.id,
      set: { sentUntil: to },
      setWhere: state
        ? eq(reminderState.sentUntil, state.sentUntil)
        : undefined,
    })
    .returning({ id: reminderState.id });

  if (claimed.length === 0) return 0;
  // All-day events start at midnight where the person is, up to a day either side of UTC's.
  const horizon = to + MAX_REMINDER_MINUTES * 60_000 + DAY_MS;
  const since = from - DAY_MS;

  const rows = await db
    .select({
      event: events,
      userId: calendars.ownerUserId,
      timeZone: preferences.timeZone,
    })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .leftJoin(users, eq(users.id, calendars.ownerUserId))
    .leftJoin(preferences, eq(preferences.userId, calendars.ownerUserId))
    .where(
      and(
        or(isNotNull(calendars.teamId), eq(users.status, "active")),
        or(
          and(
            sql`${events.reminders} != '[]'`,
            ne(events.status, "cancelled"),
            lte(events.startAt, horizon),
            or(isNull(events.lastEndAt), gte(events.lastEndAt, since))
          ),
          // A changed occurrence, wherever it went and whether or not it
          // reminds: its series doesn't remind of it where it was.
          and(
            ne(events.recurrenceId, 0),
            gte(events.recurrenceId, since),
            lte(events.recurrenceId, horizon)
          )
        )
      )
    );

  const owners = new Map(
    rows.flatMap(({ event, userId, timeZone }) =>
      userId === null
        ? []
        : [[event.id, { userId, timeZone: timeZone ?? "UTC" }] as const]
    )
  );

  const items = expand(
    rows.map((row) => row.event),
    since,
    horizon
  ).filter(({ row, start }) => {
    // A day begins at midnight in each person's zone: up to a day off UTC's.
    const slack = row.allDay ? DAY_MS : 0;

    return (
      attends(row) &&
      row.reminders.some((minutes) => {
        const due = start - minutes * 60_000;

        return due > from - slack && due <= to + slack;
      })
    );
  });

  // Asked only once something of a team's may be due.
  const shared = items.filter(({ row }) => !owners.has(row.id));

  const [teams, hosts] = await Promise.all([
    teamRecipients(
      db,
      shared.map(({ row }) => row.calendarId)
    ),
    bookedHosts(
      db,
      shared.map(({ row, series }) => (series ?? row).id)
    ),
  ]);

  const pushes: Promise<unknown>[] = [];

  for (const item of items) {
    const { row, series } = item;
    const owner = owners.get(row.id);

    const people = owner
      ? [owner]
      : (hosts.get((series ?? row).id) ?? teams.get(row.calendarId) ?? []);

    for (const person of people) {
      const startsAt = row.allDay
        ? dayStart(item.start, person.timeZone)
        : item.start;

      for (const minutes of row.reminders) {
        const due = startsAt - minutes * 60_000;

        if (due <= from || due > to) continue;

        const day = row.allDay
          ? isoDate(item.start)
          : hostDay(startsAt, person.timeZone);

        pushes.push(
          sendPush(env, person.userId, {
            title: row.title,
            body: [
              row.allDay
                ? dayLead(startsAt - now)
                : lead(Math.round((item.start - now) / 60_000)),
              row.location,
            ]
              .filter(Boolean)
              .join(" · "),
            url: `/calendar?date=${day}&dialog=event:${encodeURIComponent(
              item.key ?? row.id
            )}`,
            tag: `calendar-${row.id}-${item.start}`,
          })
        );
      }
    }
  }

  await Promise.all(pushes);

  return pushes.length;
}
