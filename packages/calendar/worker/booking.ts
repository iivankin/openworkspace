import {
  base64UrlToBytes,
  bytesToBase64Url,
  createDb,
  createId,
  deferWebhookTask,
  queueWebhookEvent,
  randomToken,
  sendPush,
  violatesUniqueConstraint,
} from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, asc, count, eq, gt, gte, isNull, lt, ne, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { BookingTypeInput } from "../shared/api.ts";
import {
  BOOKING_CANCELLED_EVENT,
  BOOKING_CREATED_EVENT,
  BOOKING_PATH,
  MAX_BOOKING_TYPES,
} from "../shared/module.ts";
import {
  DAY_MS,
  isTimeZone,
  parseIsoDate,
  wallClock,
  zonedToUtc,
} from "../shared/time.ts";
import { newUid } from "./events.ts";
import { guestMails, whenOf, writable } from "./itip.ts";
import type { ItipMail } from "./itip.ts";
import { mailboxAccessOf, sendMails } from "./mail.ts";
import { cancelling, revised } from "./scheduling.ts";
import { bookings, bookingTypes, events, preferences } from "./schema.ts";
import type { BookingTypeRow, EventRow } from "./schema.ts";
import { changedWhole, isOver, masterOf } from "./series.ts";
import type { Rows } from "./series.ts";
import { availableSlots, hostDay, slotOpen, validHours } from "./slots.ts";
import {
  CalendarError,
  conflicts,
  ownCalendar,
  seriesRows,
  setUp,
} from "./store.ts";
import { commit, ensured, fresh } from "./write.ts";

/**
 * Booking pages: the person's kinds of meetings, the free times a guest
 * sees on /book/<handle>/<slug>, and the booking itself, which goes on the
 * host's calendar as an event with the guest invited. The guest manages it
 * through a signed link in the confirmation.
 */

export const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/u;

/** Handles the pages' own paths take: /manage/<token>. */
const TAKEN_HANDLES = new Set(["manage", "assets", "api"]);

/** The booking pages' own hostname, if they have one apart from the workspace's. */
export function bookingHost(env: Env) {
  const hostname = env.BOOKING_HOSTNAME?.trim() ?? "";
  const own = URL.parse(env.IDENTITY_PROVIDER_ORIGIN)?.hostname;

  return hostname !== "" && hostname !== own ? hostname : undefined;
}

/**
 * Where links to the booking pages start, for mail and the app:
 * `https://<their hostname>`, or the workspace's `/book`.
 */
export function bookingBase(env: Env) {
  const host = bookingHost(env);

  return host === undefined
    ? `${env.IDENTITY_PROVIDER_ORIGIN}${BOOKING_PATH}`
    : `https://${host}`;
}

export function publicType(
  row: BookingTypeRow,
  base: string,
  handle: string | null
) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    location: row.location,
    duration: row.duration,
    interval: row.interval,
    bufferBefore: row.bufferBefore,
    bufferAfter: row.bufferAfter,
    notice: row.notice,
    horizon: row.horizon,
    dailyCap: row.dailyCap,
    weekly: row.weekly,
    overrides: row.overrides,
    timeZone: row.timeZone,
    calendarId: row.calendarId,
    mailboxId: row.mailboxId,
    enabled: row.enabled,
    url: handle === null ? null : `${base}/${handle}/${row.slug}`,
  };
}

export async function listTypes(db: Database, userId: string) {
  const prefs = await setUp(db, userId);

  const rows = await db
    .select()
    .from(bookingTypes)
    .where(eq(bookingTypes.userId, userId))
    .orderBy(asc(bookingTypes.createdAt));

  return { rows, handle: prefs.handle };
}

/** Saves a kind of meeting, checked: real hours and zone, the person's calendar, a mailbox they send from. */
export async function saveType(
  env: Env,
  userId: string,
  id: string | null,
  input: BookingTypeInput
) {
  const db = createDb(env.DB);
  await ownCalendar(db, userId, input.calendarId);

  if (!isTimeZone(input.timeZone)) {
    throw new CalendarError(
      "BAD_REQUEST",
      `“${input.timeZone}” isn't a time zone`
    );
  }

  for (const hours of [
    ...input.weekly.flat(),
    ...Object.values(input.overrides).flat(),
  ]) {
    if (!validHours(hours)) {
      throw new CalendarError(
        "BAD_REQUEST",
        `${hours.start}–${hours.end} isn't a range of hours`
      );
    }
  }

  for (const date of Object.keys(input.overrides)) {
    if (parseIsoDate(date) === null) {
      throw new CalendarError("BAD_REQUEST", `${date} isn't a date`);
    }
  }

  // A page whose address the person lost can still be turned off.
  if (input.mailboxId !== null && input.enabled) {
    const access = await mailboxAccessOf(env, {
      userId,
      mailboxId: input.mailboxId,
    });

    if (!access?.canSend) {
      throw new CalendarError("FORBIDDEN", "You can't send from this address");
    }
  }

  const values = {
    slug: input.slug,
    title: input.title,
    description: input.description,
    location: input.location,
    duration: input.duration,
    interval: input.interval,
    bufferBefore: input.bufferBefore,
    bufferAfter: input.bufferAfter,
    notice: input.notice,
    horizon: input.horizon,
    dailyCap: input.dailyCap,
    weekly: input.weekly.map((day) => [...day]),
    overrides: Object.fromEntries(
      Object.entries(input.overrides).map(([day, hours]) => [day, [...hours]])
    ),
    timeZone: input.timeZone,
    calendarId: input.calendarId,
    mailboxId: input.mailboxId,
    enabled: input.enabled,
  };

  try {
    if (id === null) {
      const { rows } = await listTypes(db, userId);

      if (rows.length >= MAX_BOOKING_TYPES) {
        throw new CalendarError(
          "BAD_REQUEST",
          `You can have at most ${MAX_BOOKING_TYPES} booking pages`
        );
      }

      const [row] = await db
        .insert(bookingTypes)
        .values({ ...values, id: createId("btype"), userId })
        .returning();

      if (!row) throw new Error("The booking type insert returns its row");

      return row;
    }

    const [row] = await db
      .update(bookingTypes)
      .set(values)
      .where(and(eq(bookingTypes.id, id), eq(bookingTypes.userId, userId)))
      .returning();

    if (!row) throw new CalendarError("NOT_FOUND", "Booking page not found");

    return row;
  } catch (error) {
    if (violatesUniqueConstraint(error)) {
      throw new CalendarError(
        "CONFLICT",
        `You have a booking page at /${input.slug} already`
      );
    }

    throw error;
  }
}

/** A booking page address made from a name ("Sam Lee" is "sam-lee"), or null when none fits. */
export function handleFrom(name: string) {
  const handle = name
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");

  return HANDLE.test(handle) && !TAKEN_HANDLES.has(handle) ? handle : null;
}

/**
 * The first time someone opens their booking pages: an address from their
 * name (or their email's name), free in the workspace, and two starter
 * pages, 15 and 30 minutes, both off. Never again, also after they delete
 * them. Nothing is public until they turn a page on.
 */
export async function startBookingPages(
  db: Database,
  person: { id: string; name: string; email: string },
  zone?: string
) {
  const prefs = await setUp(db, person.id);

  if (prefs.bookingStarted) return;

  // Claimed first: two tabs opening it at once make one set.
  const [claimed] = await db
    .update(preferences)
    .set({ bookingStarted: true })
    .where(
      and(
        eq(preferences.userId, person.id),
        eq(preferences.bookingStarted, false)
      )
    )
    .returning({ handle: preferences.handle });

  if (!claimed) return;

  if (claimed.handle === null) {
    const base =
      handleFrom(person.name) ?? handleFrom(person.email.split("@")[0] ?? "");

    for (const handle of base === null
      ? []
      : [base, ...[2, 3, 4, 5].map((n) => `${base.slice(0, 37)}-${n}`)]) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- the next one only if this one is taken
        await saveHandle(db, person.id, handle);
        break;
      } catch (error) {
        if (!(error instanceof CalendarError)) throw error;
      }
    }
  }

  if (prefs.defaultCalendarId === null) return;

  const weekdays = [0, 1, 2, 3, 4].map(() => [
    { start: "09:00", end: "17:00" },
  ]);

  await db
    .insert(bookingTypes)
    .values(
      [
        { slug: "15min", title: "15 minute chat", duration: 15 },
        { slug: "30min", title: "30 minute meeting", duration: 30 },
      ].map((starter) => ({
        ...starter,
        id: createId("btype"),
        userId: person.id,
        interval: starter.duration,
        notice: 240,
        horizon: 30,
        weekly: [...weekdays, [], []],
        // The device's zone until the person picks one: the calendars it
        // sets the zone with may be asked for at the same moment.
        timeZone:
          !prefs.timeZoneSet && zone !== undefined && isTimeZone(zone)
            ? zone
            : prefs.timeZone,
        calendarId: prefs.defaultCalendarId ?? "",
        enabled: false,
      }))
    )
    .onConflictDoNothing();
}

/** Sets the person's handle: lowercase letters, digits and dashes, unique in the workspace. */
export async function saveHandle(
  db: Database,
  userId: string,
  handle: string | null
) {
  if (handle !== null && !HANDLE.test(handle)) {
    throw new CalendarError(
      "BAD_REQUEST",
      "A booking link can use lowercase letters, digits and dashes (3 to 40)"
    );
  }

  if (handle !== null && TAKEN_HANDLES.has(handle)) {
    throw new CalendarError(
      "CONFLICT",
      "This booking link is taken. Try another"
    );
  }

  try {
    await db
      .update(preferences)
      .set({ handle })
      .where(eq(preferences.userId, userId));
  } catch (error) {
    if (violatesUniqueConstraint(error)) {
      throw new CalendarError(
        "CONFLICT",
        "Someone uses this booking link already"
      );
    }

    throw error;
  }
}

/** The host and kind of meeting a public page names, if it's on. */
export async function findType(
  db: Database,
  handle: string,
  slug: string | null
) {
  const [host] = await db
    .select({
      userId: preferences.userId,
      name: users.name,
      secret: preferences.bookingSecret,
    })
    .from(preferences)
    .innerJoin(users, eq(users.id, preferences.userId))
    .where(and(eq(preferences.handle, handle), eq(users.status, "active")));

  if (!host) return null;

  const types = await db
    .select()
    .from(bookingTypes)
    .where(
      and(eq(bookingTypes.userId, host.userId), eq(bookingTypes.enabled, true))
    )
    .orderBy(asc(bookingTypes.createdAt));

  return {
    host,
    types,
    type:
      slug === null ? null : (types.find((type) => type.slug === slug) ?? null),
  };
}

/** What the slots are worked out from, for a type over a range; `except` leaves one booking's event out (moving it). */
async function slotInput(
  db: Database,
  type: BookingTypeRow,
  from: number,
  to: number,
  now: number,
  except: string | null = null
) {
  const pad = (type.bufferBefore + type.bufferAfter + type.duration) * 60_000;
  const taken = await conflicts(db, type.userId, from - pad, to + pad);

  // The booking being moved leaves its own time free; its repeats, if the
  // host made it repeat, and anything else then don't.
  const busy = taken.filter(
    ({ row, occurrence }) =>
      row.id !== except || (occurrence ?? row.startAt) !== row.startAt
  );

  const booked = await db
    .select({
      typeId: bookings.typeId,
      startAt: bookings.startAt,
      endAt: bookings.endAt,
      eventId: bookings.eventId,
      bufferBefore: bookingTypes.bufferBefore,
      bufferAfter: bookingTypes.bufferAfter,
    })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .where(
      and(
        eq(bookings.hostUserId, type.userId),
        eq(bookings.status, "confirmed"),
        gte(bookings.startAt, from - 86_400_000),
        lt(bookings.startAt, to + 86_400_000)
      )
    );

  const bookedPerDay: Record<string, number> = {};
  // Bookings keep their own page's breaks too: a slot's break and theirs both fit between (as `stillFree` checks).
  const breaks: { start: number; end: number }[] = [];

  for (const booking of booked) {
    if (except !== null && booking.eventId === except) continue;
    breaks.push({
      start: booking.startAt - booking.bufferBefore * 60_000,
      end: booking.endAt + booking.bufferAfter * 60_000,
    });

    if (booking.typeId !== type.id) continue;
    const day = hostDay(booking.startAt, type.timeZone);
    bookedPerDay[day] = (bookedPerDay[day] ?? 0) + 1;
  }

  return {
    availability: {
      timeZone: type.timeZone,
      weekly: type.weekly,
      overrides: type.overrides,
    },
    rules: {
      duration: type.duration,
      interval: type.interval,
      bufferBefore: type.bufferBefore,
      bufferAfter: type.bufferAfter,
      notice: type.notice,
      horizon: type.horizon,
      dailyCap: type.dailyCap,
    },
    busy: [...busy, ...breaks],
    bookedPerDay,
    now,
  };
}

export async function slotsFor(
  db: Database,
  type: BookingTypeRow,
  from: number,
  to: number,
  except: string | null = null
) {
  const now = Date.now();

  return availableSlots({
    ...(await slotInput(db, type, from, to, now, except)),
    from,
    to,
  });
}

// Signed links: a guest's way back to their booking.

async function hmacKey(secret: string) {
  return await crypto.subtle.importKey(
    "raw",
    base64UrlToBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function hostSecret(db: Database, userId: string) {
  const [row] = await db
    .select({ secret: preferences.bookingSecret })
    .from(preferences)
    .where(eq(preferences.userId, userId));

  if (row?.secret) return row.secret;

  // Only if none is set yet: two first bookings at once sign with the same one.
  await db
    .insert(preferences)
    .values({ userId, bookingSecret: randomToken(32) })
    .onConflictDoUpdate({
      target: preferences.userId,
      set: { bookingSecret: sql`excluded.booking_secret` },
      setWhere: isNull(preferences.bookingSecret),
    });

  const [stored] = await db
    .select({ secret: preferences.bookingSecret })
    .from(preferences)
    .where(eq(preferences.userId, userId));

  if (!stored?.secret) throw new Error("No booking secret");

  return stored.secret;
}

export async function manageToken(
  db: Database,
  hostUserId: string,
  bookingId: string
) {
  const key = await hmacKey(await hostSecret(db, hostUserId));

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`booking:${bookingId}`)
  );

  return `${bookingId}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/** The booking a link names, if its signature holds. */
export async function bookingOfToken(db: Database, token: string) {
  const [bookingId, signature] = token.split(".");

  if (!bookingId || !signature || !/^[\w-]+$/u.test(signature)) return null;

  const [row] = await db
    .select({
      booking: bookings,
      type: bookingTypes,
      secret: preferences.bookingSecret,
      hostName: users.name,
    })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .innerJoin(preferences, eq(preferences.userId, bookings.hostUserId))
    .innerJoin(users, eq(users.id, bookings.hostUserId))
    .where(eq(bookings.id, bookingId));

  if (!row?.secret) return null;
  const key = await hmacKey(row.secret);
  let valid = false;

  try {
    valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlToBytes(signature),
      new TextEncoder().encode(`booking:${bookingId}`)
    );
  } catch {
    valid = false;
  }

  return valid ? row : null;
}

export type Guest = { name: string; email: string; notes: string };

/** How often a guest may move a booking. */
const MAX_MOVES = 5;

/** How many bookings one address may make with a host a day: each mails it. */
const MAX_BOOKINGS_PER_ADDRESS = 3;

/** The booking's event on the host's calendar, with the guest invited and accepted. */
function bookingEvent(
  env: Env,
  type: BookingTypeRow,
  organizer: EventRow["organizer"],
  guest: Guest,
  start: number
) {
  const now = Date.now();
  const end = start + type.duration * 60_000;

  return {
    id: createId("evt"),
    calendarId: type.calendarId,
    uid: newUid(env),
    recurrenceId: 0,
    rrule: null,
    exdates: [],
    removed: [],
    status: "confirmed",
    busy: true,
    sequence: 0,
    replyMailboxId: null,
    replyAddress: null,
    davName: null,
    createdAt: now,
    title: `${type.title} with ${guest.name}`,
    description: guest.notes,
    location: type.location,
    startAt: start,
    endAt: end,
    lastEndAt: end,
    allDay: false,
    timeZone: type.timeZone,
    reminders: [10],
    organizer,
    attendees: [{ address: guest.email, name: guest.name, status: "ACCEPTED" }],
    updatedAt: now,
  } satisfies EventRow;
}

/** The organizer a type's confirmations come from. */
async function organizerOf(env: Env, type: BookingTypeRow, hostName: string) {
  if (type.mailboxId === null) return null;

  const access = await mailboxAccessOf(env, {
    userId: type.userId,
    mailboxId: type.mailboxId,
  });

  return access?.canSend
    ? {
        address: access.address.toLowerCase(),
        name: access.personal ? hostName : access.name,
        mailboxId: type.mailboxId,
      }
    : null;
}

function confirmation(
  base: string,
  row: EventRow,
  type: BookingTypeRow,
  guest: string,
  token: string,
  moved: boolean
) {
  if (!row.organizer?.mailboxId) return [];
  const manage = `${base}/manage/${token}`;
  const host = row.organizer.name ?? row.organizer.address;

  return [
    {
      method: "REQUEST",
      userId: type.userId,
      mailboxId: row.organizer.mailboxId,
      // The guest alone: the link lets whoever has it cancel. Others the host asked are told as of any event.
      to: [guest],
      // Only the host's words: the address isn't checked, so a visitor's name
      // and notes would go from the host's mailbox to whomever they typed.
      events: [
        writable(row, {
          title: `${type.title} with ${host}`,
          description: `${type.description === "" ? "" : `${type.description}\n\n`}Cancel or pick another time: ${manage}`,
          attendees: row.attendees.map((attendee) => ({
            address: attendee.address,
            name: null,
            status: attendee.status,
            role: "REQ-PARTICIPANT",
          })),
          url: manage,
        }),
      ],
      lead: moved
        ? `Your booking moved: ${type.title} with ${row.organizer.name ?? row.organizer.address}, ${whenOf(row)}.`
        : `You're booked: ${type.title} with ${row.organizer.name ?? row.organizer.address}, ${whenOf(row)}.`,
      subject: `${moved ? "Moved" : "Booked"}: ${type.title}, ${whenOf(row)}`,
    } satisfies ItipMail,
  ];
}

type WebhookData = Extract<
  Parameters<typeof queueWebhookEvent>[1]["source"],
  { kind: "data" }
>["data"];

function announce(env: Env, eventType: string, data: WebhookData) {
  deferWebhookTask((eventId) =>
    queueWebhookEvent(env, {
      eventId,
      eventType,
      occurredAt: Date.now(),
      source: { kind: "data", data },
    })
  );
}

/** How long a booking (the guest's name, email and notes) is kept after its meeting ends. */
export const BOOKING_RETENTION_DAYS = 30;

/**
 * On core's hourly run: bookings whose meeting ended over
 * `BOOKING_RETENTION_DAYS` ago go, cancelled ones too. Their events stay
 * on the host's calendar as any other event.
 */
export async function pruneBookings(env: Env, now = Date.now()) {
  await createDb(env.DB)
    .delete(bookings)
    .where(lt(bookings.endAt, now - BOOKING_RETENTION_DAYS * DAY_MS));
}

/** The instants the day `ms` falls on in `timeZone` runs between. */
function dayAround(ms: number, timeZone: string) {
  const day = parseIsoDate(hostDay(ms, timeZone)) ?? 0;

  const midnight = (date: number) => {
    const { year, month, day: dom } = wallClock(date, "UTC");

    return zonedToUtc(
      { year, month, day: dom, hour: 0, minute: 0, second: 0 },
      timeZone
    );
  };

  return { start: midnight(day), end: midnight(day + DAY_MS) };
}

/**
 * The SQL condition a booking's write needs, checked in the same
 * statement: no other confirmed booking of the host's overlaps it, each
 * with its own page's breaks, and its day has room under the type's daily cap. `except`
 * is the booking being moved.
 */
function stillFree(
  type: BookingTypeRow,
  hostUserId: string,
  start: number,
  end: number,
  except: string | null
) {
  const before = type.bufferBefore * 60_000;
  const after = type.bufferAfter * 60_000;
  const other = except === null ? sql`` : sql`AND id != ${except}`;

  const overlap = sql`NOT EXISTS (
    SELECT 1 FROM calendar_bookings AS other
    INNER JOIN calendar_booking_types AS page ON page.id = other.type_id
    WHERE other.host_user_id = ${hostUserId} AND other.status = 'confirmed'
      ${except === null ? sql`` : sql`AND other.id != ${except}`}
      AND other.start_at - page.buffer_before * 60000 < ${end + after}
      AND other.end_at + page.buffer_after * 60000 > ${start - before}
  )`;

  if (type.dailyCap === null) return overlap;
  const day = dayAround(start, type.timeZone);

  return sql`${overlap} AND (
    SELECT count(*) FROM calendar_bookings
    WHERE type_id = ${type.id} AND status = 'confirmed' ${other}
      AND start_at >= ${day.start} AND start_at < ${day.end}
  ) < ${type.dailyCap}`;
}

/**
 * Books a time: checked again against the host's calendar, then written so
 * that two guests racing for one time, or for the last one of a day under
 * the cap, can't both get it (`stillFree`).
 */
export async function book(
  env: Env,
  base: string,
  found: { host: { userId: string; name: string }; type: BookingTypeRow },
  guest: Guest,
  start: number
) {
  const db = createDb(env.DB);
  const { type, host } = found;
  const input = await slotInput(db, type, start, start + 1, Date.now());

  if (!slotOpen(input, start)) {
    throw new CalendarError(
      "CONFLICT",
      "This time was just taken. Pick another one."
    );
  }

  // Cancelled ones count: book and cancel would mail the address again and again.
  const [recent] = await db
    .select({ count: count() })
    .from(bookings)
    .where(
      and(
        eq(bookings.hostUserId, host.userId),
        eq(bookings.guestEmail, guest.email),
        gt(bookings.createdAt, Date.now() - DAY_MS)
      )
    );

  if ((recent?.count ?? 0) >= MAX_BOOKINGS_PER_ADDRESS) {
    throw new CalendarError(
      "CONFLICT",
      "This address has booked several times today. Try again tomorrow."
    );
  }

  const organizer = await organizerOf(env, type, host.name);
  const values = bookingEvent(env, type, organizer, guest, start);
  const bookingId = createId("bkg");
  const token = await manageToken(db, host.userId, bookingId);

  const booked = sql`EXISTS (SELECT 1 FROM calendar_bookings WHERE id = ${bookingId})`;

  // One batch, so one transaction: the event, the booking if the time is
  // still free and the day under the cap, and the event taken out again
  // if the booking wasn't. No one sees a booking
  // without its event, or the other way round.
  const [, inserted] = await db.batch([
    db.insert(events).values(values),
    db
      .insert(bookings)
      // Every column, in the table's order, as Drizzle asks.
      .select((qb) =>
        qb
          .select({
            id: sql`${bookingId}`.as("id"),
            typeId: sql`${type.id}`.as("type_id"),
            hostUserId: sql`${host.userId}`.as("host_user_id"),
            eventId: sql`${values.id}`.as("event_id"),
            guestName: sql`${guest.name}`.as("guest_name"),
            guestEmail: sql`${guest.email}`.as("guest_email"),
            notes: sql`${guest.notes}`.as("notes"),
            startAt: sql`${values.startAt}`.as("start_at"),
            endAt: sql`${values.endAt}`.as("end_at"),
            status: sql`'confirmed'`.as("status"),
            moves: sql`0`.as("moves"),
            createdAt: sql`(unixepoch() * 1000)`.as("created_at"),
          })
          .from(sql`(SELECT 1)`)
          .where(
            stillFree(type, host.userId, values.startAt, values.endAt, null)
          )
      )
      .returning({ id: bookings.id }),
    db.delete(events).where(and(eq(events.id, values.id), sql`NOT ${booked}`)),
  ]);

  if (inserted.length === 0) {
    throw new CalendarError(
      "CONFLICT",
      "This time was just taken. Pick another one."
    );
  }

  await sendMails(
    env,
    confirmation(base, values, type, guest.email, token, false)
  );
  await sendPush(env, host.userId, {
    title: `${guest.name} booked ${type.title}`,
    body: whenOf(values),
    url: `/calendar?date=${hostDay(start, type.timeZone)}&dialog=event:${values.id}`,
    tag: `booking-${bookingId}`,
  });
  announce(env, BOOKING_CREATED_EVENT, {
    booking: {
      id: bookingId,
      start: new Date(start).toISOString(),
      end: new Date(values.endAt).toISOString(),
    },
    type: { id: type.id, title: type.title, slug: type.slug },
    host: { id: host.userId, name: host.name },
    guest: { name: guest.name, email: guest.email },
  });

  return { bookingId, token };
}

/**
 * Cancels a booking: its event goes, and the other side hears of it.
 * `removed` are the event's rows as they were, when it went already (a
 * CalDAV app deleted it).
 */
export const cancelBooking = (
  env: Env,
  bookingId: string,
  by: "guest" | "host",
  options: CancelOptions = {}
) => fresh((attempt) => cancelOnce(env, bookingId, by, options, attempt > 0));

type CancelOptions = {
  readonly removed?: Rows;
  /** What else is done with it, or not at all. */
  readonly also?: readonly BatchItem<"sqlite">[];
};

async function cancelOnce(
  env: Env,
  bookingId: string,
  by: "guest" | "host",
  { removed = [], also = [] }: CancelOptions,
  again: boolean
) {
  const db = createDb(env.DB);

  const [row] = await db
    .select({ booking: bookings, type: bookingTypes, hostName: users.name })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .innerJoin(users, eq(users.id, bookings.hostUserId))
    .where(and(eq(bookings.id, bookingId), ne(bookings.status, "cancelled")));

  // Cancelled from the other side at the same moment: announced there.
  if (!row && again) return;

  if (!row) throw new CalendarError("NOT_FOUND", "Booking not found");
  const { booking, type } = row;

  const [stored] = booking.eventId
    ? await db.select().from(events).where(eq(events.id, booking.eventId))
    : [];

  // Its changed repeats too, if the host made it repeat.
  const rows = stored
    ? await seriesRows(db, stored.calendarId, stored.uid)
    : removed;

  const event = stored ?? masterOf(rows) ?? rows[0];

  await commit(env, {
    changes: stored ? [{ before: rows, after: [] }] : [],
    mails: () => [
      ...(by === "host" && event?.organizer?.mailboxId && !isOver(event)
        ? [
            {
              method: "CANCEL" as const,
              userId: type.userId,
              mailboxId: event.organizer.mailboxId,
              to: [booking.guestEmail],
              events: [
                writable(event, {
                  status: "cancelled",
                  sequence: cancelling(rows),
                  updatedAt: Date.now(),
                }),
              ],
              lead: `${row.hostName} cancelled ${type.title}, ${whenOf(event)}.`,
              subject: `Cancelled: ${type.title}, ${whenOf(event)}`,
            },
          ]
        : []),
      // Others the host asked to it hear too, whoever cancels.
      ...guestMails(
        type.userId,
        { before: rows, after: [] },
        new Set([booking.guestEmail])
      ),
    ],
    also: [
      ensured(
        db,
        sql`EXISTS (SELECT 1 FROM calendar_bookings WHERE id = ${booking.id} AND status = 'confirmed')`
      ),
      db
        .update(bookings)
        .set({ status: "cancelled" })
        .where(eq(bookings.id, booking.id)),
      ...also,
    ],
  });

  if (by === "guest") {
    await sendPush(env, booking.hostUserId, {
      title: `${booking.guestName} cancelled ${type.title}`,
      body: event ? whenOf(event) : "",
      url: "/calendar",
      tag: `booking-${booking.id}`,
    });
  }

  announce(env, BOOKING_CANCELLED_EVENT, {
    booking: {
      id: booking.id,
      start: new Date(booking.startAt).toISOString(),
      end: new Date(booking.endAt).toISOString(),
    },
    type: { id: type.id, title: type.title, slug: type.slug },
    cancelledBy: by,
    guest: { name: booking.guestName, email: booking.guestEmail },
  });
}

/** Moves a booking to another free time; the guest gets the updated invitation. */
export const moveBooking = (
  env: Env,
  base: string,
  token: string,
  start: number
) => fresh(() => moveOnce(env, base, token, start));

async function moveOnce(env: Env, base: string, token: string, start: number) {
  const db = createDb(env.DB);
  const found = await bookingOfToken(db, token);

  if (!found || found.booking.status !== "confirmed") {
    throw new CalendarError("NOT_FOUND", "Booking not found");
  }

  const { booking, type } = found;

  // As cancelling: a meeting that began is the host's to change.
  if (booking.startAt <= Date.now()) {
    throw new CalendarError("CONFLICT", "This booking has started already.");
  }

  // Each move mails the guest's address, which no one checked.
  if (booking.moves >= MAX_MOVES) {
    throw new CalendarError(
      "CONFLICT",
      "This booking was moved too many times. Ask the host for another time."
    );
  }

  const input = await slotInput(
    db,
    type,
    start,
    start + 1,
    Date.now(),
    booking.eventId
  );

  if (!slotOpen(input, start)) {
    throw new CalendarError(
      "CONFLICT",
      "This time was just taken. Pick another one."
    );
  }

  // As long as it is: the host may have given it more time than the type.
  const end = start + (booking.endAt - booking.startAt);
  const after = type.bufferAfter * 60_000;
  const typeEnd = start + type.duration * 60_000;

  const [own] = booking.eventId
    ? await db.select().from(events).where(eq(events.id, booking.eventId))
    : [];

  // The slot was checked for the type's length; the time beyond it is checked here.
  if (end > typeEnd) {
    const beyond = await conflicts(
      db,
      type.userId,
      typeEnd,
      end + after,
      own ?? null
    );

    if (beyond.length > 0) {
      throw new CalendarError(
        "CONFLICT",
        "This time was just taken. Pick another one."
      );
    }
  }

  // One the host made repeat moves whole, as when the host moves every event.
  const rows = own ? await seriesRows(db, own.calendarId, own.uid) : [];

  const { saved } = await commit(env, {
    changes: own
      ? [
          revised(
            {
              before: rows,
              after: changedWhole(rows, { ...own, startAt: start, endAt: end }),
            },
            booking.guestEmail
          ),
        ]
      : [],
    mails: ([change]) => {
      const moved = change && masterOf(change.after);

      return change && moved
        ? [
            ...confirmation(base, moved, type, booking.guestEmail, token, true),
            ...guestMails(type.userId, change, new Set([booking.guestEmail])),
          ]
        : [];
    },
    also: [
      // As in book(): a guest who books the time meanwhile wins, and this is tried again.
      ensured(
        db,
        sql`EXISTS (SELECT 1 FROM calendar_bookings WHERE id = ${booking.id} AND status = 'confirmed' AND moves = ${booking.moves})
          AND ${stillFree(type, booking.hostUserId, start, end, booking.id)}`
      ),
      db
        .update(bookings)
        .set({ startAt: start, endAt: end, moves: booking.moves + 1 })
        .where(eq(bookings.id, booking.id)),
    ],
  });

  const event = saved[0] && masterOf(saved[0].after);

  await sendPush(env, booking.hostUserId, {
    title: `${booking.guestName} moved ${type.title}`,
    body: event ? whenOf(event) : "",
    url: `/calendar?date=${hostDay(start, type.timeZone)}`,
    tag: `booking-${booking.id}`,
  });
}

/** The person's upcoming bookings. */
export async function upcomingBookings(db: Database, userId: string) {
  return await db
    .select({ booking: bookings, typeTitle: bookingTypes.title })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .where(
      and(
        eq(bookings.hostUserId, userId),
        eq(bookings.status, "confirmed"),
        gt(bookings.endAt, Date.now())
      )
    )
    .orderBy(asc(bookings.startAt))
    .limit(100);
}
