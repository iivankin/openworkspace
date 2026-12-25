import {
  base64UrlToBytes,
  bytesToBase64Url,
  createDb,
  createId,
  deferWebhookTask,
  inJsonList,
  queueWebhookEvent,
  randomToken,
  sendPush,
} from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teams, users } from "@open-workspace/core/schema";
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  isNull,
  lt,
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  BOOKING_CANCELLED_EVENT,
  BOOKING_CREATED_EVENT,
  HOST_ADDRESS,
  MAX_TITLE,
} from "../shared/module.ts";
import { DAY_MS, parseIsoDate, wallClock, zonedToUtc } from "../shared/time.ts";
import { bookingBase, hostsOf, teamPeople } from "./booking-types.ts";
import type { Host } from "./booking-types.ts";
import { newUid } from "./events.ts";
import { guestMails, whenOf, writable } from "./itip.ts";
import type { ItipMail } from "./itip.ts";
import { mailboxAccessOf, sendingMailboxes, sendMails } from "./mail.ts";
import { cancelling, revised } from "./scheduling.ts";
import { bookings, bookingTypes, events, preferences } from "./schema.ts";
import type { BookingTypeRow, EventRow } from "./schema.ts";
import { changedWhole, isOver, masterOf } from "./series.ts";
import type { Change, Rows } from "./series.ts";
import { availableSlots, hostDay, slotOpen } from "./slots.ts";
import {
  busyWith,
  CalendarError,
  hostedBy,
  hostIdsOf,
  seriesRows,
  setUp,
} from "./store.ts";
import { commit, ensured, fresh } from "./write.ts";

/**
 * Bookings: the free times a guest sees on /book/<handle>/<slug>, and the
 * booking itself, which goes on a calendar as an event with the guest
 * invited. The guest manages it through a signed link in the confirmation.
 *
 * A booking has its hosts: the person whose page it is, whoever of a team
 * takes it, or several of the team together (booking-types.ts). It keeps
 * them when it's moved. Everything here asks "are these hosts free", so a
 * person's page and a team's go the same way.
 */

/** What the slots are worked out from, for each of some groups of hosts who'd have the meeting together; `except` leaves one booking's event out (moving it). */
async function slotInputs(
  db: Database,
  type: BookingTypeRow,
  groups: readonly (readonly string[])[],
  from: number,
  to: number,
  except: string | null = null
) {
  const now = Date.now();
  const pad = (type.bufferBefore + type.bufferAfter + type.duration) * 60_000;
  const everyone = [...new Set(groups.flat())];

  const [taken, booked] = await Promise.all([
    busyWith(db, everyone, from - pad, to + pad),
    db
      .select({
        booking: bookings,
        bufferBefore: bookingTypes.bufferBefore,
        bufferAfter: bookingTypes.bufferAfter,
      })
      .from(bookings)
      .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
      .where(
        and(
          or(eq(bookings.typeId, type.id), hostedBy(everyone)),
          eq(bookings.status, "confirmed"),
          gte(bookings.startAt, from - DAY_MS),
          lt(bookings.startAt, to + DAY_MS)
        )
      ),
  ]);

  const others = booked.filter(
    ({ booking }) => except === null || booking.eventId !== except
  );

  // Whoever hosts them: the cap is the page's.
  const bookedPerDay: Record<string, number> = {};

  for (const { booking } of others) {
    if (booking.typeId !== type.id) continue;
    const day = hostDay(booking.startAt, type.timeZone);
    bookedPerDay[day] = (bookedPerDay[day] ?? 0) + 1;
  }

  return groups.map((hosts) => ({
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
    busy: [
      // The booking being moved leaves its own time free; its repeats, if
      // the host made it repeat, and anything else then don't.
      ...hosts
        .flatMap((host) => taken.get(host) ?? [])
        .filter(
          ({ row, occurrence }) =>
            row.id !== except || (occurrence ?? row.startAt) !== row.startAt
        ),
      // Bookings keep their own page's breaks too: a slot's break and theirs
      // both fit between (as `stillFree` checks).
      ...others.flatMap(({ booking, bufferBefore, bufferAfter }) =>
        hostIdsOf(booking).some((host) => hosts.includes(host))
          ? [
              {
                start: booking.startAt - bufferBefore * 60_000,
                end: booking.endAt + bufferAfter * 60_000,
              },
            ]
          : []
      ),
    ],
    bookedPerDay,
    now,
  }));
}

/** The hosts who'd have a meeting of this page together: any one of them, or all. */
const groupsOf = (type: BookingTypeRow, hosts: readonly Host[]) =>
  type.hosting === "all"
    ? hosts.length === 0
      ? []
      : [hosts]
    : hosts.map((host) => [host]);

const idsOf = (hosts: readonly Host[]) => hosts.map((host) => host.id);

/** The times a page offers; for a booking being moved, those its own hosts are free. */
export async function slotsFor(
  db: Database,
  type: BookingTypeRow,
  from: number,
  to: number,
  moving: typeof bookings.$inferSelect | null = null
) {
  const groups = moving
    ? [hostIdsOf(moving)]
    : groupsOf(type, await hostsOf(db, type)).map(idsOf);

  const inputs = await slotInputs(
    db,
    type,
    groups,
    from,
    to,
    moving?.eventId ?? null
  );

  return [
    ...new Set(
      inputs.flatMap((input) => availableSlots({ ...input, from, to }))
    ),
  ].sort((a, b) => a - b);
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

/** Whom a booking is with, as its guest is told: its host, or the team when all host it. */
const hostName = sql<string>`CASE WHEN ${bookingTypes.hosting} = 'all' THEN ${teams.name} ELSE ${users.name} END`;

/** The booking a link names, if its signature holds. */
export async function bookingOfToken(db: Database, token: string) {
  const [bookingId, signature] = token.split(".");

  if (!bookingId || !signature || !/^[\w-]+$/u.test(signature)) return null;

  const [row] = await db
    .select({
      booking: bookings,
      type: bookingTypes,
      secret: preferences.bookingSecret,
      hostName,
    })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .innerJoin(preferences, eq(preferences.userId, bookings.hostUserId))
    .innerJoin(users, eq(users.id, bookings.hostUserId))
    .leftJoin(teams, eq(teams.id, bookingTypes.teamId))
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

/** The names of a booking's hosts. */
export async function hostNames(
  db: Database,
  booking: typeof bookings.$inferSelect
) {
  const ids = hostIdsOf(booking);

  const people = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inJsonList(users.id, ids));

  return ids.flatMap(
    (id) => people.find((person) => person.id === id)?.name ?? []
  );
}

export type Guest = {
  name: string;
  email: string;
  notes: string;
  /** Where they picked the time: their mail says it there. */
  timeZone: string;
};

/** How often a guest may move a booking. */
const MAX_MOVES = 5;

/** How many bookings one address may make with a person or a team a day: each mails it. */
const MAX_BOOKINGS_PER_ADDRESS = 3;

/** What a booking's event is called, as long as an event's title may be. */
const bookingTitle = (type: BookingTypeRow, guestName: string) =>
  `${type.title} with ${guestName}`.slice(0, MAX_TITLE).trimEnd();

/** The booking's event, with the guest invited and accepted. */
function bookingEvent(
  env: Env,
  type: BookingTypeRow,
  calendarId: string,
  organizer: EventRow["organizer"],
  guest: Guest,
  start: number
) {
  const now = Date.now();
  const end = start + type.duration * 60_000;

  return {
    id: createId("evt"),
    calendarId,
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
    title: bookingTitle(type, guest.name),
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

/**
 * Who sends mail about a booking from a mailbox: its host, or, from a
 * team's address the host may not send from, someone else on the team who
 * may. Null when no one may.
 */
async function senderOf(
  env: Env,
  type: BookingTypeRow,
  hostIds: readonly string[],
  mailboxId: string
) {
  const team =
    type.teamId === null ? [] : await teamPeople(createDb(env.DB), type.teamId);

  for (const userId of new Set([...hostIds, ...idsOf(team)])) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- the first who may, nearly always the host
    const access = await mailboxAccessOf(env, { userId, mailboxId });

    if (access?.canSend) return { userId, access };
  }

  return null;
}

/** What a page's confirmations come from, and who sends them; null when it emails no one, or can't any more. */
async function organizerOf(
  env: Env,
  type: BookingTypeRow,
  hosts: readonly Host[]
) {
  const [lead] = hosts;

  if (type.mailboxId === null || !lead) return null;

  const mailboxId =
    type.mailboxId === HOST_ADDRESS
      ? (await sendingMailboxes(env, lead.id)).find(
          (mailbox) => mailbox.personal
        )?.mailboxId
      : type.mailboxId;

  const sender =
    mailboxId === undefined
      ? null
      : await senderOf(env, type, idsOf(hosts), mailboxId);

  return (
    sender && {
      userId: sender.userId,
      organizer: {
        address: sender.access.address.toLowerCase(),
        name: sender.access.personal ? lead.name : sender.access.name,
        mailboxId: sender.access.mailboxId,
      },
    }
  );
}

/**
 * A booked event as its guest gets it. Only the host's words: the address
 * isn't checked, so a visitor's name and notes would go from the host's
 * mailbox to whomever they typed.
 */
function forGuest(row: EventRow, type: BookingTypeRow, host: string) {
  return writable(row, {
    title: `${type.title} with ${host}`,
    description: type.description,
    attendees: row.attendees.map((attendee) => ({
      address: attendee.address,
      name: null,
      status: attendee.status,
      role: "REQ-PARTICIPANT",
    })),
  });
}

const NEWS = {
  booked: ["Booked", "You're booked"],
  moved: ["Moved", "Your booking moved"],
  changed: ["Changed", "Your booking changed"],
} as const;

function confirmation(
  base: string,
  /** Who sends it. */
  userId: string,
  row: EventRow,
  type: BookingTypeRow,
  /** Whom it's with. */
  host: string,
  guest: Pick<Guest, "email" | "timeZone">,
  token: string,
  news: keyof typeof NEWS,
  /** The host's own words for the event, where they changed them. */
  { title, description }: { title?: string; description?: string } = {}
) {
  if (!row.organizer?.mailboxId) return [];
  const { timeZone } = guest;
  const on = whenOf({ ...row, timeZone });
  const manage = `${base}/manage/${token}`;
  const event = forGuest(row, type, host);
  const named = title ?? event.title;
  const about = description ?? event.description;
  const [subject, lead] = NEWS[news];

  return [
    {
      method: "REQUEST",
      userId,
      mailboxId: row.organizer.mailboxId,
      // The guest alone: the link lets whoever has it cancel. Others the host asked are told as of any event.
      to: [guest.email],
      timeZone,
      events: [
        {
          ...event,
          title: named,
          description: `${about === "" ? "" : `${about}\n\n`}Cancel or pick another time: ${manage}`,
          url: manage,
        },
      ],
      lead: `${lead}: ${named}, ${on}.`,
      subject: `${subject}: ${title ?? type.title}, ${on}`,
    } satisfies ItipMail,
  ];
}

/**
 * What the guests hear of the host's change to an event (`rows` before it),
 * as `guestMails`. The guest who booked it gets it as their confirmation
 * was: the time where they are, and the link to cancel or move it. One the
 * host made repeat is an event like any other by then.
 */
export async function hostChangeMails(
  env: Env,
  db: Database,
  userId: string,
  rows: Rows
) {
  const event = masterOf(rows);

  const [booked] =
    event && event.attendees.length > 0
      ? await db
          .select({ booking: bookings, type: bookingTypes, hostName })
          .from(bookings)
          .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
          .innerJoin(users, eq(users.id, bookings.hostUserId))
          .leftJoin(teams, eq(teams.id, bookingTypes.teamId))
          .where(
            and(
              eq(bookings.eventId, event.id),
              eq(bookings.status, "confirmed")
            )
          )
      : [];

  if (!event || !booked) {
    return (change: Change, quiet?: ReadonlySet<string>) =>
      guestMails(userId, change, quiet);
  }

  const { booking, type } = booked;
  const token = await manageToken(db, booking.hostUserId, booking.id);

  return (change: Change, quiet: ReadonlySet<string> = new Set()) => {
    const mails = guestMails(userId, change, quiet);
    const now = masterOf(change.after);

    const heard = mails.some(
      (mail) =>
        mail.method === "REQUEST" && mail.to.includes(booking.guestEmail)
    );

    if (!now || now.rrule !== null || !heard) return mails;

    return [
      ...confirmation(
        bookingBase(env),
        userId,
        now,
        type,
        booked.hostName,
        {
          email: booking.guestEmail,
          timeZone: booking.guestTimeZone ?? type.timeZone,
        },
        token,
        now.startAt === event.startAt && now.endAt === event.endAt
          ? "changed"
          : "moved",
        {
          ...(now.title !== bookingTitle(type, booking.guestName) && {
            title: now.title,
          }),
          ...(now.description !== booking.notes && {
            description: now.description,
          }),
        }
      ),
      ...guestMails(userId, change, new Set([...quiet, booking.guestEmail])),
    ];
  };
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
 * statement: no other confirmed booking of its hosts' overlaps it, each
 * with its own page's breaks, and its day has room under the type's daily cap. `except`
 * is the booking being moved.
 */
function stillFree(
  type: BookingTypeRow,
  hostIds: readonly string[],
  start: number,
  end: number,
  except: string | null
) {
  const hosts = sql`(SELECT value FROM json_each(${JSON.stringify(hostIds)}))`;
  const before = type.bufferBefore * 60_000;
  const after = type.bufferAfter * 60_000;
  const other = except === null ? sql`` : sql`AND id != ${except}`;

  const overlap = sql`NOT EXISTS (
    SELECT 1 FROM calendar_bookings AS other
    INNER JOIN calendar_booking_types AS page ON page.id = other.type_id
    WHERE other.status = 'confirmed'
      AND (other.host_user_id IN ${hosts} OR EXISTS (
        SELECT 1 FROM json_each(other.co_host_ids) AS host WHERE host.value IN ${hosts}
      ))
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

const TAKEN = "This time was just taken. Pick another one.";

/**
 * The free hosts of a page any of them takes, in the order they're offered
 * the meeting: whoever has the fewest from this page (those to come and of
 * the last weeks, as bookings are kept), and of those, whose last one was
 * booked longest ago.
 */
async function fairest(
  db: Database,
  type: BookingTypeRow,
  free: readonly (readonly Host[])[]
) {
  if (free.length < 2) return free;

  const rows = await db
    .select({
      hostUserId: bookings.hostUserId,
      count: count(),
      last: max(bookings.createdAt),
    })
    .from(bookings)
    .where(and(eq(bookings.typeId, type.id), eq(bookings.status, "confirmed")))
    .groupBy(bookings.hostUserId);

  const load = (hosts: readonly Host[]) => {
    const row = rows.find((item) => item.hostUserId === hosts[0]?.id);

    return { count: row?.count ?? 0, last: row?.last ?? 0 };
  };

  return [...free].sort((a, b) => {
    const [one, other] = [load(a), load(b)];

    return one.count - other.count || one.last - other.last;
  });
}

/**
 * Books a time: checked again against the hosts' calendars, then written so
 * that two guests racing for one time, or for the last one of a day under
 * the cap, can't both get it (`stillFree`). On a page any host takes, one
 * who was just booked leaves it to the next who's free.
 */
export async function book(
  env: Env,
  base: string,
  found: { type: BookingTypeRow; name: string },
  guest: Guest,
  start: number
) {
  const db = createDb(env.DB);
  const { type } = found;
  const groups = groupsOf(type, await hostsOf(db, type));

  const inputs = await slotInputs(
    db,
    type,
    groups.map(idsOf),
    start,
    start + 1
  );

  const free = groups.filter((_, index) => {
    const input = inputs[index];

    return input !== undefined && slotOpen(input, start);
  });

  if (free.length === 0) throw new CalendarError("CONFLICT", TAKEN);

  // Cancelled ones count: book and cancel would mail the address again and again.
  const [recent] = await db
    .select({ count: count() })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .where(
      and(
        type.teamId === null
          ? eq(bookingTypes.userId, type.userId ?? "")
          : eq(bookingTypes.teamId, type.teamId),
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

  for (const hosts of await fairest(db, type, free)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- the next host only if this one was just booked
    const booked = await bookWith(env, base, found, hosts, guest, start);

    if (booked) return booked;
  }

  throw new CalendarError("CONFLICT", TAKEN);
}

/** Books a time with these hosts, and tells everyone; null when one of them, or the day, was just taken. */
async function bookWith(
  env: Env,
  base: string,
  { type, name }: { type: BookingTypeRow; name: string },
  hosts: readonly Host[],
  guest: Guest,
  start: number
) {
  const [host, ...coHosts] = hosts;

  if (!host) return null;
  const db = createDb(env.DB);
  const { defaultCalendarId } = await setUp(db, host.id);
  const calendarId = type.calendarId ?? defaultCalendarId;

  if (calendarId === null) throw new Error("setUp gives a default calendar");

  const sender = await organizerOf(env, type, hosts);

  const values = bookingEvent(
    env,
    type,
    calendarId,
    sender?.organizer ?? null,
    guest,
    start
  );

  const bookingId = createId("bkg");
  const token = await manageToken(db, host.id, bookingId);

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
            hostUserId: sql`${host.id}`.as("host_user_id"),
            coHostIds: sql`${JSON.stringify(idsOf(coHosts))}`.as("co_host_ids"),
            eventId: sql`${values.id}`.as("event_id"),
            guestName: sql`${guest.name}`.as("guest_name"),
            guestEmail: sql`${guest.email}`.as("guest_email"),
            guestTimeZone: sql`${guest.timeZone}`.as("guest_time_zone"),
            notes: sql`${guest.notes}`.as("notes"),
            startAt: sql`${values.startAt}`.as("start_at"),
            endAt: sql`${values.endAt}`.as("end_at"),
            status: sql`'confirmed'`.as("status"),
            moves: sql`0`.as("moves"),
            createdAt: sql`(unixepoch() * 1000)`.as("created_at"),
          })
          .from(sql`(SELECT 1)`)
          .where(
            stillFree(type, idsOf(hosts), values.startAt, values.endAt, null)
          )
      )
      .returning({ id: bookings.id }),
    db.delete(events).where(and(eq(events.id, values.id), sql`NOT ${booked}`)),
  ]);

  if (inserted.length === 0) return null;

  if (sender) {
    await sendMails(
      env,
      confirmation(
        base,
        sender.userId,
        values,
        type,
        type.hosting === "all" ? name : host.name,
        guest,
        token,
        "booked"
      )
    );
  }

  await tellHosts(env, idsOf(hosts), {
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
    team: type.teamId === null ? null : { id: type.teamId, name },
    hosts: hosts.map(({ id, name: called }) => ({ id, name: called })),
    guest: { name: guest.name, email: guest.email },
  });

  return { bookingId, token };
}

const tellHosts = (
  env: Env,
  hostIds: readonly string[],
  notice: Parameters<typeof sendPush>[2]
) => Promise.all(hostIds.map((userId) => sendPush(env, userId, notice)));

/** Who cancels a booking: its guest, or someone in the workspace, by their id. */
export type CancelledBy = "guest" | { readonly host: string };

/**
 * Cancels a booking: its event goes, and the other side hears of it.
 * `removed` are the event's rows as they were, when it went already (a
 * CalDAV app deleted it).
 */
export const cancelBooking = (
  env: Env,
  bookingId: string,
  by: CancelledBy,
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
  by: CancelledBy,
  { removed = [], also = [] }: CancelOptions,
  again: boolean
) {
  const db = createDb(env.DB);

  const [row] = await db
    .select({ booking: bookings, type: bookingTypes, hostName })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .innerJoin(users, eq(users.id, bookings.hostUserId))
    .leftJoin(teams, eq(teams.id, bookingTypes.teamId))
    .where(and(eq(bookings.id, bookingId), ne(bookings.status, "cancelled")));

  // Cancelled from the other side at the same moment: announced there.
  if (!row && again) return;

  if (!row) throw new CalendarError("NOT_FOUND", "Booking not found");
  const { booking, type } = row;
  const guestZone = booking.guestTimeZone ?? type.timeZone;

  const [stored] = booking.eventId
    ? await db.select().from(events).where(eq(events.id, booking.eventId))
    : [];

  // Its changed repeats too, if the host made it repeat.
  const rows = stored
    ? await seriesRows(db, stored.calendarId, stored.uid)
    : removed;

  const event = stored ?? masterOf(rows) ?? rows[0];
  const hosts = hostIdsOf(booking);
  const mailboxId = event?.organizer?.mailboxId ?? null;

  const sender =
    mailboxId === null ? null : await senderOf(env, type, hosts, mailboxId);

  const userId = sender?.userId ?? booking.hostUserId;

  await commit(env, {
    changes: stored ? [{ before: rows, after: [] }] : [],
    mails: () => [
      // Whoever cancels: it's on the guest's own calendar too.
      ...(event && mailboxId !== null && !isOver(event)
        ? [
            {
              method: "CANCEL" as const,
              userId,
              mailboxId,
              to: [booking.guestEmail],
              timeZone: guestZone,
              events: [
                {
                  ...forGuest(event, type, row.hostName),
                  status: "cancelled" as const,
                  sequence: cancelling(rows),
                  updatedAt: Date.now(),
                },
              ],
              lead: `${by === "guest" ? "You" : row.hostName} cancelled ${type.title}, ${whenOf({ ...event, timeZone: guestZone })}.`,
              subject: `Cancelled: ${type.title}, ${whenOf({ ...event, timeZone: guestZone })}`,
            },
          ]
        : []),
      // Others the host asked to it hear too, whoever cancels.
      ...guestMails(
        userId,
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

  // Whoever cancelled knows; the others who host it don't.
  await tellHosts(
    env,
    hosts.filter((host) => by === "guest" || host !== by.host),
    {
      title:
        by === "guest"
          ? `${booking.guestName} cancelled ${type.title}`
          : `${type.title} with ${booking.guestName} is cancelled`,
      body: event ? whenOf(event) : "",
      url: "/calendar",
      tag: `booking-${booking.id}`,
    }
  );

  announce(env, BOOKING_CANCELLED_EVENT, {
    booking: {
      id: booking.id,
      start: new Date(booking.startAt).toISOString(),
      end: new Date(booking.endAt).toISOString(),
    },
    type: { id: type.id, title: type.title, slug: type.slug },
    cancelledBy: by === "guest" ? "guest" : "host",
    guest: { name: booking.guestName, email: booking.guestEmail },
  });
}

/** Moves a booking to another free time; the guest gets the updated invitation. */
export const moveBooking = (
  env: Env,
  base: string,
  token: string,
  start: number,
  /** Where the guest picked it, if the page knew. */
  timeZone: string | null
) => fresh(() => moveOnce(env, base, token, start, timeZone));

async function moveOnce(
  env: Env,
  base: string,
  token: string,
  start: number,
  pickedIn: string | null
) {
  const db = createDb(env.DB);
  const found = await bookingOfToken(db, token);

  if (!found || found.booking.status !== "confirmed") {
    throw new CalendarError("NOT_FOUND", "Booking not found");
  }

  const { booking, type } = found;
  const guestTimeZone = pickedIn ?? booking.guestTimeZone;

  const guest = {
    email: booking.guestEmail,
    timeZone: guestTimeZone ?? type.timeZone,
  };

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

  // With whom it is: another host, free then, isn't who they booked.
  const hosts = hostIdsOf(booking);

  const [input] = await slotInputs(
    db,
    type,
    [hosts],
    start,
    start + 1,
    booking.eventId
  );

  if (!input || !slotOpen(input, start)) {
    throw new CalendarError("CONFLICT", TAKEN);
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
    const busy = await busyWith(db, hosts, typeEnd, end + after);

    if ([...busy.values()].flat().some((item) => item.row.uid !== own?.uid)) {
      throw new CalendarError("CONFLICT", TAKEN);
    }
  }

  // One the host made repeat moves whole, as when the host moves every event.
  const rows = own ? await seriesRows(db, own.calendarId, own.uid) : [];

  const sender = own?.organizer?.mailboxId
    ? await senderOf(env, type, hosts, own.organizer.mailboxId)
    : null;

  const userId = sender?.userId ?? booking.hostUserId;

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
            ...confirmation(
              base,
              userId,
              moved,
              type,
              found.hostName,
              guest,
              token,
              "moved"
            ),
            ...guestMails(userId, change, new Set([booking.guestEmail])),
          ]
        : [];
    },
    also: [
      // As in book(): a guest who books the time meanwhile wins, and this is tried again.
      ensured(
        db,
        sql`EXISTS (SELECT 1 FROM calendar_bookings WHERE id = ${booking.id} AND status = 'confirmed' AND moves = ${booking.moves})
          AND ${stillFree(type, hosts, start, end, booking.id)}`
      ),
      db
        .update(bookings)
        .set({
          startAt: start,
          endAt: end,
          guestTimeZone,
          moves: booking.moves + 1,
        })
        .where(eq(bookings.id, booking.id)),
    ],
  });

  const event = saved[0] && masterOf(saved[0].after);

  await tellHosts(env, hosts, {
    title: `${booking.guestName} moved ${type.title}`,
    body: event ? whenOf(event) : "",
    url: `/calendar?date=${hostDay(start, type.timeZone)}`,
    tag: `booking-${booking.id}`,
  });
}

/** The upcoming bookings with a person, on their pages and their teams'. */
export async function upcomingBookings(db: Database, userId: string) {
  return await db
    .select({ booking: bookings, typeTitle: bookingTypes.title })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .where(
      and(
        hostedBy([userId]),
        eq(bookings.status, "confirmed"),
        gt(bookings.endAt, Date.now())
      )
    )
    .orderBy(asc(bookings.startAt))
    .limit(100);
}
