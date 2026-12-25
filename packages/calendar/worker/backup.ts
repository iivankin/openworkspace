import type {
  BackupRestoreItem,
  BackupSnapshot,
  Database,
} from "@open-workspace/core/module";
import { createDb, inJsonList } from "@open-workspace/core/module";
import { teams, users } from "@open-workspace/core/schema";
import { and, asc, eq, gt, ne, sql } from "drizzle-orm";
import { z } from "zod";

import {
  attendeeStatuses,
  CALENDAR_WRITE_SCOPE,
  eventStatuses,
  MAX_DESCRIPTION,
  MAX_LOCATION,
  MAX_TITLE,
} from "../shared/module.ts";
import { isTimeZone } from "../shared/time.ts";
import type { PageOwner } from "./booking-types.ts";
import {
  bookingHandles,
  bookings,
  bookingTypes,
  calendars,
  events,
  hiddenCalendars,
  hostings,
  preferences,
} from "./schema.ts";

/**
 * The calendar in the daily backup: each person's and each team's
 * calendars, events, booking pages, bookings and booking links, and each
 * person's preferences and what they hid, a folder each. Lines name their person by email and their team
 * by handle, which core's restore brings back first, so they land with
 * whoever has them here. The folders sort in the order they
 * restore in: a calendar before its events, a booking page before its
 * bookings. What mail sends (invitations) and the reminders' bookkeeping
 * aren't kept: they're made again.
 */

const BATCH = 200;

const stages = [
  "0-preferences",
  "1-calendars",
  "2-events",
  "3-booking-types",
  "4-bookings",
  "5-hidden",
  "6-booking-links",
] as const;

type Stage = (typeof stages)[number];

function cursorOf(cursor: string | null) {
  if (cursor === null) return { stage: stages[0], after: "" };
  const [stage, ...rest] = cursor.split(":");
  const found = stages.find((item) => item === stage);

  return found === undefined
    ? { stage: stages[0], after: "" }
    : { stage: found, after: rest.join(":") };
}

const next = (stage: Stage, rows: readonly { id: string }[]) => {
  if (rows.length === BATCH) return `${stage}:${rows.at(-1)?.id ?? ""}`;
  const following = stages[stages.indexOf(stage) + 1];

  return following === undefined ? null : `${following}:`;
};

async function exportPreferences(db: Database, after: string) {
  const rows = await db
    .select({ row: preferences, email: users.email })
    .from(preferences)
    .innerJoin(users, eq(users.id, preferences.userId))
    .where(gt(preferences.userId, after))
    .orderBy(asc(preferences.userId))
    .limit(BATCH);

  return {
    lines: rows.map(({ row, email }) => {
      const { userId: _userId, ...rest } = row;

      return { ...rest, email };
    }),
    ids: rows.map(({ row }) => ({ id: row.userId })),
  };
}

async function exportCalendars(db: Database, after: string) {
  const rows = await db
    .select({ row: calendars, email: users.email, team: teams.slug })
    .from(calendars)
    .leftJoin(users, eq(users.id, calendars.ownerUserId))
    .leftJoin(teams, eq(teams.id, calendars.teamId))
    .where(gt(calendars.id, after))
    .orderBy(asc(calendars.id))
    .limit(BATCH);

  return {
    lines: rows.map(({ row, email, team }) => {
      const { ownerUserId: _owner, teamId: _team, ...rest } = row;

      return { ...rest, email, team };
    }),
    ids: rows.map(({ row }) => row),
  };
}

async function exportEvents(db: Database, after: string) {
  const rows = await db
    .select()
    .from(events)
    .where(gt(events.id, after))
    .orderBy(asc(events.id))
    .limit(BATCH);

  return { lines: rows, ids: rows };
}

/** People's emails, for rows that list several people by id. */
async function emailsOf(db: Database, userIds: readonly string[]) {
  if (userIds.length === 0) return new Map<string, string>();

  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inJsonList(users.id, userIds));

  return new Map(rows.map((row) => [row.id, row.email]));
}

async function exportTypes(db: Database, after: string) {
  const rows = await db
    .select({ row: bookingTypes, email: users.email, team: teams.slug })
    .from(bookingTypes)
    .leftJoin(users, eq(users.id, bookingTypes.userId))
    .leftJoin(teams, eq(teams.id, bookingTypes.teamId))
    .where(gt(bookingTypes.id, after))
    .orderBy(asc(bookingTypes.id))
    .limit(BATCH);

  const emails = await emailsOf(
    db,
    rows.flatMap(({ row }) => row.hostIds ?? [])
  );

  return {
    lines: rows.map(({ row, email, team }) => {
      const { userId: _userId, teamId: _teamId, hostIds, ...rest } = row;

      return {
        ...rest,
        email,
        team,
        hosts: hostIds && hostIds.flatMap((host) => emails.get(host) ?? []),
      };
    }),
    ids: rows.map(({ row }) => row),
  };
}

async function exportBookings(db: Database, after: string) {
  const rows = await db
    .select({ row: bookings, email: users.email })
    .from(bookings)
    .innerJoin(users, eq(users.id, bookings.hostUserId))
    .where(gt(bookings.id, after))
    .orderBy(asc(bookings.id))
    .limit(BATCH);

  const emails = await emailsOf(
    db,
    rows.flatMap(({ row }) => row.coHostIds)
  );

  return {
    lines: rows.map(({ row, email }) => {
      const { hostUserId: _host, coHostIds, ...rest } = row;

      return {
        ...rest,
        email,
        coHosts: coHostIds.flatMap((host) => emails.get(host) ?? []),
      };
    }),
    ids: rows.map(({ row }) => row),
  };
}

async function exportHidden(db: Database, after: string) {
  // One place in the order for a row of two ids.
  const place = sql<string>`${hiddenCalendars.userId} || ':' || ${hiddenCalendars.calendarId}`;

  const rows = await db
    .select({
      id: place,
      calendarId: hiddenCalendars.calendarId,
      email: users.email,
    })
    .from(hiddenCalendars)
    .innerJoin(users, eq(users.id, hiddenCalendars.userId))
    .where(gt(place, after))
    .orderBy(asc(place))
    .limit(BATCH);

  return {
    lines: rows.map(({ calendarId, email }) => ({ calendarId, email })),
    ids: rows,
  };
}

async function exportLinks(db: Database, after: string) {
  const rows = await db
    .select({
      id: bookingHandles.handle,
      email: users.email,
      team: teams.slug,
    })
    .from(bookingHandles)
    .leftJoin(users, eq(users.id, bookingHandles.userId))
    .leftJoin(teams, eq(teams.id, bookingHandles.teamId))
    .where(gt(bookingHandles.handle, after))
    .orderBy(asc(bookingHandles.handle))
    .limit(BATCH);

  return {
    lines: rows.map(({ id: handle, email, team }) => ({ handle, email, team })),
    ids: rows,
  };
}

const exporters = {
  "0-preferences": exportPreferences,
  "1-calendars": exportCalendars,
  "2-events": exportEvents,
  "3-booking-types": exportTypes,
  "4-bookings": exportBookings,
  "5-hidden": exportHidden,
  "6-booking-links": exportLinks,
} satisfies Record<
  Stage,
  (
    db: Database,
    after: string
  ) => Promise<{ lines: object[]; ids: { id: string }[] }>
>;

/** One batch of one folder; resolves to where the next starts, or null when done. */
export async function exportCalendarBackup(env: Env, snapshot: BackupSnapshot) {
  const db = createDb(env.DB);
  const { stage, after } = cursorOf(snapshot.cursor);
  const { lines, ids } = await exporters[stage](db, after);

  // SAFETY: the lines are rows with no `object` key (they carry no stored
  // file), which is all `{ object?: string }` asks; it is a weak type, so
  // TypeScript wants a common property to accept them without this.
  snapshot.writeLines(stage, lines as { object?: string }[]);

  return next(stage, ids);
}

const id = z.string().min(1).max(200);
const int = z.number().int();
const email = z.string().min(1).max(320);

const hours = z.array(
  z.object({ start: z.string().max(5), end: z.string().max(5) })
);

const personFields = z.object({
  address: z.string().max(320),
  name: z.string().max(200).nullable(),
});

/** Whose a line is: a person's, or a team's by its handle. */
const whose = {
  email: email.nullable(),
  team: z.string().min(1).max(200).nullable(),
};

/** Each folder's lines, as the export writes them: the row, with its person's email (or team's handle) for their id. */
const lines = {
  "0-preferences": z.object({
    email,
    timeZone: z.string().max(100),
    timeZoneSet: z.boolean(),
    weekStart: z.enum(["monday", "sunday"]),
    defaultCalendarId: id.nullable(),
    bookingSecret: z.string().max(200).nullable(),
    // Not in backups made before messages offered their appointments.
    mailEvents: z.boolean().default(true),
    // Not in backups made before booking pages started people off; true so
    // a restore doesn't hand them starter types they never had.
    bookingStarted: z.boolean().default(true),
  }),
  "1-calendars": z.object({
    ...whose,
    id,
    name: z.string().max(80).nullable(),
    color: z.string().max(10),
    position: int,
    feedTokenHash: z.string().max(200).nullable(),
    davName: z.string().max(100).nullable(),
    createdAt: int,
  }),
  "2-events": z.object({
    id,
    calendarId: id,
    uid: z.string().min(1).max(255),
    recurrenceId: int,
    title: z.string().max(MAX_TITLE),
    description: z.string().max(MAX_DESCRIPTION),
    location: z.string().max(MAX_LOCATION),
    startAt: int,
    endAt: int,
    allDay: z.boolean(),
    timeZone: z.string().max(100),
    rrule: z.string().max(1000).nullable(),
    exdates: z.array(int),
    removed: z.array(int).default([]),
    lastEndAt: int.nullable(),
    status: z.enum(eventStatuses),
    busy: z.boolean(),
    sequence: int,
    reminders: z.array(int),
    organizer: personFields.extend({ mailboxId: id.nullable() }).nullable(),
    attendees: z.array(
      personFields.extend({ status: z.enum(attendeeStatuses) })
    ),
    replyMailboxId: id.nullable(),
    replyAddress: z.string().max(320).nullable(),
    davName: z.string().max(255).nullable().default(null),
    createdAt: int,
    updatedAt: int,
  }),
  "3-booking-types": z.object({
    ...whose,
    hosting: z.enum(hostings).nullable(),
    /** A team's chosen hosts, by email; null for everyone on it. */
    hosts: z.array(email).nullable(),
    id,
    slug: z.string().min(1).max(40),
    title: z.string().max(MAX_TITLE),
    description: z.string().max(2000),
    location: z.string().max(MAX_LOCATION),
    duration: int,
    interval: int,
    bufferBefore: int,
    bufferAfter: int,
    notice: int,
    horizon: int,
    dailyCap: int.nullable(),
    weekly: z.array(hours),
    overrides: z.record(z.string(), hours),
    timeZone: z.string().max(100),
    calendarId: id.nullable(),
    mailboxId: id.nullable(),
    enabled: z.boolean(),
    createdAt: int,
  }),
  "4-bookings": z.object({
    email,
    coHosts: z.array(email),
    id,
    typeId: id,
    eventId: id.nullable(),
    guestName: z.string().max(120),
    guestEmail: z.string().max(320),
    guestTimeZone: z.string().refine(isTimeZone).nullable().default(null),
    notes: z.string().max(2000),
    startAt: int,
    endAt: int,
    status: z.enum(["confirmed", "cancelled"]),
    moves: int.default(0),
    createdAt: int,
  }),
  "5-hidden": z.object({ email, calendarId: id }),
  "6-booking-links": z.object({
    ...whose,
    handle: z.string().min(1).max(40),
  }),
} satisfies Record<Stage, z.ZodType>;

type LineOf<S extends Stage> = z.infer<(typeof lines)[S]>;

async function personOf(db: Database, address: string) {
  const [person] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, address.toLowerCase()));

  return person?.id ?? null;
}

/** The person or team a line names; null when they aren't here. */
async function ownerFor(
  db: Database,
  line: { email: string | null; team: string | null }
) {
  if (line.team !== null) {
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.slug, line.team));

    const owner: PageOwner | null = team ? { teamId: team.id } : null;

    return owner;
  }

  const userId = line.email === null ? null : await personOf(db, line.email);

  const owner: PageOwner | null = userId === null ? null : { userId };

  return owner;
}

/** The people of some emails who are here. */
async function peopleOf(db: Database, emails: readonly string[]) {
  const found = await Promise.all(emails.map((item) => personOf(db, item)));

  return found.filter((person) => person !== null);
}

const skipped = (reason: string) => ({ status: "skipped", reason }) as const;

const outcome = (added: readonly unknown[]) =>
  ({ status: added.length > 0 ? "restored" : "exists" }) as const;

const noPerson = skipped("no such person here");

const noOwner = skipped("no such person or team here");

async function restorePreferences(db: Database, line: LineOf<"0-preferences">) {
  const { email: address, ...row } = line;
  const userId = await personOf(db, address);

  if (userId === null) return noPerson;

  const values = { ...row, userId };

  const [existing] = await db
    .select()
    .from(preferences)
    .where(eq(preferences.userId, userId));

  if (!existing) {
    return outcome(
      await db
        .insert(preferences)
        .values(values)
        .onConflictDoNothing()
        .returning({ userId: preferences.userId })
    );
  }

  // Made when the person opened the calendar before the restore: what
  // they haven't set comes back, so their guests' links work again, and a default calendar with nothing on it gives way.
  const [used] =
    existing.defaultCalendarId === null
      ? []
      : await db
          .select({ id: events.id })
          .from(events)
          .where(eq(events.calendarId, existing.defaultCalendarId))
          .limit(1);

  const changes = {
    bookingSecret: existing.bookingSecret ?? values.bookingSecret,
    timeZone: existing.timeZoneSet ? existing.timeZone : values.timeZone,
    timeZoneSet: existing.timeZoneSet || values.timeZoneSet,
    defaultCalendarId: used
      ? existing.defaultCalendarId
      : (values.defaultCalendarId ?? existing.defaultCalendarId),
  };

  const same =
    changes.bookingSecret === existing.bookingSecret &&
    changes.timeZone === existing.timeZone &&
    changes.timeZoneSet === existing.timeZoneSet &&
    changes.defaultCalendarId === existing.defaultCalendarId;

  if (same) return outcome([]);
  await db
    .update(preferences)
    .set(changes)
    .where(eq(preferences.userId, userId));

  return outcome([userId]);
}

async function restoreCalendar(db: Database, line: LineOf<"1-calendars">) {
  const { email: _email, team: _team, ...row } = line;
  const owner = await ownerFor(db, line);

  if (owner === null) return noOwner;

  if ("teamId" in owner) return restoreTeamCalendar(db, owner.teamId, row);

  return outcome(
    await db
      .insert(calendars)
      .values({ ...row, ownerUserId: owner.userId })
      .onConflictDoNothing()
      .returning({ id: calendars.id })
  );
}

async function restoreTeamCalendar(
  db: Database,
  teamId: string,
  row: Omit<LineOf<"1-calendars">, "email" | "team">
) {
  // Turned on here before the restore, with nothing on it: the one the
  // backup's events are on takes its place.
  await db
    .delete(calendars)
    .where(
      and(
        eq(calendars.teamId, teamId),
        ne(calendars.id, row.id),
        sql`NOT EXISTS (SELECT 1 FROM ${events} WHERE ${events.calendarId} = ${calendars.id})`
      )
    );

  return outcome(
    await db
      .insert(calendars)
      .values({ ...row, teamId })
      .onConflictDoNothing()
      .returning({ id: calendars.id })
  );
}

async function restoreEvent(db: Database, line: LineOf<"2-events">) {
  const [calendar] = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.id, line.calendarId));

  if (!calendar) return skipped(`no calendar ${line.calendarId}`);

  return outcome(
    await db
      .insert(events)
      .values(line)
      .onConflictDoNothing()
      .returning({ id: events.id })
  );
}

async function restoreType(db: Database, line: LineOf<"3-booking-types">) {
  const { email: _email, team: _team, hosts, ...row } = line;
  const owner = await ownerFor(db, line);

  if (owner === null) return noOwner;

  if (row.calendarId !== null) {
    const [calendar] = await db
      .select({ id: calendars.id })
      .from(calendars)
      .where(
        and(
          eq(calendars.id, row.calendarId),
          "teamId" in owner
            ? eq(calendars.teamId, owner.teamId)
            : eq(calendars.ownerUserId, owner.userId)
        )
      );

    if (!calendar) return skipped(`no calendar ${row.calendarId}`);
  }

  return outcome(
    await db
      .insert(bookingTypes)
      .values({
        ...row,
        ...owner,
        hostIds: hosts && (await peopleOf(db, hosts)),
      })
      .onConflictDoNothing()
      .returning({ id: bookingTypes.id })
  );
}

async function restoreBooking(db: Database, line: LineOf<"4-bookings">) {
  const { email: address, coHosts, ...row } = line;
  const userId = await personOf(db, address);

  if (userId === null) return noPerson;

  const [type] = await db
    .select({ id: bookingTypes.id })
    .from(bookingTypes)
    .where(eq(bookingTypes.id, row.typeId));

  if (!type) return skipped(`no booking page ${row.typeId}`);

  // Its event may be gone (cancelled since); the booking stays without it.
  const [event] =
    row.eventId === null
      ? []
      : await db
          .select({ id: events.id })
          .from(events)
          .where(eq(events.id, row.eventId));

  return outcome(
    await db
      .insert(bookings)
      .values({
        ...row,
        hostUserId: userId,
        coHostIds: await peopleOf(db, coHosts),
        eventId: event?.id ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: bookings.id })
  );
}

async function restoreHidden(db: Database, line: LineOf<"5-hidden">) {
  const userId = await personOf(db, line.email);

  if (userId === null) return noPerson;

  const [calendar] = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.id, line.calendarId));

  if (!calendar) return skipped(`no calendar ${line.calendarId}`);

  return outcome(
    await db
      .insert(hiddenCalendars)
      .values({ userId, calendarId: calendar.id })
      .onConflictDoNothing()
      .returning({ id: hiddenCalendars.calendarId })
  );
}

/** A link someone took here since stays theirs, as does one its owner got here. */
async function restoreLink(db: Database, line: LineOf<"6-booking-links">) {
  const owner = await ownerFor(db, line);

  if (owner === null) return noOwner;

  return outcome(
    await db
      .insert(bookingHandles)
      .values({ handle: line.handle, ...owner })
      .onConflictDoNothing()
      .returning({ handle: bookingHandles.handle })
  );
}

/** Puts one line back: adds what's missing, leaves what exists. */
export async function restoreCalendarLine(env: Env, item: BackupRestoreItem) {
  const db = createDb(env.DB);
  const { folder, line } = item;

  switch (folder) {
    case "0-preferences": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restorePreferences(db, parsed.data)
        : skipped("not a preferences line");
    }

    case "1-calendars": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreCalendar(db, parsed.data)
        : skipped("not a calendar line");
    }

    case "2-events": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreEvent(db, parsed.data)
        : skipped("not an event line");
    }

    case "3-booking-types": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreType(db, parsed.data)
        : skipped("not a booking page line");
    }

    case "4-bookings": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreBooking(db, parsed.data)
        : skipped("not a booking line");
    }

    case "5-hidden": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreHidden(db, parsed.data)
        : skipped("not a hidden calendar line");
    }

    case "6-booking-links": {
      const parsed = lines[folder].safeParse(line);

      return parsed.success
        ? await restoreLink(db, parsed.data)
        : skipped("not a booking link line");
    }

    default: {
      return skipped(`no folder ${folder}`);
    }
  }
}

export const calendarBackup = {
  export: exportCalendarBackup,
  restoreScopes: () => [CALENDAR_WRITE_SCOPE],
  restore: (c: { env: Env }, item: BackupRestoreItem) =>
    restoreCalendarLine(c.env, item),
};
