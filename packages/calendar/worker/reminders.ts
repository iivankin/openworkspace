import { createDb, sendPush } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, eq, gte, isNull, lte, ne, or, sql } from "drizzle-orm";

import { MAX_REMINDER_MINUTES } from "../shared/module.ts";
import { DAY_MS, isoDate } from "../shared/time.ts";
import { attends } from "./hearing.ts";
import { dayLead, lead } from "./reminder-text.ts";
import { calendars, events, preferences, reminderState } from "./schema.ts";
import { expand } from "./series.ts";
import { hostDay } from "./slots.ts";
import { dayStart } from "./store.ts";

/**
 * Reminders, as push notifications to the person's devices. A sweep every
 * minute sends those due since the last sweep; one more than 15 minutes
 * late (the Worker was down) is dropped, as a late reminder only confuses.
 */

const STATE_ID = "sweep";
const LATEST = 15 * 60_000;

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
    .innerJoin(users, eq(users.id, calendars.ownerUserId))
    .leftJoin(preferences, eq(preferences.userId, calendars.ownerUserId))
    .where(
      and(
        eq(users.status, "active"),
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
    rows.map((row) => [
      row.event.id,
      { userId: row.userId, timeZone: row.timeZone ?? "UTC" },
    ])
  );

  const pushes: Promise<unknown>[] = [];

  for (const item of expand(
    rows.map((row) => row.event),
    since,
    horizon
  )) {
    const { row } = item;

    if (!attends(row)) continue;

    const owner = owners.get(row.id);

    if (!owner) continue;

    // An all-day event's day begins at midnight in the person's zone.
    const startsAt = row.allDay
      ? dayStart(item.start, owner.timeZone)
      : item.start;

    for (const minutes of row.reminders) {
      const due = startsAt - minutes * 60_000;

      if (due <= from || due > to) continue;

      const day = row.allDay
        ? isoDate(item.start)
        : hostDay(startsAt, owner.timeZone);

      pushes.push(
        sendPush(env, owner.userId, {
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

  await Promise.all(pushes);

  return pushes.length;
}
