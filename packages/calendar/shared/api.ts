import {
  ApiFailure,
  Authenticated,
  OAuthScope,
  ReadableInput,
} from "@open-workspace/core/shared/api";
import { Schema, SchemaTransformation } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import {
  attendeeStatuses,
  CALENDAR_READ_SCOPE,
  CALENDAR_WRITE_SCOPE,
  calendarColors,
  editScopes,
  eventStatuses,
  invitationAnswers,
  MAX_DESCRIPTION,
  MAX_GUESTS,
  MAX_LOCATION,
  MAX_REMINDER_MINUTES,
  MIN_REMINDER_MINUTES,
  MAX_REMINDERS,
  MAX_TITLE,
  MANAGE_CALENDARS_SCOPE,
} from "./module.ts";

/**
 * The calendar's JSON API: the Worker implements it (worker/api.ts), the
 * browser derives its queries and Commands from it, and MCP tools call it.
 * Times are milliseconds since the epoch; an all-day event's are midnights
 * UTC of its first day and the day after its last.
 */

const ok = { ok: Schema.Literal(true) };

/** A check whose sentence follows the field's name: "Title is required". */
const plain = (message: string) => ({ message, readable: "plain" as const });

const trimmed = Schema.String.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.trim())
);

const Millis = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0)
);

export const CalendarColor = Schema.Literals(calendarColors);

export const Calendar = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: CalendarColor,
  hidden: Schema.Boolean,
  isDefault: Schema.Boolean,
  /** The team whose calendar it is, its events everyone's on the team to change; null for the person's own. */
  teamId: Schema.NullOr(Schema.String),
  /** Whether a subscription link is on. */
  feed: Schema.Boolean,
});

export type Calendar = typeof Calendar.Type;

export const Person = Schema.Struct({
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
});

export type Person = typeof Person.Type;

export const AttendeeStatus = Schema.Literals(attendeeStatuses);

export const Attendee = Schema.Struct({
  ...Person.fields,
  status: AttendeeStatus,
});

export type Attendee = typeof Attendee.Type;

/** Who sends the invitations: one of the person's mailboxes, or someone outside for an invitation they got. */
export const Organizer = Schema.Struct({
  ...Person.fields,
  mailboxId: Schema.NullOr(Schema.String),
});

export const EventStatus = Schema.Literals(eventStatuses);

const RemovalNews = Schema.Struct({
  hears: Schema.NullOr(Schema.Literals(["organizer", "guests"])),
  /** Once it's over that it's off is news to no one; null when it never ends. */
  until: Schema.NullOr(Schema.Number),
});

/** One occurrence as the calendar shows it: a one-off event, or one start of a series. */
export const Occurrence = Schema.Struct({
  /** Unique per occurrence: the event's id, with the start for a series. */
  key: Schema.String,
  eventId: Schema.String,
  calendarId: Schema.String,
  /** The series start this occurrence stands for; null for a one-off. */
  occurrence: Schema.NullOr(Schema.Number),
  title: Schema.String,
  description: Schema.String,
  location: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  allDay: Schema.Boolean,
  timeZone: Schema.String,
  rrule: Schema.NullOr(Schema.String),
  status: EventStatus,
  busy: Schema.Boolean,
  reminders: Schema.Array(Schema.Number),
  organizer: Schema.NullOr(Organizer),
  attendees: Schema.Array(Attendee),
  /** The person's own answer, for an event someone else invited them to. */
  answer: Schema.NullOr(AttendeeStatus),
  /** A changed occurrence of a series, answered apart from the rest of it. */
  apart: Schema.Boolean,
  /** Booked by a guest on the person's booking page. */
  booking: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      guestName: Schema.String,
      guestEmail: Schema.String,
    })
  ),
  /** Who hears by email when it's taken off the calendar: this one, or all of its series. */
  removal: Schema.Struct({ this: RemovalNews, all: RemovalNews }),
});

export type Occurrence = typeof Occurrence.Type;

const Guest = Schema.Struct({
  address: trimmed.check(
    Schema.isPattern(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/u,
      plain("must be an email address")
    )
  ),
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

export const EventInput = Schema.Struct({
  calendarId: Schema.String,
  title: trimmed.check(
    Schema.isMinLength(1, plain("is required")),
    Schema.isMaxLength(
      MAX_TITLE,
      plain(`can be at most ${MAX_TITLE} characters`)
    )
  ),
  description: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(
        MAX_DESCRIPTION,
        plain(`can be at most ${MAX_DESCRIPTION} characters`)
      )
    )
  ),
  location: Schema.optional(
    trimmed.check(
      Schema.isMaxLength(
        MAX_LOCATION,
        plain(`can be at most ${MAX_LOCATION} characters`)
      )
    )
  ),
  start: Millis,
  end: Millis,
  allDay: Schema.Boolean,
  /** The zone it repeats in, e.g. "Europe/Berlin". */
  timeZone: Schema.String,
  /** An RRULE value ("FREQ=WEEKLY;BYDAY=MO"), or null for a one-off. */
  rrule: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(EventStatus),
  busy: Schema.optional(Schema.Boolean),
  /** Minutes before the start; below zero, after an all-day event's midnight (-540 is 9:00 on the day). Left out, a new event has the usual one and a changed one what it had. */
  reminders: Schema.optional(
    Schema.Array(
      Schema.Number.check(
        Schema.isInt(),
        Schema.isBetween({
          minimum: MIN_REMINDER_MINUTES,
          maximum: MAX_REMINDER_MINUTES,
        })
      )
    ).check(
      Schema.isMaxLength(
        MAX_REMINDERS,
        plain(`can be at most ${MAX_REMINDERS}`)
      )
    )
  ),
  guests: Schema.optional(
    Schema.Array(Guest).check(
      Schema.isMaxLength(MAX_GUESTS, plain(`can be at most ${MAX_GUESTS}`))
    )
  ),
  /** The mailbox invitations go out from; required with guests. */
  mailboxId: Schema.optional(Schema.NullOr(Schema.String)),
});

export type EventInput = typeof EventInput.Type;

export const EditScope = Schema.Literals(editScopes);

/** What's left out of a change stays as the event has it. */
export const EventChange = Schema.Struct({
  ...EventInput.fields,
  calendarId: Schema.optional(EventInput.fields.calendarId),
  title: Schema.optional(EventInput.fields.title),
  start: Schema.optional(EventInput.fields.start),
  end: Schema.optional(EventInput.fields.end),
  allDay: Schema.optional(EventInput.fields.allDay),
  timeZone: Schema.optional(EventInput.fields.timeZone),
  /** Which of a series' occurrences the change is for. */
  scope: Schema.optional(EditScope),
  /** The occurrence it was made on (its series start); null for the whole event. */
  occurrence: Schema.optional(Schema.NullOr(Schema.Number)),
  /** Email guests the change (false: change it quietly). */
  notify: Schema.optional(Schema.Boolean),
});

export type EventChange = typeof EventChange.Type;

export const Sender = Schema.Struct({
  mailboxId: Schema.String,
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
});

export const WeekStart = Schema.Literals(["monday", "sunday"]);

export const Preferences = Schema.Struct({
  timeZone: Schema.String,
  weekStart: WeekStart,
  defaultCalendarId: Schema.NullOr(Schema.String),
  /** Whether messages show the appointments found in them, to add; null without mail. */
  mailEvents: Schema.NullOr(Schema.Boolean),
});

export type Preferences = typeof Preferences.Type;

/** The calendars a person may use, and their preferences. */
const CalendarList = Schema.Struct({
  ...ok,
  calendars: Schema.Array(Calendar),
  preferences: Preferences,
});

/** The calendar's part of GET /api/bootstrap: what Home and the calendar show first. */
export const CalendarStartup = Schema.Struct({
  calendars: Schema.NullOr(CalendarList),
  /** The events between two instants, around today. */
  events: Schema.NullOr(
    Schema.Struct({
      from: Schema.Number,
      to: Schema.Number,
      occurrences: Schema.Array(Occurrence),
    })
  ),
});

export const Skipped = Schema.Struct({
  title: Schema.String,
  reason: Schema.String,
});

export const InvitationAnswer = Schema.Literals(invitationAnswers);

/**
 * Where a message about an event stands: it only just came, and the calendar
 * hasn't taken it in yet; it holds; a newer invitation replaced it (or a
 * reply answers no version or guest the event has); the organizer cancelled
 * the event (or this is the cancellation); or, for a reply or a
 * cancellation, its sender didn't check out and it changed nothing.
 */
export const InvitationState = Schema.Literals([
  "arriving",
  "open",
  "outdated",
  "cancelled",
  "unverified",
]);

export type InvitationState = typeof InvitationState.Type;

/** An invitation a message carries, as its card shows it. */
export const Invitation = Schema.Struct({
  /** COUNTER: a guest proposes another time for the person's event. */
  method: Schema.Literals(["REQUEST", "REPLY", "CANCEL", "COUNTER"]),
  title: Schema.String,
  location: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  allDay: Schema.Boolean,
  timeZone: Schema.String,
  rrule: Schema.NullOr(Schema.String),
  organizer: Schema.NullOr(Person),
  attendees: Schema.Array(Attendee),
  /** What this mailbox answered, or the reply's answer. */
  answer: Schema.NullOr(AttendeeStatus),
  /** The event it is (or became) on the person's calendar. */
  eventId: Schema.NullOr(Schema.String),
  /** The person's other events at the same time. */
  conflicts: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      start: Schema.Number,
      end: Schema.Number,
      allDay: Schema.Boolean,
    })
  ),
  state: InvitationState,
  /** Whether the event (all of a series) has ended. */
  over: Schema.Boolean,
  /** Whether the person can answer from this mailbox. */
  canAnswer: Schema.Boolean,
});

export type Invitation = typeof Invitation.Type;

export const Hours = Schema.Struct({
  start: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u)),
  end: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-4]):[0-5]\d$/u)),
});

const Minutes = (max: number) =>
  Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: max })
  );

/** What a booking page offers, a person's or a team's. */
const bookingRules = {
  slug: trimmed.check(
    Schema.isPattern(
      /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/u,
      plain("can use lowercase letters, digits and dashes")
    )
  ),
  title: trimmed.check(
    Schema.isMinLength(1, plain("is required")),
    Schema.isMaxLength(
      MAX_TITLE,
      plain(`can be at most ${MAX_TITLE} characters`)
    )
  ),
  description: Schema.String.check(Schema.isMaxLength(2000)),
  location: trimmed.check(Schema.isMaxLength(MAX_LOCATION)),
  duration: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 5, maximum: 480 })
  ),
  interval: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 5, maximum: 240 })
  ),
  bufferBefore: Minutes(240),
  bufferAfter: Minutes(240),
  /** Minutes from now before the first bookable time. */
  notice: Minutes(43_200),
  /** Days ahead a guest may book. */
  horizon: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 365 })
  ),
  dailyCap: Schema.NullOr(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 50 })
    )
  ),
  /** Monday first: seven lists of hours. */
  weekly: Schema.Array(Schema.Array(Hours)).check(Schema.isBetweenLength(7, 7)),
  /** A day's own hours ("2026-12-24"); an empty list is a day off. */
  overrides: Schema.Record(Schema.String, Schema.Array(Hours)),
  timeZone: Schema.String,
  /** The mailbox confirmations go out from (HOST_ADDRESS on a team's page: the host's own); null sends none. */
  mailboxId: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
};

export const BookingTypeInput = Schema.Struct({
  ...bookingRules,
  /** The person's calendar its meetings go on. */
  calendarId: Schema.String,
});

export type BookingTypeInput = typeof BookingTypeInput.Type;

/** Who takes a meeting booked on a team's page: any host who's free, or all of them together. */
export const Hosting = Schema.Literals(["any", "all"]);

export type Hosting = typeof Hosting.Type;

export const TeamBookingTypeInput = Schema.Struct({
  ...bookingRules,
  hosting: Hosting,
  /** Who hosts it, of the team's people; null for everyone on the team. */
  hostIds: Schema.NullOr(Schema.Array(Schema.String)),
});

export type TeamBookingTypeInput = typeof TeamBookingTypeInput.Type;

export const BookingType = Schema.Struct({
  id: Schema.String,
  ...BookingTypeInput.fields,
  /** The public page. */
  url: Schema.String,
});

export type BookingType = typeof BookingType.Type;

export const TeamBookingType = Schema.Struct({
  id: Schema.String,
  ...TeamBookingTypeInput.fields,
  url: Schema.String,
});

export type TeamBookingType = typeof TeamBookingType.Type;

/** A page of one of the person's teams, for them to share. */
export const SharedBookingType = Schema.Struct({
  ...TeamBookingType.fields,
  /** The team's name. */
  team: Schema.String,
});

export type SharedBookingType = typeof SharedBookingType.Type;

export const Booking = Schema.Struct({
  id: Schema.String,
  typeTitle: Schema.String,
  guestName: Schema.String,
  guestEmail: Schema.String,
  notes: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  eventId: Schema.NullOr(Schema.String),
});

export type Booking = typeof Booking.Type;

const read = { allOf: [CALENDAR_READ_SCOPE] };
const write = { allOf: [CALENDAR_WRITE_SCOPE] };

const calendarName = trimmed.check(
  Schema.isMinLength(1, plain("is required")),
  Schema.isMaxLength(80)
);

const icsFile = Schema.String.check(Schema.isMaxLength(2_000_000));

/** The person's calendars: their own, and those of the teams they're on. */
export class CalendarsGroup extends HttpApiGroup.make("calendars")
  .add(
    HttpApiEndpoint.get("list", "/api/calendar/calendars", {
      query: {
        /** This device's zone: until the person picks one, the first device to ask sets theirs. */
        zone: Schema.optional(Schema.String),
      },
      success: CalendarList,
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.post("create", "/api/calendar/calendars", {
      payload: Schema.Struct({
        name: calendarName,
        color: CalendarColor,
      }),
      success: Schema.Struct({ ...ok, calendar: Calendar }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    /** Of a team's calendar only `hidden`, which is for the person alone. */
    HttpApiEndpoint.patch("update", "/api/calendar/calendars/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({
        name: Schema.optional(calendarName),
        color: Schema.optional(CalendarColor),
        hidden: Schema.optional(Schema.Boolean),
      }),
      success: Schema.Struct({ ...ok, calendar: Calendar }),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.delete("delete", "/api/calendar/calendars/:id", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.post("feed", "/api/calendar/calendars/:id/feed", {
      params: { id: Schema.String },
      success: Schema.Struct({ ...ok, url: Schema.String }),
      error: ApiFailure,
    }),
    /** A link to a configuration profile with a new app password in it, in the browser only. */
    HttpApiEndpoint.post("startProfile", "/api/calendar/profile", {
      success: Schema.Struct({ ...ok, url: Schema.String }),
      error: ApiFailure,
    }),
    /** The whole calendar as an .ics file, its guests in it (a download, not JSON). */
    HttpApiEndpoint.get("export", "/api/calendar/calendars/:id/export", {
      params: { id: Schema.String },
      success: Schema.String,
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.delete("stopFeed", "/api/calendar/calendars/:id/feed", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("import", "/api/calendar/calendars/:id/import", {
      params: { id: Schema.String },
      payload: Schema.Struct({
        ics: icsFile,
      }),
      success: Schema.Struct({
        ...ok,
        added: Schema.Number,
        updated: Schema.Number,
        skipped: Schema.Array(Skipped),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    /**
     * Brings a calendar from elsewhere (the `import` CLI): to the caller, or
     * with "Manage calendars" to anyone. An event the calendar has changes
     * only if it changed in the file later (its LAST-MODIFIED), so running
     * an import again keeps what people changed since.
     */
    HttpApiEndpoint.post("bring", "/api/calendar/import", {
      payload: Schema.Struct({
        /** Their address; the caller without one. */
        person: Schema.optional(Schema.String.check(Schema.isMaxLength(320))),
        /** Their calendar of this name, made if there's none; else their default one. */
        calendar: Schema.optional(calendarName),
        ics: icsFile,
      }),
      success: Schema.Struct({
        ...ok,
        added: Schema.Number,
        updated: Schema.Number,
        unchanged: Schema.Number,
        skipped: Schema.Array(Skipped),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, {
      anyOf: [CALENDAR_WRITE_SCOPE, MANAGE_CALENDARS_SCOPE],
    }),
    HttpApiEndpoint.put("preferences", "/api/calendar/preferences", {
      payload: Schema.Struct({
        timeZone: Schema.optional(Schema.String),
        weekStart: Schema.optional(WeekStart),
        defaultCalendarId: Schema.optional(Schema.String),
        mailEvents: Schema.optional(Schema.Boolean),
      }),
      success: Schema.Struct({ ...ok, preferences: Preferences }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.get("senders", "/api/calendar/senders", {
      success: Schema.Struct({ ...ok, senders: Schema.Array(Sender) }),
      error: ApiFailure,
    }).annotate(OAuthScope, read)
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

/** Events and their occurrences. */
export class EventsGroup extends HttpApiGroup.make("events")
  .add(
    HttpApiEndpoint.get("list", "/api/calendar/events", {
      query: {
        from: Schema.NumberFromString,
        to: Schema.NumberFromString,
        /** Search titles, places and guests. */
        q: Schema.optional(Schema.String),
      },
      success: Schema.Struct({ ...ok, occurrences: Schema.Array(Occurrence) }),
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.get("get", "/api/calendar/events/:id", {
      params: { id: Schema.String },
      success: Schema.Struct({ ...ok, event: Occurrence }),
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.post("create", "/api/calendar/events", {
      payload: Schema.Struct({
        ...EventInput.fields,
        notify: Schema.optional(Schema.Boolean),
      }),
      success: Schema.Struct({ ...ok, event: Occurrence }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.put("update", "/api/calendar/events/:id", {
      params: { id: Schema.String },
      payload: EventChange,
      success: Schema.Struct({ ...ok, eventId: Schema.String }),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.delete("delete", "/api/calendar/events/:id", {
      params: { id: Schema.String },
      query: {
        scope: Schema.optional(EditScope),
        occurrence: Schema.optional(Schema.NumberFromString),
        notify: Schema.optional(Schema.Literals(["true", "false"])),
      },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.post("answer", "/api/calendar/events/:id/answer", {
      params: { id: Schema.String },
      payload: Schema.Struct({
        answer: InvitationAnswer,
        /**
         * Of a series: "this" occurrence (`occurrence`, its series start) or
         * "all" of it. Without, the event the id names: a series is all of it.
         */
        scope: Schema.optional(Schema.Literals(["this", "all"])),
        occurrence: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, write),
    HttpApiEndpoint.get("busy", "/api/calendar/busy", {
      query: {
        from: Schema.NumberFromString,
        to: Schema.NumberFromString,
        /** Workspace addresses, comma-separated: whose busy time to show. */
        people: Schema.String,
      },
      success: Schema.Struct({
        ...ok,
        people: Schema.Array(
          Schema.Struct({
            address: Schema.String,
            busy: Schema.Array(
              Schema.Struct({ start: Schema.Number, end: Schema.Number })
            ),
          })
        ),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, read)
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

/** Invitations mail received, for the card above the message. */
export class InvitationsGroup extends HttpApiGroup.make("invitations")
  .add(
    HttpApiEndpoint.get("get", "/api/calendar/invitations", {
      query: { mailboxId: Schema.String, messageId: Schema.String },
      success: Schema.Struct({ ...ok, invitation: Schema.NullOr(Invitation) }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("answer", "/api/calendar/invitations/answer", {
      payload: Schema.Struct({
        mailboxId: Schema.String,
        messageId: Schema.String,
        answer: InvitationAnswer,
      }),
      success: Schema.Struct({ ...ok, eventId: Schema.NullOr(Schema.String) }),
      error: ApiFailure,
    })
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

/** An appointment found in a plain message, in the reader's time zone. */
export const MailEvent = Schema.Struct({
  title: Schema.String,
  location: Schema.String,
  allDay: Schema.Boolean,
  start: Millis,
  end: Millis,
  timeZone: Schema.String,
  /** The event made from it, once added. */
  eventId: Schema.NullOr(Schema.String),
});

export type MailEvent = typeof MailEvent.Type;

/** Appointments found in mail, for "Add to calendar" above the message. */
export class MailEventsGroup extends HttpApiGroup.make("mailEvents")
  .add(
    HttpApiEndpoint.get("get", "/api/calendar/mail-events", {
      query: {
        mailboxId: Schema.String,
        messageId: Schema.String,
        /** This device's zone, for wall-clock times until the person picks one. */
        zone: Schema.optional(Schema.String),
        /** When the message arrived, as an ISO 8601 string. */
        receivedAt: Schema.optional(Schema.String),
      },
      success: Schema.Struct({
        ...ok,
        event: Schema.NullOr(MailEvent),
        /** It came just now, and may still be being read. */
        arriving: Schema.Boolean,
      }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("add", "/api/calendar/mail-events/add", {
      payload: Schema.Struct({
        mailboxId: Schema.String,
        messageId: Schema.String,
      }),
      success: Schema.Struct({ ...ok, eventId: Schema.String }),
      error: ApiFailure,
    })
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

/** The person's booking pages, their teams' to share, and what guests booked with them. */
export class BookingGroup extends HttpApiGroup.make("booking")
  .add(
    HttpApiEndpoint.get("types", "/api/calendar/booking-types", {
      query: {
        /** This device's zone, for the first pages' hours until the person picks one. */
        zone: Schema.optional(Schema.String),
      },
      success: Schema.Struct({
        ...ok,
        types: Schema.Array(BookingType),
        /** Their teams' pages that are on; set up in Administration. */
        teams: Schema.Array(SharedBookingType),
        /** From the person's name, theirs for good. */
        handle: Schema.String,
        /** Where the booking pages are: `<base>/<handle>/<slug>`. */
        base: Schema.String,
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.post("createType", "/api/calendar/booking-types", {
      payload: BookingTypeInput,
      success: Schema.Struct({ ...ok, type: BookingType }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }),
    HttpApiEndpoint.put("updateType", "/api/calendar/booking-types/:id", {
      params: { id: Schema.String },
      payload: BookingTypeInput,
      success: Schema.Struct({ ...ok, type: BookingType }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.delete("deleteType", "/api/calendar/booking-types/:id", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }),
    HttpApiEndpoint.get("bookings", "/api/calendar/bookings", {
      success: Schema.Struct({ ...ok, bookings: Schema.Array(Booking) }),
      error: ApiFailure,
    }).annotate(OAuthScope, read),
    HttpApiEndpoint.delete("cancel", "/api/calendar/bookings/:id", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, write)
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

/** A team's calendar, as Administration has it. */
export const TeamCalendar = Schema.Struct({
  color: CalendarColor,
  events: Schema.Number,
});

export type TeamCalendar = typeof TeamCalendar.Type;

/** A team's booking pages, and what one is made from, as Administration has them. */
export const TeamBooking = Schema.Struct({
  types: Schema.Array(TeamBookingType),
  /** Where the pages are: `<base>/<handle>/<slug>`. */
  base: Schema.String,
  /** The team's, once it has a page; until then what it's likely to be. */
  handle: Schema.String,
  /** Who can host: the team's active people. */
  people: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String })
  ),
  /** The team's shared inboxes; null without mail. */
  senders: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ mailboxId: Schema.String, address: Schema.String })
    )
  ),
});

export type TeamBooking = typeof TeamBooking.Type;

/** What a person has in the calendar, for their page in Administration. */
export const CalendarPerson = Schema.Struct({
  calendars: Schema.Number,
  events: Schema.Number,
  bookingTypes: Schema.Number,
  upcomingBookings: Schema.Number,
});

export type CalendarPerson = typeof CalendarPerson.Type;

const manage = { allOf: [MANAGE_CALENDARS_SCOPE] };

/**
 * Teams' calendars and booking pages, and people's calendar data, under /api/admin/calendars,
 * for members given "Manage calendars" (administrators always are): the
 * handlers check it.
 */
export class CalendarAdminGroup extends HttpApiGroup.make("calendarAdmin")
  .add(
    /** The team's calendar; null while it's off. */
    HttpApiEndpoint.get("team", "/api/admin/calendars/teams/:teamId", {
      params: { teamId: Schema.String },
      success: Schema.Struct({
        ...ok,
        calendar: Schema.NullOr(TeamCalendar),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, manage),
    /** Turns it on, or changes its color. */
    HttpApiEndpoint.put("saveTeam", "/api/admin/calendars/teams/:teamId", {
      params: { teamId: Schema.String },
      payload: Schema.Struct({ color: Schema.optional(CalendarColor) }),
      success: Schema.Struct({ ...ok, calendar: TeamCalendar }),
      error: ApiFailure,
    }).annotate(OAuthScope, manage),
    /** Turns it off: its events go with it. */
    HttpApiEndpoint.delete("deleteTeam", "/api/admin/calendars/teams/:teamId", {
      params: { teamId: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, manage),
    HttpApiEndpoint.get(
      "teamBooking",
      "/api/admin/calendars/teams/:teamId/booking-types",
      {
        params: { teamId: Schema.String },
        success: Schema.Struct({ ...ok, ...TeamBooking.fields }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, manage),
    HttpApiEndpoint.post(
      "createTeamType",
      "/api/admin/calendars/teams/:teamId/booking-types",
      {
        params: { teamId: Schema.String },
        payload: TeamBookingTypeInput,
        success: Schema.Struct({ ...ok, type: TeamBookingType }).pipe(
          HttpApiSchema.status(201)
        ),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, manage),
    HttpApiEndpoint.put(
      "updateTeamType",
      "/api/admin/calendars/teams/:teamId/booking-types/:id",
      {
        params: { teamId: Schema.String, id: Schema.String },
        payload: TeamBookingTypeInput,
        success: Schema.Struct({ ...ok, type: TeamBookingType }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, manage),
    HttpApiEndpoint.delete(
      "deleteTeamType",
      "/api/admin/calendars/teams/:teamId/booking-types/:id",
      {
        params: { teamId: Schema.String, id: Schema.String },
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, manage),
    /** What a person has; null for one who never opened the calendar. */
    HttpApiEndpoint.get("person", "/api/admin/calendars/people/:userId", {
      params: { userId: Schema.String },
      success: Schema.Struct({
        ...ok,
        person: Schema.NullOr(CalendarPerson),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, manage),
    HttpApiEndpoint.delete("erase", "/api/admin/calendars/people/:userId", {
      params: { userId: Schema.String },
      success: Schema.Struct({
        ...ok,
        /** Upcoming bookings cancelled, their guests told. */
        cancelled: Schema.Number,
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, manage)
  )
  .middleware(ReadableInput)
  .middleware(Authenticated) {}

export class CalendarApi extends HttpApi.make("calendar")
  .add(CalendarsGroup)
  .add(EventsGroup)
  .add(InvitationsGroup)
  .add(MailEventsGroup)
  .add(BookingGroup)
  .add(CalendarAdminGroup) {}
