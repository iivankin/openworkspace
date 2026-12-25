import {
  createDb,
  createId,
  hashToken,
  randomToken,
} from "@open-workspace/core/module";
import type {
  AppEnv,
  BatchStatement,
  Database,
} from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, eq, gte, isNull, or } from "drizzle-orm";
import { Hono } from "hono";

import { calendarColors, FEED_PATH } from "../shared/module.ts";
import { readable, readCalendar, writeCalendar } from "./ics.ts";
import type { IcsSkipped } from "./ics.ts";
import { writable } from "./itip.ts";
import { calendars, events } from "./schema.ts";
import {
  CalendarError,
  calendarsOf,
  createCalendar,
  icsRowValues,
  ownCalendar,
  setUp,
} from "./store.ts";

/**
 * A calendar's subscription link, which phones and other calendars poll,
 * and `.ics` files people bring from elsewhere. The link's secret is shown
 * once; only its hash is kept, and making a new one ends the old. For a
 * person's own calendars: apps get a team's over CalDAV, as the person.
 */

export function feedUrl(env: Env, token: string) {
  return `${env.IDENTITY_PROVIDER_ORIGIN}${FEED_PATH}/${token}.ics`;
}

export async function startFeed(env: Env, userId: string, calendarId: string) {
  const db = createDb(env.DB);
  await ownCalendar(db, userId, calendarId);
  const token = randomToken(24);
  await db
    .update(calendars)
    .set({ feedTokenHash: await hashToken(token) })
    .where(eq(calendars.id, calendarId));

  return feedUrl(env, token);
}

export async function stopFeed(env: Env, userId: string, calendarId: string) {
  const db = createDb(env.DB);
  await ownCalendar(db, userId, calendarId);
  await db
    .update(calendars)
    .set({ feedTokenHash: null })
    .where(eq(calendars.id, calendarId));
}

/**
 * A person disabled or recovered: their subscription links end with their
 * sessions, as a link is a key to the calendar (core's sessionsRevoked).
 */
export function stopFeedsOf(db: Database, userId: string) {
  return [
    db
      .update(calendars)
      .set({ feedTokenHash: null })
      .where(eq(calendars.ownerUserId, userId)),
  ] satisfies BatchStatement[];
}

/**
 * A person's own calendar as an .ics file, everything in it with its
 * guests and organizer, to keep or take elsewhere.
 */
export async function exportCalendar(
  env: Env,
  userId: string,
  calendarId: string
) {
  const db = createDb(env.DB);
  const calendar = await ownCalendar(db, userId, calendarId);

  const rows = await db
    .select()
    .from(events)
    .where(eq(events.calendarId, calendarId));

  // A header carries ASCII only: "Работа" makes calendar.ics.
  const name = calendar.name.replaceAll(/[^\w -]+/gu, "").trim();

  return {
    body: writeCalendar(
      rows.map((row) => writable(row, { reminders: row.reminders })),
      { name: calendar.name }
    ),
    filename: `${name.replaceAll(/\s+/gu, "-") || "calendar"}.ics`,
  };
}

/** A year back is plenty for a phone; everything ahead is in. */
const FEED_HISTORY = 366 * 86_400_000;

export const feedRoutes = new Hono<AppEnv>().get(
  `${FEED_PATH}/:file`,
  async (c) => {
    const match = /^([\w-]{20,64})\.ics$/u.exec(c.req.param("file"));

    if (!match?.[1]) return c.notFound();
    const db = createDb(c.env.DB);

    const [found] = await db
      .select({ calendar: calendars })
      .from(calendars)
      .innerJoin(users, eq(users.id, calendars.ownerUserId))
      .where(
        and(
          eq(calendars.feedTokenHash, await hashToken(match[1])),
          // A disabled person's links read nothing.
          eq(users.status, "active")
        )
      );

    if (!found) return c.notFound();
    const { calendar } = found;

    const rows = await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.calendarId, calendar.id),
          or(
            isNull(events.lastEndAt),
            gte(events.lastEndAt, Date.now() - FEED_HISTORY)
          )
        )
      );

    // Guests' addresses stay in the workspace: a feed is read by apps the link was given to.
    const body = writeCalendar(
      rows.map((row) => writable(row, { attendees: [], organizer: null })),
      { name: calendar.name ?? "" }
    );

    return c.body(body, 200, {
      "content-type": "text/calendar; charset=utf-8",
      "cache-control": "private, max-age=300",
      "content-disposition": `inline; filename="calendar.ics"`,
    });
  }
);

/**
 * Adds a file's events to a calendar, or updates the ones it added before
 * (the same UID). Guests and organizers are left out: an imported event is
 * the person's own, and changing it emails no one. Times in no zone are
 * read in theirs. With `newerOnly`, an event that's there changes only if it
 * changed in the file after it did here.
 */
export async function importIcs(
  db: Database,
  userId: string,
  calendarId: string,
  text: string,
  newerOnly = false
) {
  await ownCalendar(db, userId, calendarId);
  const { timeZone } = await setUp(db, userId);
  const calendar = readCalendar(text, timeZone);

  if (!calendar) {
    return {
      added: 0,
      updated: 0,
      unchanged: 0,
      skipped: [{ title: "The file", reason: "It isn't an iCalendar file" }],
    };
  }

  const skipped: IcsSkipped[] = [...calendar.skipped];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const now = Date.now();

  const keyOf = (uid: string, recurrenceId: number) =>
    `${uid}\0${recurrenceId}`;

  // What the calendar has, read once; a UID the file repeats updates the event it just added.
  const known = new Map(
    (
      await db
        .select({
          id: events.id,
          uid: events.uid,
          recurrenceId: events.recurrenceId,
          replyAddress: events.replyAddress,
          attendees: events.attendees,
          updatedAt: events.updatedAt,
        })
        .from(events)
        .where(eq(events.calendarId, calendarId))
    ).map((row) => [keyOf(row.uid, row.recurrenceId), row])
  );

  const writes = [];

  for (const event of calendar.events) {
    const recurrenceId = event.recurrenceId ?? 0;
    const key = keyOf(event.uid, recurrenceId);

    let values;

    try {
      // As the app checks an event: a bad zone, a rule it can't repeat, a year-long event.
      values = icsRowValues(readable(event));
    } catch (error) {
      if (!(error instanceof CalendarError)) throw error;
      skipped.push({ title: event.title || "An event", reason: error.message });
      continue;
    }

    const existing = known.get(key);

    if (existing?.replyAddress) {
      skipped.push({
        title: event.title,
        reason: "It's an invitation already on your calendar",
      });
    } else if (existing && existing.attendees.length > 0) {
      // Changed here, its guests wouldn't hear of it.
      skipped.push({
        title: event.title,
        reason: "It has guests: change it on your calendar, so they're told",
      });
    } else if (
      existing &&
      newerOnly &&
      event.changedAt !== null &&
      event.changedAt <= existing.updatedAt
    ) {
      unchanged += 1;
    } else if (existing) {
      writes.push(
        db
          .update(events)
          .set({ ...values, updatedAt: now })
          .where(eq(events.id, existing.id))
      );
      updated += 1;
    } else {
      const id = createId("evt");

      writes.push(
        db.insert(events).values({
          ...values,
          id,
          calendarId,
          uid: event.uid,
          recurrenceId,
          sequence: event.sequence,
          updatedAt: now,
        })
      );
      known.set(key, {
        id,
        uid: event.uid,
        recurrenceId,
        replyAddress: null,
        attendees: [],
        updatedAt: now,
      });
      added += 1;
    }
  }

  // In batches, one after another: a big file isn't thousands of writes at once.
  for (let index = 0; index < writes.length; index += 50) {
    const [first, ...rest] = writes.slice(index, index + 50);

    // oxlint-disable-next-line eslint/no-await-in-loop -- see above
    if (first) await db.batch([first, ...rest]);
  }

  return { added, updated, unchanged, skipped };
}

/** Imports a file into the person's calendar of this name, made if they have none, or their default one (`importIcs`). */
export async function bringIcs(
  db: Database,
  userId: string,
  name: string | undefined,
  text: string
) {
  const { defaultCalendarId } = await setUp(db, userId);

  if (name === undefined && defaultCalendarId !== null) {
    return importIcs(db, userId, defaultCalendarId, text, true);
  }

  const own = await calendarsOf(db, userId, isNull(calendars.teamId));

  const calendar =
    own.find((row) => row.name === name) ??
    (await createCalendar(db, userId, {
      name: name ?? "Calendar",
      color: calendarColors[own.length % calendarColors.length] ?? "c1",
    }));

  return importIcs(db, userId, calendar.id, text, true);
}
