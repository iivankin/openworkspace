import { teams, users } from "@open-workspace/core/schema";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import type { IcsEvent } from "./ics.ts";

/**
 * The calendar's D1 tables, in the workspace's database next to core's and
 * mail's. `bun run db:generate` writes their migrations to ../migrations.
 * Times are milliseconds since the epoch.
 */

const createdAt = () =>
  integer("created_at")
    .notNull()
    .default(sql`(unixepoch() * 1000)`);

/**
 * A person's calendar (`ownerUserId`), theirs alone, or a team's
 * (`teamId`), which everyone on the team sees and changes. store.ts says
 * who may use which.
 */
export const calendars = sqliteTable(
  "calendar_calendars",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /** A team has one calendar at most (team-calendars.ts). */
    teamId: text("team_id")
      .unique()
      .references(() => teams.id, { onDelete: "restrict" }),
    /** Null for a team's: it has the team's name. */
    name: text("name"),
    color: text("color").notNull(),
    position: integer("position").notNull().default(0),
    /** SHA-256 of the subscription link's secret; null while it's off. */
    feedTokenHash: text("feed_token_hash").unique(),
    /** The name a CalDAV app gave it in its URL (MKCOL), when not its id. */
    davName: text("dav_name"),
    createdAt: createdAt(),
  },
  (table) => [
    index("calendar_calendars_owner_idx").on(table.ownerUserId, table.position),
    uniqueIndex("calendar_calendars_dav_name_idx").on(
      table.ownerUserId,
      table.davName
    ),
    check(
      "calendar_calendars_whose",
      sql`(${table.ownerUserId} IS NULL) <> (${table.teamId} IS NULL)
        AND (${table.name} IS NULL) = (${table.ownerUserId} IS NULL)`
    ),
  ]
);

/** The calendars a person hid, their own or a team's: for them alone. */
export const hiddenCalendars = sqliteTable(
  "calendar_hidden",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    calendarId: text("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.calendarId] }),
    index("calendar_hidden_calendar_idx").on(table.calendarId),
  ]
);

/** Who sends invitations for an event, or sent the person one. */
export type StoredOrganizer = {
  address: string;
  name: string | null;
  /** The person's own mailbox it goes out from; null for someone else's event. */
  mailboxId: string | null;
};

export type StoredAttendee = {
  address: string;
  name: string | null;
  status: "NEEDS-ACTION" | "ACCEPTED" | "TENTATIVE" | "DECLINED";
};

export const events = sqliteTable(
  "calendar_events",
  {
    id: text("id").primaryKey(),
    calendarId: text("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    /** iCalendar's UID: the same for a series and its changed occurrences. */
    uid: text("uid").notNull(),
    /** For a changed occurrence, the series start it replaces; 0 for the event itself. */
    recurrenceId: integer("recurrence_id").notNull().default(0),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    location: text("location").notNull().default(""),
    startAt: integer("start_at").notNull(),
    endAt: integer("end_at").notNull(),
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    timeZone: text("time_zone").notNull(),
    rrule: text("rrule"),
    exdates: text("exdates", { mode: "json" })
      .$type<number[]>()
      .notNull()
      .default(sql`'[]'`),
    /**
     * Of an invitation's series, the starts the person took off their
     * calendar, in `exdates` too: the organizer's updates, which bring
     * exceptions of their own, don't put them back.
     */
    removed: text("removed", { mode: "json" })
      .$type<number[]>()
      .notNull()
      .default(sql`'[]'`),
    /** When the last occurrence ends; null for a series that never does. */
    lastEndAt: integer("last_end_at"),
    status: text("status", { enum: ["confirmed", "tentative", "cancelled"] })
      .notNull()
      .default("confirmed"),
    busy: integer("busy", { mode: "boolean" }).notNull().default(true),
    sequence: integer("sequence").notNull().default(0),
    reminders: text("reminders", { mode: "json" })
      .$type<number[]>()
      .notNull()
      .default(sql`'[]'`),
    organizer: text("organizer", { mode: "json" }).$type<StoredOrganizer>(),
    attendees: text("attendees", { mode: "json" })
      .$type<StoredAttendee[]>()
      .notNull()
      .default(sql`'[]'`),
    /** For an invitation the person answered: the mailbox it came to, which replies go out from. */
    replyMailboxId: text("reply_mailbox_id"),
    /** The person's address in `attendees`, for an invitation. */
    replyAddress: text("reply_address"),
    /** The resource name a CalDAV client stored it under, when not "<uid>.ics". */
    davName: text("dav_name"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("calendar_events_uid_idx").on(
      table.calendarId,
      table.uid,
      table.recurrenceId
    ),
    index("calendar_events_range_idx").on(table.calendarId, table.startAt),
  ]
);

export const preferences = sqliteTable("calendar_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  timeZone: text("time_zone").notNull().default("UTC"),
  /** Whether the zone was picked or reported by a device: until then the first device to ask sets it. */
  timeZoneSet: integer("time_zone_set", { mode: "boolean" })
    .notNull()
    .default(false),
  weekStart: text("week_start", { enum: ["monday", "sunday"] })
    .notNull()
    .default("monday"),
  defaultCalendarId: text("default_calendar_id"),
  /** Signs the links guests get to cancel or move a booking. */
  bookingSecret: text("booking_secret"),
  /** Whether booking pages were set up once: two starters, off (booking-types.ts, startBookingPages). */
  bookingStarted: integer("booking_started", { mode: "boolean" })
    .notNull()
    .default(false),
  /** Whether a message with an appointment in it offers to add it (worker/mail-events.ts). */
  mailEvents: integer("mail_events", { mode: "boolean" })
    .notNull()
    .default(true),
});

/** Invitations mail received (iTIP REQUEST, REPLY, CANCEL), read once when they arrived. */
export const invitations = sqliteTable(
  "calendar_invitations",
  {
    id: text("id").primaryKey(),
    mailboxId: text("mailbox_id").notNull(),
    messageId: text("message_id").notNull(),
    method: text("method", { enum: ["REQUEST", "REPLY", "CANCEL"] }).notNull(),
    uid: text("uid").notNull(),
    recurrenceId: integer("recurrence_id").notNull().default(0),
    sequence: integer("sequence").notNull().default(0),
    /** The event as the file has it (worker/ics.ts's IcsEvent). */
    event: text("event", { mode: "json" }).$type<IcsEvent>().notNull(),
    /** The file's changed occurrences of it (IcsEvents with a recurrenceId). */
    overrides: text("overrides", { mode: "json" })
      .$type<IcsEvent[]>()
      .notNull()
      .default(sql`'[]'`),
    fromAddress: text("from_address"),
    /** Whether the sender's domain passed DMARC, so its From can be trusted. */
    verified: integer("verified", { mode: "boolean" }).notNull().default(false),
    /** What it changed is saved: the event running again leaves it. */
    applied: integer("applied", { mode: "boolean" }).notNull().default(false),
    /** For a request: what this mailbox answered. */
    answer: text("answer"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("calendar_invitations_message_idx").on(
      table.mailboxId,
      table.messageId
    ),
    index("calendar_invitations_uid_idx").on(table.mailboxId, table.uid),
  ]
);

/**
 * Where a person's or a team's booking pages live, /book/<handle>: made
 * when first needed and theirs for good, since guests keep the links
 * (booking-types.ts, handleOf).
 */
export const bookingHandles = sqliteTable(
  "calendar_booking_handles",
  {
    handle: text("handle").primaryKey(),
    userId: text("user_id")
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    teamId: text("team_id")
      .unique()
      .references(() => teams.id, { onDelete: "cascade" }),
  },
  (table) => [
    check(
      "calendar_booking_handles_whose",
      sql`(${table.userId} IS NULL) <> (${table.teamId} IS NULL)`
    ),
  ]
);

/** Who takes a meeting booked on a team's page: whichever host is free, or all of them together. */
export const hostings = ["any", "all"] as const;

/** A booking page: a person's (`userId`), who hosts it alone, or a team's (`teamId`). */
export const bookingTypes = sqliteTable(
  "calendar_booking_types",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => teams.id, {
      onDelete: "restrict",
    }),
    /** A team's: who takes each meeting. */
    hosting: text("hosting", { enum: hostings }),
    /** A team's: its hosts among the team's people; null for everyone on it. */
    hostIds: text("host_ids", { mode: "json" }).$type<string[]>(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    location: text("location").notNull().default(""),
    duration: integer("duration").notNull(),
    interval: integer("interval").notNull(),
    bufferBefore: integer("buffer_before").notNull().default(0),
    bufferAfter: integer("buffer_after").notNull().default(0),
    notice: integer("notice").notNull().default(0),
    horizon: integer("horizon").notNull().default(60),
    dailyCap: integer("daily_cap"),
    weekly: text("weekly", { mode: "json" })
      .$type<{ start: string; end: string }[][]>()
      .notNull(),
    overrides: text("overrides", { mode: "json" })
      .$type<Record<string, { start: string; end: string }[]>>()
      .notNull()
      .default(sql`'{}'`),
    timeZone: text("time_zone").notNull(),
    /** Where its meetings go: one of the person's calendars, or the team's when all host; null for the host's own default. */
    calendarId: text("calendar_id").references(() => calendars.id, {
      onDelete: "cascade",
    }),
    /** What emails the guests: a mailbox's id, or HOST_ADDRESS on a team's page; null for no email. */
    mailboxId: text("mailbox_id"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("calendar_booking_types_slug_idx").on(table.userId, table.slug),
    uniqueIndex("calendar_booking_types_team_slug_idx").on(
      table.teamId,
      table.slug
    ),
    check(
      "calendar_booking_types_whose",
      sql`(${table.userId} IS NULL) <> (${table.teamId} IS NULL)
        AND (${table.hosting} IS NULL) = (${table.teamId} IS NULL)
        AND (${table.calendarId} IS NULL) = (${table.hosting} IS 'any')`
    ),
  ]
);

export const bookings = sqliteTable(
  "calendar_bookings",
  {
    id: text("id").primaryKey(),
    typeId: text("type_id")
      .notNull()
      .references(() => bookingTypes.id, { onDelete: "cascade" }),
    /** Whom it's with. Their secret signs the guest's link. */
    hostUserId: text("host_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Who else hosts it, on a team's page all host together. */
    coHostIds: text("co_host_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    eventId: text("event_id"),
    guestName: text("guest_name").notNull(),
    guestEmail: text("guest_email").notNull(),
    /** The zone the guest picked the time in, for the mail they get; null in ones made before it was kept. */
    guestTimeZone: text("guest_time_zone"),
    notes: text("notes").notNull().default(""),
    startAt: integer("start_at").notNull(),
    endAt: integer("end_at").notNull(),
    status: text("status", { enum: ["confirmed", "cancelled"] })
      .notNull()
      .default("confirmed"),
    /** How often the guest moved it (booking.ts caps it). */
    moves: integer("moves").notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [
    index("calendar_bookings_host_idx").on(table.hostUserId, table.startAt),
    index("calendar_bookings_type_idx").on(table.typeId, table.startAt),
    index("calendar_bookings_guest_idx").on(table.guestEmail, table.createdAt),
  ]
);

/**
 * Every change to a calendar's events, in order: what CalDAV's sync tokens
 * and getctag count (caldav.ts). Triggers on calendar_events write it
 * (migrations), so no write anywhere goes unrecorded; an event moved to
 * another calendar is a change in both. The hourly job prunes it.
 */
export const changes = sqliteTable(
  "calendar_changes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    calendarId: text("calendar_id").notNull(),
    uid: text("uid").notNull(),
    davName: text("dav_name"),
    at: integer("at").notNull(),
  },
  (table) => [
    index("calendar_changes_calendar_idx").on(table.calendarId, table.id),
  ]
);

/**
 * Events a CalDAV app deleted whose guests, organizer or booking guest are
 * still to hear of it. Apps move an event to another calendar as a DELETE
 * and a PUT, in either order: a PUT of the same UID soon after puts these
 * rows back, and no one hears anything (caldav.ts). Otherwise the minute
 * job sends what deleting sends (events.ts, removalNotices).
 */
export const removals = sqliteTable(
  "calendar_removals",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    uid: text("uid").notNull(),
    /** The event's rows as they were. */
    rows: text("rows", { mode: "json" }).$type<EventRow[]>().notNull(),
    dueAt: integer("due_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("calendar_removals_uid_idx").on(table.userId, table.uid),
    index("calendar_removals_due_idx").on(table.dueAt),
  ]
);

/**
 * An appointment found in a received message with no invitation in it: a
 * booking confirmation, a doctor's appointment, a flight. Times as the
 * message has them: "2026-12-25" for a day, "2026-12-25T13:30" on the
 * clock where it happens (in `timeZone`, or the reader's), or an instant
 * with its offset ("2026-12-25T13:30:00+01:00").
 */
export const mailEvents = sqliteTable(
  "calendar_mail_events",
  {
    id: text("id").primaryKey(),
    mailboxId: text("mailbox_id").notNull(),
    messageId: text("message_id").notNull(),
    title: text("title").notNull(),
    start: text("start").notNull(),
    end: text("end"),
    timeZone: text("time_zone"),
    location: text("location").notNull().default(""),
    /** The message's subject, for the event's description. */
    subject: text("subject").notNull().default(""),
    /** Read from the file attached to the message, its schema.org markup, or by the AI model named. */
    source: text("source", { enum: ["file", "schema", "ai"] }).notNull(),
    model: text("model"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("calendar_mail_events_message_idx").on(
      table.mailboxId,
      table.messageId
    ),
  ]
);

/** Per calendar: below this change id, sync tokens are too old: the changes after them were pruned. */
export const syncFloor = sqliteTable("calendar_sync_floor", {
  /** The calendar's id. */
  id: text("id").primaryKey(),
  changeId: integer("change_id").notNull(),
});

/** The reminder sweep's place: up to when reminders went out. */
export const reminderState = sqliteTable("calendar_reminder_state", {
  id: text("id").primaryKey(),
  sentUntil: integer("sent_until").notNull(),
});

export type EventRow = typeof events.$inferSelect;

export type CalendarRow = typeof calendars.$inferSelect;

export type BookingTypeRow = typeof bookingTypes.$inferSelect;

export type MailEventRow = typeof mailEvents.$inferSelect;
