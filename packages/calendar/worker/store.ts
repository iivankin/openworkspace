import { createId, inJsonList } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teamMembership, teams } from "@open-workspace/core/schema";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import {
  calendarColors,
  fittingReminders,
  MAX_CALENDARS,
  MAX_REMINDERS,
} from "../shared/module.ts";
import type { CalendarColor } from "../shared/module.ts";
import { formatRule, parseRule } from "../shared/recurrence.ts";
import {
  DAY_MS,
  fromWallClockMs,
  isTimeZone,
  zonedToUtc,
} from "../shared/time.ts";
import { answerOf, attends, removalNews } from "./hearing.ts";
import { clippedText } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import {
  bookings,
  calendars,
  events,
  hiddenCalendars,
  preferences,
} from "./schema.ts";
import type { CalendarRow, EventRow, StoredAttendee } from "./schema.ts";
import { expand, lastEnd } from "./series.ts";
import type { Expanded } from "./series.ts";

/**
 * The calendar's data: the calendars a person has, their events, and the
 * occurrences a series makes in a range. HTTP, MCP, the booking pages and
 * the invitations mail brings all change events through here.
 *
 * A person has calendars of their own and those of the teams they're on.
 * Everyone on a team sees and changes its calendar's events
 * (`calendarFor`, `eventFor`). What is about the person stays on their own
 * (`ownCalendar`): invitations they got, bookings of their own pages, what
 * new events go on.
 */

export class CalendarError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" | "FORBIDDEN",
    message: string
  ) {
    super(message);
    this.name = "CalendarError";
  }
}

const DEFAULT_NAME = "Calendar";

/**
 * Makes the person's first calendar, in one statement that checks they have
 * none: a screen's first requests come at the same moment, and all of them
 * get the same one.
 */
async function firstCalendar(db: Database, userId: string) {
  const none = sql`NOT EXISTS (SELECT 1 FROM ${calendars} WHERE owner_user_id = ${userId})`;

  await db.run(sql`
    INSERT INTO ${calendars} (id, owner_user_id, name, color)
    SELECT ${createId("cal")}, ${userId}, ${DEFAULT_NAME}, 'c1' WHERE ${none}`);

  const [made] = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId))
    .orderBy(asc(calendars.position), asc(calendars.createdAt))
    .limit(1);

  if (!made) throw new Error("The first calendar is there");

  return made.id;
}

/** The person's preferences, made with their first calendar if they have none yet. */
export async function setUp(db: Database, userId: string) {
  const [existing] = await db
    .select()
    .from(preferences)
    .where(eq(preferences.userId, userId));

  if (existing?.defaultCalendarId) {
    const [calendar] = await db
      .select({ id: calendars.id })
      .from(calendars)
      .where(
        and(
          eq(calendars.id, existing.defaultCalendarId),
          eq(calendars.ownerUserId, userId)
        )
      );

    if (calendar) return existing;
  }

  const [first] = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId))
    .orderBy(asc(calendars.position), asc(calendars.createdAt))
    .limit(1);

  const calendarId = first?.id ?? (await firstCalendar(db, userId));

  const [saved] = await db
    .insert(preferences)
    .values({ userId, defaultCalendarId: calendarId })
    .onConflictDoUpdate({
      target: preferences.userId,
      set: { defaultCalendarId: calendarId },
    })
    .returning();

  if (!saved) throw new Error("The preferences insert returns its row");

  return saved;
}

/** The calendars a person may use: their own, and the ones of their teams. */
export const usableBy = (db: Database, userId: string) =>
  or(
    eq(calendars.ownerUserId, userId),
    inArray(
      calendars.teamId,
      db
        .select({ id: teamMembership.teamId })
        .from(teamMembership)
        .where(eq(teamMembership.userId, userId))
    )
  );

/** A calendar as one person has it: named, and hidden or not. */
export type UsableCalendar = Omit<CalendarRow, "name"> & {
  readonly name: string;
  readonly hidden: boolean;
};

/** The calendars a person may use, their own first, then their teams' by name. */
export async function calendarsOf(
  db: Database,
  userId: string,
  condition?: SQL
) {
  const rows = await db
    .select({
      row: calendars,
      team: teams.name,
      hiddenBy: hiddenCalendars.userId,
    })
    .from(calendars)
    .leftJoin(teams, eq(teams.id, calendars.teamId))
    .leftJoin(
      hiddenCalendars,
      and(
        eq(hiddenCalendars.calendarId, calendars.id),
        eq(hiddenCalendars.userId, userId)
      )
    )
    .where(and(usableBy(db, userId), condition))
    .orderBy(
      isNotNull(calendars.teamId),
      asc(calendars.position),
      asc(teams.name),
      asc(calendars.createdAt)
    );

  return rows.map(
    ({ row, team, hiddenBy }) =>
      ({
        ...row,
        name: row.name ?? team ?? "",
        hidden: hiddenBy !== null,
      }) satisfies UsableCalendar
  );
}

/** Shows or hides a calendar for one person. */
export async function hideCalendar(
  db: Database,
  userId: string,
  calendarId: string,
  hidden: boolean
) {
  await (hidden
    ? db
        .insert(hiddenCalendars)
        .values({ userId, calendarId })
        .onConflictDoNothing()
    : db
        .delete(hiddenCalendars)
        .where(
          and(
            eq(hiddenCalendars.userId, userId),
            eq(hiddenCalendars.calendarId, calendarId)
          )
        ));
}

export async function listCalendars(
  db: Database,
  userId: string,
  zone?: string
) {
  let prefs = await setUp(db, userId);

  if (!prefs.timeZoneSet && zone !== undefined && isTimeZone(zone)) {
    const [saved] = await db
      .update(preferences)
      .set({ timeZone: zone, timeZoneSet: true })
      .where(
        and(eq(preferences.userId, userId), eq(preferences.timeZoneSet, false))
      )
      .returning();

    prefs = saved ?? prefs;
  }

  return { prefs, rows: await calendarsOf(db, userId) };
}

/** Only the API's colors are saved; an unknown one shows as the first. */
export const colorOf = (value: string) =>
  calendarColors.find((color) => color === value) ?? "c1";

export function publicCalendar(row: UsableCalendar, defaultId: string | null) {
  return {
    id: row.id,
    name: row.name,
    color: colorOf(row.color),
    hidden: row.hidden,
    isDefault: row.id === defaultId,
    teamId: row.teamId,
    feed: row.feedTokenHash !== null,
  };
}

/** A calendar the person may add events to and change them on: theirs or their team's; or NOT_FOUND. */
export async function calendarFor(
  db: Database,
  userId: string,
  calendarId: string
) {
  const [row] = await calendarsOf(db, userId, eq(calendars.id, calendarId));

  if (!row) throw new CalendarError("NOT_FOUND", "Calendar not found");

  return row;
}

/** One of the person's own calendars, or NOT_FOUND; a team's is FORBIDDEN: it's not theirs to set up. */
export async function ownCalendar(
  db: Database,
  userId: string,
  calendarId: string
) {
  const row = await calendarFor(db, userId, calendarId);

  if (row.teamId !== null) {
    throw new CalendarError(
      "FORBIDDEN",
      `“${row.name}” is a team's calendar. Pick one of your own.`
    );
  }

  return row;
}

export async function createCalendar(
  db: Database,
  userId: string,
  input: { name: string; color: CalendarColor; davName?: string }
) {
  await setUp(db, userId);
  const rows = await calendarsOf(db, userId, isNull(calendars.teamId));

  if (rows.length >= MAX_CALENDARS) {
    throw new CalendarError(
      "BAD_REQUEST",
      `You can have at most ${MAX_CALENDARS} calendars`
    );
  }

  const [row] = await db
    .insert(calendars)
    .values({
      id: createId("cal"),
      davName: input.davName ?? null,
      ownerUserId: userId,
      name: input.name,
      color: input.color,
      position: rows.length,
    })
    .returning();

  if (!row) throw new Error("The calendar insert returns its row");

  return { ...row, name: input.name, hidden: false } satisfies UsableCalendar;
}

/** An event on a calendar the person may use, and the team whose calendar that is; or NOT_FOUND. */
export async function eventFor(db: Database, userId: string, eventId: string) {
  const [row] = await db
    .select({ event: events, teamId: calendars.teamId })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(and(eq(events.id, eventId), usableBy(db, userId)));

  if (!row) throw new CalendarError("NOT_FOUND", "Event not found");

  return row;
}

/** The longest an event lasts, in days. */
const MAX_LENGTH_DAYS = 366;

/**
 * That `expand` needs a row for `[from, to)`: it may have an occurrence
 * there, or it's a changed occurrence moved out of it, whose series would
 * otherwise show it where it was.
 */
const within = (from: number, to: number) =>
  or(
    and(
      lte(events.startAt, to),
      or(isNull(events.lastEndAt), gte(events.lastEndAt, from))
    ),
    and(
      ne(events.recurrenceId, 0),
      lte(events.recurrenceId, to),
      gte(events.recurrenceId, from - MAX_LENGTH_DAYS * DAY_MS)
    )
  );

/** The rows of some calendars that `expand` needs for `[from, to)`. */
export function rowsInRange(
  db: Database,
  calendarIds: readonly string[],
  from: number,
  to: number
) {
  if (calendarIds.length === 0) return Promise.resolve([]);

  return db
    .select()
    .from(events)
    .where(and(inJsonList(events.calendarId, calendarIds), within(from, to)));
}

export type BookingLink = { id: string; guestName: string; guestEmail: string };

/** An occurrence as the API answers it. */
export function publicOccurrence(
  item: Expanded,
  booking: BookingLink | null = null
) {
  const { row, series } = item;
  const whole = series ?? row;

  return {
    key:
      item.key ??
      (item.occurrence === null ? row.id : `${row.id}:${item.occurrence}`),
    eventId: row.id,
    calendarId: row.calendarId,
    occurrence: item.occurrence,
    title: row.title,
    description: row.description,
    location: row.location,
    start: item.start,
    end: item.end,
    allDay: row.allDay,
    timeZone: row.timeZone,
    // A changed occurrence never repeats itself: its series does.
    rrule: whole.rrule,
    status: row.status,
    busy: row.busy,
    reminders: row.reminders,
    organizer: row.organizer ?? null,
    attendees: row.attendees,
    answer: answerOf(row),
    apart: series !== undefined,
    booking,
    removal: removalNews(row, item.end, series),
  };
}

/** The bookings behind events, for their occurrences. */
export async function bookingLinks(db: Database, eventIds: readonly string[]) {
  const links = new Map<string, BookingLink>();

  if (eventIds.length === 0) return links;
  const ids = [...new Set(eventIds)];
  // D1 binds at most 100 values a query: a busy month asks in parts.

  const parts = Array.from({ length: Math.ceil(ids.length / 90) }, (_, index) =>
    ids.slice(index * 90, index * 90 + 90)
  );

  const answers = await Promise.all(
    parts.map((part) =>
      db
        .select({
          id: bookings.id,
          eventId: bookings.eventId,
          guestName: bookings.guestName,
          guestEmail: bookings.guestEmail,
        })
        .from(bookings)
        .where(
          and(inArray(bookings.eventId, part), eq(bookings.status, "confirmed"))
        )
    )
  );

  const rows = answers.flat();

  for (const row of rows) {
    if (row.eventId) {
      links.set(row.eventId, {
        id: row.id,
        guestName: row.guestName,
        guestEmail: row.guestEmail,
      });
    }
  }

  return links;
}

/** What an event is made or changed to. */
export type EventFields = {
  title: string;
  description: string;
  location: string;
  start: number;
  end: number;
  allDay: boolean;
  timeZone: string;
  rrule: string | null;
  status: EventRow["status"];
  busy: boolean;
  reminders: readonly number[];
};

/** The fields as stored, checked: a real zone, an end after the start, a rule the calendar keeps. */
export function checkFields(fields: EventFields) {
  if (!isTimeZone(fields.timeZone)) {
    throw new CalendarError(
      "BAD_REQUEST",
      `“${fields.timeZone}” isn't a time zone`
    );
  }

  if (fields.end < fields.start) {
    throw new CalendarError("BAD_REQUEST", "The event ends before it starts");
  }

  if (
    fields.allDay &&
    (fields.start % 86_400_000 !== 0 || fields.end % 86_400_000 !== 0)
  ) {
    throw new CalendarError(
      "BAD_REQUEST",
      "An all-day event starts and ends at midnight UTC"
    );
  }

  if (fields.end - fields.start > MAX_LENGTH_DAYS * DAY_MS) {
    throw new CalendarError("BAD_REQUEST", "An event can last at most a year");
  }

  let rrule: string | null = null;

  if (fields.rrule) {
    const parsed = parseRule(fields.rrule);

    if ("error" in parsed) throw new CalendarError("BAD_REQUEST", parsed.error);
    rrule = formatRule(parsed.rule);
  }

  return {
    ...fields,
    // One that ends on the day it starts lasts that day.
    end: fields.allDay
      ? Math.max(fields.end, fields.start + DAY_MS)
      : fields.end,
    // A day is no zone's: kept in UTC, as its midnights are.
    timeZone: fields.allDay ? "UTC" : fields.timeZone,
    rrule,
    reminders: fittingReminders(fields.allDay, [
      ...new Set(fields.reminders),
    ]).sort((a, b) => a - b),
  };
}

/** The row values of event fields. */
export function rowValues(fields: EventFields) {
  const checked = checkFields(fields);

  const base = {
    title: checked.title,
    description: checked.description,
    location: checked.location,
    startAt: checked.start,
    endAt: checked.end,
    allDay: checked.allDay,
    timeZone: checked.timeZone,
    rrule: checked.rrule,
    status: checked.status,
    busy: checked.busy,
    reminders: checked.reminders,
  };

  return { ...base, lastEndAt: lastEnd(base) };
}

/** The most occurrences a series leaves out. */
const MAX_EXDATES = 1000;

/**
 * An event row's fields from a file's VEVENT, checked as the app's are
 * (a CalendarError when they fail); text too long is cut.
 */
export function icsRowValues(event: IcsEvent) {
  const values = rowValues({
    ...clippedText(event),
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timeZone: event.timeZone,
    rrule: event.rrule,
    status: event.status,
    busy: event.busy,
    reminders: event.reminders.slice(0, MAX_REMINDERS),
  });

  return { ...values, exdates: [...event.exdates].slice(0, MAX_EXDATES) };
}

/** An all-day event's day, kept as midnight UTC, as the instant it begins in a zone. */
export const dayStart = (ms: number, timeZone: string) =>
  zonedToUtc(fromWallClockMs(ms), timeZone);

/** That a booking is with any of some people, as its host or one of its hosts. */
export function hostedBy(userIds: readonly string[]) {
  const people = sql`(SELECT value FROM json_each(${JSON.stringify(userIds)}))`;

  return sql`(${bookings.hostUserId} IN ${people} OR EXISTS (
    SELECT 1 FROM json_each(${bookings.coHostIds}) AS host WHERE host.value IN ${people}
  ))`;
}

/** Everyone who hosts a booking. */
export const hostIdsOf = (
  booking: Pick<typeof bookings.$inferSelect, "hostUserId" | "coHostIds">
) => [booking.hostUserId, ...booking.coHostIds];

/** The meetings booked with some people together, on teams' calendars, and their hosts. */
async function hostedRows(
  db: Database,
  userIds: readonly string[],
  from: number,
  to: number
) {
  const booked = alias(events, "booked");

  // By the event that's booked: one a host made repeat has more rows.
  const rows = await db
    .select({
      event: events,
      hostUserId: bookings.hostUserId,
      coHostIds: bookings.coHostIds,
    })
    .from(bookings)
    .innerJoin(booked, eq(booked.id, bookings.eventId))
    .innerJoin(
      calendars,
      and(eq(calendars.id, booked.calendarId), isNotNull(calendars.teamId))
    )
    .innerJoin(
      events,
      and(eq(events.calendarId, booked.calendarId), eq(events.uid, booked.uid))
    )
    .where(
      and(hostedBy(userIds), eq(bookings.status, "confirmed"), within(from, to))
    );

  return rows.map(({ event, ...booking }) => ({
    event,
    hosts: hostIdsOf(booking),
  }));
}

/**
 * What makes each of some people busy between two times, at the instants it
 * takes: an all-day event from midnight to midnight where the person is.
 * What's on their own calendars, and the meetings booked with them as hosts
 * of a team's page. Not the rest of a team's calendar: "Dana's holiday"
 * doesn't make everyone on it busy.
 */
export async function busyWith(
  db: Database,
  userIds: readonly string[],
  start: number,
  end: number
) {
  // All-day events are kept in UTC, up to a day off the person's.
  const from = start - DAY_MS;
  const to = end + DAY_MS;

  const own = await db
    .select({
      id: calendars.id,
      userId: calendars.ownerUserId,
      timeZone: preferences.timeZone,
    })
    .from(calendars)
    .leftJoin(preferences, eq(preferences.userId, calendars.ownerUserId))
    .where(inJsonList(calendars.ownerUserId, userIds));

  const [rows, hosted] = await Promise.all([
    rowsInRange(
      db,
      own.map((row) => row.id),
      from,
      to
    ),
    hostedRows(db, userIds, from, to),
  ]);

  return new Map(
    userIds.map((userId) => {
      const theirs = own.filter((calendar) => calendar.userId === userId);
      const timeZone = theirs[0]?.timeZone ?? "UTC";
      const ids = new Set(theirs.map((calendar) => calendar.id));

      const mine = [
        ...rows.filter((row) => ids.has(row.calendarId)),
        ...hosted.flatMap(({ event, hosts }) =>
          hosts.includes(userId) ? [event] : []
        ),
      ];

      const items = expand(mine, from, to).map((item) =>
        item.row.allDay
          ? {
              ...item,
              start: dayStart(item.start, timeZone),
              end: dayStart(item.end, timeZone),
            }
          : item
      );

      return [
        userId,
        items.filter(
          (item) =>
            item.row.busy &&
            attends(item.row) &&
            item.start < end &&
            item.end > start
        ),
      ] as const;
    })
  );
}

/** What else makes the person busy at a time (`busyWith`). */
export async function conflicts(
  db: Database,
  userId: string,
  start: number,
  end: number,
  except: { uid: string } | null = null
) {
  const busy = await busyWith(db, [userId], start, end);

  return (busy.get(userId) ?? []).filter(
    (item) => except === null || item.row.uid !== except.uid
  );
}

/** The person's busy time in a range: what a booking page and "find a time" leave out. */
export async function busyBlocks(
  db: Database,
  userId: string,
  from: number,
  to: number
) {
  return (await conflicts(db, userId, from, to)).map((item) => ({
    start: item.start,
    end: item.end,
  }));
}

/** Attendees after a change: kept ones keep their answers, new ones are asked. */
export function mergeGuests(
  before: readonly StoredAttendee[],
  guests: readonly { address: string; name?: string | null | undefined }[]
) {
  const known = new Map(before.map((attendee) => [attendee.address, attendee]));
  const seen = new Set<string>();
  const merged: StoredAttendee[] = [];

  for (const guest of guests) {
    const address = guest.address.trim().toLowerCase();

    if (seen.has(address)) continue;
    seen.add(address);
    const existing = known.get(address);
    merged.push(
      existing
        ? { ...existing, name: guest.name ?? existing.name }
        : { address, name: guest.name ?? null, status: "NEEDS-ACTION" }
    );
  }

  return merged;
}

/** The event (and its overrides) of a uid in a calendar. */
export function seriesRows(db: Database, calendarId: string, uid: string) {
  return db
    .select()
    .from(events)
    .where(and(eq(events.calendarId, calendarId), eq(events.uid, uid)))
    .orderBy(asc(events.recurrenceId));
}
