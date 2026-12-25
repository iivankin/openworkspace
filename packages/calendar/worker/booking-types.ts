import {
  createDb,
  createId,
  violatesUniqueConstraint,
} from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teamMembership, teams, users } from "@open-workspace/core/schema";
import { and, asc, eq, gt } from "drizzle-orm";

import type { BookingTypeInput, TeamBookingTypeInput } from "../shared/api.ts";
import {
  BOOKING_PATH,
  HOST_ADDRESS,
  MAX_BOOKING_TYPES,
} from "../shared/module.ts";
import { isTimeZone, parseIsoDate } from "../shared/time.ts";
import { mailboxAccessOf, mailInstalled, teamMailboxes } from "./mail.ts";
import {
  bookingHandles,
  bookings,
  bookingTypes,
  preferences,
} from "./schema.ts";
import type { BookingTypeRow } from "./schema.ts";
import { validHours } from "./slots.ts";
import { CalendarError, ownCalendar, setUp } from "./store.ts";
import { saveTeamCalendar } from "./team-calendars.ts";

/**
 * Booking pages: the kinds of meeting a person or a team offers, their
 * links, and who hosts them. The free times and the bookings are
 * booking.ts's.
 *
 * A person hosts their own pages. A team's page is hosted by its people,
 * all or some of them, in one of two ways: any of them who is free takes
 * the meeting, on their own calendar; or all of them have it together, on
 * the team's.
 */

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/u;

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

/** Whose booking pages: a person's or a team's. */
export type PageOwner =
  | { readonly userId: string }
  | { readonly teamId: string };

const ownedBy = (owner: PageOwner) =>
  "teamId" in owner
    ? eq(bookingTypes.teamId, owner.teamId)
    : eq(bookingTypes.userId, owner.userId);

export function ownerOf(type: BookingTypeRow) {
  const owner: PageOwner =
    type.teamId === null
      ? { userId: type.userId ?? "" }
      : { teamId: type.teamId };

  return owner;
}

/** What a person's and a team's page have in common, as the API answers it. */
const publicRules = (row: BookingTypeRow, base: string, handle: string) => ({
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
  mailboxId: row.mailboxId,
  enabled: row.enabled,
  url: `${base}/${handle}/${row.slug}`,
});

export const publicType = (
  row: BookingTypeRow,
  base: string,
  handle: string
) => ({
  ...publicRules(row, base, handle),
  calendarId: row.calendarId ?? "",
});

export const publicTeamType = (
  row: BookingTypeRow,
  base: string,
  handle: string
) => ({
  ...publicRules(row, base, handle),
  hosting: row.hosting ?? "any",
  hostIds: row.hostIds,
});

export async function listTypes(db: Database, owner: PageOwner) {
  return await db
    .select()
    .from(bookingTypes)
    .where(ownedBy(owner))
    .orderBy(asc(bookingTypes.createdAt));
}

/** Someone who may be booked. */
export type Host = { readonly id: string; readonly name: string };

/** The active people of a team, by name. */
export const teamPeople = (db: Database, teamId: string) =>
  db
    .select({ id: users.id, name: users.name })
    .from(teamMembership)
    .innerJoin(users, eq(users.id, teamMembership.userId))
    .where(and(eq(teamMembership.teamId, teamId), eq(users.status, "active")))
    .orderBy(asc(users.name), asc(users.id));

/** Who hosts a page now: its person, or its hosts still on the team and active. */
export async function hostsOf(db: Database, type: BookingTypeRow) {
  if (type.teamId === null) {
    return db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.id, type.userId ?? ""), eq(users.status, "active")));
  }

  const people = await teamPeople(db, type.teamId);

  return people.filter(
    (person) => type.hostIds === null || type.hostIds.includes(person.id)
  );
}

type Rules = Omit<BookingTypeInput, "calendarId">;

/** The zone and hours a page is saved with, checked. */
function checkHours(input: Rules) {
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
}

const ruleValues = (input: Rules) => ({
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
  mailboxId: input.mailboxId,
  enabled: input.enabled,
});

/** Saves a person's page, checked: real hours and zone, their own calendar, a mailbox they send from. */
export async function saveType(
  env: Env,
  userId: string,
  id: string | null,
  input: BookingTypeInput
) {
  const db = createDb(env.DB);
  await ownCalendar(db, userId, input.calendarId);
  checkHours(input);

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

  return storeType(db, { userId }, id, {
    ...ruleValues(input),
    calendarId: input.calendarId,
  });
}

/**
 * Saves a team's page, checked: hosts on the team, an address of the
 * team's or the hosts' own. One all of them host turns the team's calendar
 * on if it's off: that's where its meetings go.
 */
export async function saveTeamType(
  env: Env,
  teamId: string,
  id: string | null,
  input: TeamBookingTypeInput
) {
  const db = createDb(env.DB);

  const [team] = await db
    .select({ name: teams.name, slug: teams.slug })
    .from(teams)
    .where(eq(teams.id, teamId));

  if (!team) throw new CalendarError("NOT_FOUND", "Team not found");
  checkHours(input);

  const people = await teamPeople(db, teamId);

  // Those who left the team since are left out.
  const hostIds =
    input.hostIds &&
    people.flatMap(({ id: userId }) =>
      input.hostIds?.includes(userId) ? [userId] : []
    );

  if (hostIds?.length === 0 && input.enabled) {
    throw new CalendarError(
      "BAD_REQUEST",
      "Pick at least one host from the team"
    );
  }

  if (
    input.enabled &&
    input.mailboxId !== null &&
    input.mailboxId !== HOST_ADDRESS &&
    !(await teamMailboxes(env, teamId)).some(
      (mailbox) => mailbox.mailboxId === input.mailboxId
    )
  ) {
    throw new CalendarError("BAD_REQUEST", "Pick one of the team's addresses");
  }

  const row = await storeType(db, { teamId }, id, {
    ...ruleValues(input),
    hosting: input.hosting,
    hostIds,
    calendarId:
      input.hosting === "all" ? (await saveTeamCalendar(db, teamId)).id : null,
  });

  const handle = await handleOf(db, { teamId }, [team.slug, team.name]);

  return publicTeamType(row, bookingBase(env), handle);
}

/** A team's pages, and what one is made from, for its page in Administration. */
export async function teamBooking(env: Env, db: Database, teamId: string) {
  const [team] = await db
    .select({ slug: teams.slug })
    .from(teams)
    .where(eq(teams.id, teamId));

  if (!team) throw new CalendarError("NOT_FOUND", "Team not found");

  const [rows, made, people, senders] = await Promise.all([
    listTypes(db, { teamId }),
    handleFor(db, { teamId }),
    teamPeople(db, teamId),
    mailInstalled() ? teamMailboxes(env, teamId) : null,
  ]);

  const base = bookingBase(env);
  const handle = made ?? team.slug;

  return {
    types: rows.map((row) => publicTeamType(row, base, handle)),
    base,
    handle,
    people,
    senders:
      senders?.map(({ mailboxId, address }) => ({ mailboxId, address })) ??
      null,
  };
}

type TypeValues = Omit<
  typeof bookingTypes.$inferInsert,
  "id" | "userId" | "teamId" | "createdAt"
>;

async function storeType(
  db: Database,
  owner: PageOwner,
  id: string | null,
  values: TypeValues
) {
  try {
    if (id === null) {
      const rows = await listTypes(db, owner);

      if (rows.length >= MAX_BOOKING_TYPES) {
        throw new CalendarError(
          "BAD_REQUEST",
          `There can be at most ${MAX_BOOKING_TYPES} booking pages`
        );
      }

      const [row] = await db
        .insert(bookingTypes)
        .values({ ...values, id: createId("btype"), ...owner })
        .returning();

      if (!row) throw new Error("The booking type insert returns its row");

      return row;
    }

    const [row] = await db
      .update(bookingTypes)
      .set(values)
      .where(and(eq(bookingTypes.id, id), ownedBy(owner)))
      .returning();

    if (!row) throw new CalendarError("NOT_FOUND", "Booking page not found");

    return row;
  } catch (error) {
    if (violatesUniqueConstraint(error)) {
      throw new CalendarError(
        "CONFLICT",
        `There is a booking page at /${values.slug} already`
      );
    }

    throw error;
  }
}

/** Deletes a page nobody is booked on any more: its bookings go with it, and their guests' links with them. */
export async function deleteType(db: Database, owner: PageOwner, id: string) {
  const [upcoming] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(bookingTypes, eq(bookingTypes.id, bookings.typeId))
    .where(
      and(
        eq(bookings.typeId, id),
        ownedBy(owner),
        eq(bookings.status, "confirmed"),
        gt(bookings.endAt, Date.now())
      )
    )
    .limit(1);

  if (upcoming) {
    throw new CalendarError(
      "CONFLICT",
      "Guests have booked times on this page that haven't happened yet. Cancel or move them first, or turn the page off."
    );
  }

  const deleted = await db
    .delete(bookingTypes)
    .where(and(eq(bookingTypes.id, id), ownedBy(owner)))
    .returning({ id: bookingTypes.id });

  if (deleted.length === 0) {
    throw new CalendarError("NOT_FOUND", "Booking page not found");
  }
}

/** A handle made from a name ("Sam Lee" is "sam-lee"), or null when none fits. */
function handleFrom(name: string) {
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

/** The handle a person's or a team's pages have, if they have one yet. */
export async function handleFor(db: Database, owner: PageOwner) {
  const [row] = await db
    .select({ handle: bookingHandles.handle })
    .from(bookingHandles)
    .where(
      "teamId" in owner
        ? eq(bookingHandles.teamId, owner.teamId)
        : eq(bookingHandles.userId, owner.userId)
    );

  return row?.handle ?? null;
}

/**
 * Where a person's or a team's booking pages are, `/book/<handle>`: made
 * from the first of `names` that makes one the first time it's needed, and
 * theirs for good, since guests keep the links.
 */
export async function handleOf(
  db: Database,
  owner: PageOwner,
  names: readonly string[]
) {
  const has = await handleFor(db, owner);

  if (has !== null) return has;

  const base = names.map(handleFrom).find((handle) => handle !== null) ?? null;
  const random = `${base?.slice(0, 31) ?? "book"}-${crypto.randomUUID().slice(0, 8)}`;

  const free = [
    ...(base === null
      ? []
      : [base, ...[2, 3, 4, 5].map((n) => `${base.slice(0, 37)}-${n}`)]),
    random,
  ];

  for (const handle of free) {
    // Not added when it's taken, or when another tab gave the owner one meanwhile.
    // oxlint-disable-next-line eslint/no-await-in-loop -- the next one only if this one is taken
    await db
      .insert(bookingHandles)
      .values({ handle, ...owner })
      .onConflictDoNothing();

    // oxlint-disable-next-line eslint/no-await-in-loop -- as above
    const made = await handleFor(db, owner);

    if (made !== null) return made;
  }

  throw new Error("A random handle is free");
}

/** A person's own handle, from their name, or their email's name. */
export const ownHandle = (
  db: Database,
  person: { id: string; name: string; email: string }
) =>
  handleOf(db, { userId: person.id }, [
    person.name,
    person.email.split("@")[0] ?? "",
  ]);

/**
 * The first time someone opens their booking pages: two starter pages, 15
 * and 30 minutes, both off. Never again, also after they delete them.
 * Nothing is public until they turn a page on.
 */
export async function startBookingPages(
  db: Database,
  userId: string,
  zone?: string
) {
  const prefs = await setUp(db, userId);

  if (prefs.bookingStarted) return;

  // Claimed first: two tabs opening it at once make one set.
  const [claimed] = await db
    .update(preferences)
    .set({ bookingStarted: true })
    .where(
      and(eq(preferences.userId, userId), eq(preferences.bookingStarted, false))
    )
    .returning({ userId: preferences.userId });

  if (!claimed) return;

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
        userId,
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

/** The pages at a handle that are on, whose they are, and the one a link names. */
export async function findType(
  db: Database,
  handle: string,
  slug: string | null
) {
  const [found] = await db
    .select({
      userId: bookingHandles.userId,
      teamId: bookingHandles.teamId,
      person: users.name,
      status: users.status,
      team: teams.name,
    })
    .from(bookingHandles)
    .leftJoin(users, eq(users.id, bookingHandles.userId))
    .leftJoin(teams, eq(teams.id, bookingHandles.teamId))
    .where(eq(bookingHandles.handle, handle));

  if (!found || (found.teamId === null && found.status !== "active")) {
    return null;
  }

  const types = await db
    .select()
    .from(bookingTypes)
    .where(
      and(
        ownedBy(
          found.teamId === null
            ? { userId: found.userId ?? "" }
            : { teamId: found.teamId }
        ),
        eq(bookingTypes.enabled, true)
      )
    )
    .orderBy(asc(bookingTypes.createdAt));

  return {
    name: found.team ?? found.person ?? "",
    types,
    type:
      slug === null ? null : (types.find((type) => type.slug === slug) ?? null),
  };
}

/** The pages of a person's teams that are on, for them to share. */
export async function teamPagesOf(env: Env, db: Database, userId: string) {
  const rows = await db
    .select({
      row: bookingTypes,
      team: teams.name,
      handle: bookingHandles.handle,
    })
    .from(bookingTypes)
    .innerJoin(teamMembership, eq(teamMembership.teamId, bookingTypes.teamId))
    .innerJoin(teams, eq(teams.id, bookingTypes.teamId))
    .innerJoin(bookingHandles, eq(bookingHandles.teamId, bookingTypes.teamId))
    .where(
      and(eq(teamMembership.userId, userId), eq(bookingTypes.enabled, true))
    )
    .orderBy(asc(teams.name), asc(bookingTypes.createdAt));

  return rows.map(({ row, team, handle }) => ({
    team,
    ...publicTeamType(row, bookingBase(env), handle),
  }));
}
