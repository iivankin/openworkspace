import { createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";

import {
  calendarColors,
  MAX_CALENDARS,
  MAX_DESCRIPTION,
  MAX_LOCATION,
  MAX_REMINDERS,
  MAX_TITLE,
} from "../shared/module.ts";
import type { CalendarColor } from "../shared/module.ts";
import { formatRule, parseRule, startsBetween } from "../shared/recurrence.ts";
import {
  DAY_MS,
  fromWallClockMs,
  isTimeZone,
  zonedToUtc,
} from "../shared/time.ts";
import type { IcsEvent } from "./ics.ts";
import { bookings, calendars, events, preferences } from "./schema.ts";
import type { CalendarRow, EventRow, StoredAttendee } from "./schema.ts";
import { lastEnd, recurring } from "./series.ts";

/**
 * The calendar's data: a person's calendars, their events, and the
 * occurrences a series makes in a range. HTTP, MCP, the booking pages and
 * the invitations mail brings all change events through here.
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

  const rows = await db
    .select()
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId))
    .orderBy(asc(calendars.position), asc(calendars.createdAt));

  return { prefs, rows };
}

export function publicCalendar(row: CalendarRow, defaultId: string | null) {
  return {
    id: row.id,
    name: row.name,
    // Only the API's colors are saved; an unknown one shows as the first.
    color: calendarColors.find((color) => color === row.color) ?? "c1",
    hidden: row.hidden,
    isDefault: row.id === defaultId,
    feed: row.feedTokenHash !== null,
  };
}

/** One of the person's calendars, or NOT_FOUND. */
export async function ownCalendar(
  db: Database,
  userId: string,
  calendarId: string
) {
  const [row] = await db
    .select()
    .from(calendars)
    .where(
      and(eq(calendars.id, calendarId), eq(calendars.ownerUserId, userId))
    );

  if (!row) throw new CalendarError("NOT_FOUND", "Calendar not found");

  return row;
}

export async function createCalendar(
  db: Database,
  userId: string,
  input: { name: string; color: CalendarColor; davName?: string }
) {
  const { rows } = await listCalendars(db, userId);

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

  return row;
}

/** An event of the person's (through one of their calendars), or NOT_FOUND. */
export async function ownEvent(db: Database, userId: string, eventId: string) {
  const [row] = await db
    .select({ event: events, calendar: calendars })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(and(eq(events.id, eventId), eq(calendars.ownerUserId, userId)));

  if (!row) throw new CalendarError("NOT_FOUND", "Event not found");

  return row;
}

export type Expanded = {
  readonly row: EventRow;
  readonly start: number;
  readonly end: number;
  /** The series start it stands for; null for a one-off. */
  readonly occurrence: number | null;
  /**
   * The occurrence's key: the series' id and the start, the same once the
   * occurrence is changed (its own row); the event's id for a one-off.
   */
  readonly key?: string;
  /** For a changed occurrence, its series' rule: what "every event" changes. */
  readonly rrule?: string | null;
};

/**
 * The occurrences of `rows` that overlap `[from, to)`: one-off events as
 * they are, a series' starts less its exceptions and the occurrences an
 * override replaces, and the overrides themselves.
 */
export function expand(rows: readonly EventRow[], from: number, to: number) {
  const overridden = new Map<string, Set<number>>();
  const masters = new Map<string, EventRow>();

  for (const row of rows) {
    if (row.recurrenceId === 0) {
      masters.set(`${row.calendarId}\0${row.uid}`, row);
      continue;
    }

    const key = `${row.calendarId}\0${row.uid}`;
    const set = overridden.get(key) ?? new Set<number>();
    set.add(row.recurrenceId);
    overridden.set(key, set);
  }

  const overlaps = (start: number, end: number) =>
    start < to && Math.max(end, start + 1) > from;

  const found: Expanded[] = [];

  for (const row of rows) {
    const duration = row.endAt - row.startAt;

    if (row.recurrenceId !== 0 || !row.rrule) {
      if (overlaps(row.startAt, row.endAt)) {
        const master = masters.get(`${row.calendarId}\0${row.uid}`);

        found.push({
          row,
          start: row.startAt,
          end: row.endAt,
          occurrence: row.recurrenceId === 0 ? null : row.recurrenceId,
          key:
            row.recurrenceId === 0
              ? row.id
              : `${master?.id ?? row.id}:${row.recurrenceId}`,
          rrule: row.recurrenceId === 0 ? row.rrule : (master?.rrule ?? null),
        });
      }

      continue;
    }

    const series = recurring(row, row.rrule);

    if (!series) continue;

    const skipped = new Set([
      ...row.exdates,
      ...(overridden.get(`${row.calendarId}\0${row.uid}`) ?? []),
    ]);

    for (const start of startsBetween(series, from - duration, to)) {
      if (skipped.has(start) || !overlaps(start, start + duration)) continue;
      found.push({
        row,
        start,
        end: start + duration,
        occurrence: start,
        key: `${row.id}:${start}`,
      });
    }
  }

  return found.sort(
    (a, b) => a.start - b.start || a.row.title.localeCompare(b.row.title)
  );
}

/** The longest an event lasts, in days. */
const MAX_LENGTH_DAYS = 366;

/**
 * The rows of the person's calendars that `expand` needs for `[from, to)`:
 * those that may have an occurrence there, and changed occurrences moved
 * out of it, whose series would otherwise show them where they were.
 */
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
    .where(
      and(
        inArray(events.calendarId, [...calendarIds]),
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
        )
      )
    );
}

export type BookingLink = { id: string; guestName: string; guestEmail: string };

/** An occurrence as the API answers it. */
export function publicOccurrence(
  item: Expanded,
  booking: BookingLink | null = null
) {
  const { row } = item;
  const own = row.replyAddress === null;

  const answer = own
    ? null
    : (row.attendees.find((attendee) => attendee.address === row.replyAddress)
        ?.status ?? null);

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
    rrule: item.rrule === undefined ? row.rrule : item.rrule,
    status: row.status,
    busy: row.busy,
    reminders: row.reminders,
    organizer: row.organizer ?? null,
    attendees: row.attendees,
    answer,
    booking,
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
    rrule,
    reminders: [...new Set(fields.reminders)].sort((a, b) => a - b),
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

const clip = (text: string, max: number) => text.slice(0, max);

/** The words of an invitation, as long as the calendar keeps them: a backup takes no longer ones. */
export const clippedText = (
  event: Pick<IcsEvent, "title" | "description" | "location">
) => ({
  title: clip(event.title, MAX_TITLE),
  description: clip(event.description, MAX_DESCRIPTION),
  location: clip(event.location, MAX_LOCATION),
});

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

/** The zone the person's days run in. */
async function zoneOf(db: Database, userId: string) {
  const [prefs] = await db
    .select({ timeZone: preferences.timeZone })
    .from(preferences)
    .where(eq(preferences.userId, userId));

  return prefs?.timeZone ?? "UTC";
}

/** An all-day event's day, kept as midnight UTC, as the instant it begins in a zone. */
export const dayStart = (ms: number, timeZone: string) =>
  zonedToUtc(fromWallClockMs(ms), timeZone);

/**
 * The other events of the person's that overlap a time and make them busy,
 * at the instants they take: an all-day event from midnight to midnight
 * where the person is.
 */
export async function conflicts(
  db: Database,
  userId: string,
  start: number,
  end: number,
  except: { uid: string } | null = null
) {
  const own = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId));

  const timeZone = await zoneOf(db, userId);
  // All-day events are kept in UTC, up to a day off the person's.
  const from = start - DAY_MS;
  const to = end + DAY_MS;

  const rows = await rowsInRange(
    db,
    own.map((row) => row.id),
    from,
    to
  );

  const items = expand(rows, from, to).map((item) =>
    item.row.allDay
      ? {
          ...item,
          start: dayStart(item.start, timeZone),
          end: dayStart(item.end, timeZone),
        }
      : item
  );

  return items.filter(
    (item) =>
      item.row.busy &&
      item.row.status !== "cancelled" &&
      item.start < end &&
      item.end > start &&
      (except === null || item.row.uid !== except.uid) &&
      item.row.attendees.find(
        (attendee) => attendee.address === item.row.replyAddress
      )?.status !== "DECLINED"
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
