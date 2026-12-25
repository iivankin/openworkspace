import { runTool } from "@open-workspace/core/module";
import type { McpToolRegistrar } from "@open-workspace/core/module";
import { Schema } from "effect";
import { z } from "zod";

import {
  Booking,
  BookingType,
  Calendar,
  Occurrence,
  Preferences,
} from "../shared/api.ts";
import {
  CALENDAR_READ_SCOPE,
  CALENDAR_WRITE_SCOPE,
  MAX_DESCRIPTION,
  MAX_LOCATION,
  MAX_TITLE,
  MIN_REMINDER_MINUTES,
} from "../shared/module.ts";
import {
  DAY_MS,
  isTimeZone,
  parseInstant,
  wallClock,
  wallClockMs,
} from "../shared/time.ts";

/**
 * The calendar's MCP tools. Each calls the calendar's own API in-process,
 * which checks the person's access again. Times are ISO 8601 for the
 * model ("2026-12-08T14:00:00+01:00"); the API takes milliseconds.
 */

const time = z
  .string()
  .describe(
    "An ISO 8601 date-time, e.g. 2026-12-08T14:00:00+01:00. Without an offset it's in the timeZone given with it, or the person's."
  );

const ms = (value: string) => {
  const parsed = Date.parse(value);

  if (Number.isNaN(parsed)) {
    throw new Error(`${value} isn't an ISO 8601 date-time`);
  }

  return parsed;
};

/** The instant an ISO time names, in `timeZone` when it has no offset. */
function instant(value: string, timeZone: string) {
  if (!isTimeZone(timeZone)) throw new Error(`“${timeZone}” isn't a time zone`);

  const parsed = parseInstant(value, timeZone);

  if (parsed === null) throw new Error(`${value} isn't an ISO 8601 date-time`);

  return parsed;
}

/** The day an ISO time names where it was written, as an all-day event keeps it: midnight UTC. */
const day = (value: string) => ms(`${value.slice(0, 10)}T00:00:00Z`);

/** An occurrence with ISO times, as the model reads them. */
const readable = (item: Occurrence) => ({
  ...item,
  start: new Date(item.start).toISOString(),
  end: new Date(item.end).toISOString(),
  occurrence:
    item.occurrence === null ? null : new Date(item.occurrence).toISOString(),
});

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const eventFields = {
  title: z.string().min(1).max(MAX_TITLE),
  start: time,
  end: time,
  allDay: z
    .boolean()
    .optional()
    .describe(
      "A whole-day event: start and end are days (the end is the day after the last)."
    ),
  timeZone: z
    .string()
    .optional()
    .describe(
      "The IANA zone it repeats in, e.g. Europe/Berlin. Defaults to the person's."
    ),
  location: z.string().max(MAX_LOCATION).optional(),
  description: z.string().max(MAX_DESCRIPTION).optional(),
  rrule: z
    .string()
    .nullable()
    .optional()
    .describe("An RRULE value such as FREQ=WEEKLY;BYDAY=MO,WE, or null."),
  reminders: z
    .array(z.number().int().min(MIN_REMINDER_MINUTES))
    .max(5)
    .optional()
    .describe(
      "Minutes before the start; without it, a new event reminds ten minutes before (an all-day one doesn't), and a changed one as it did. For an all-day event, below zero is after its midnight: -540 is 9:00 on the day."
    ),
  busy: z
    .boolean()
    .optional()
    .describe(
      "Whether it makes the person busy: colleagues see it, and booking pages offer no times then. Without it, a timed event does and an all-day one doesn't."
    ),
  guests: z
    .array(z.string().email())
    .max(50)
    .optional()
    .describe("Addresses to invite; they're emailed an invitation."),
  mailboxId: z
    .string()
    .optional()
    .describe(
      "The mailbox invitations go out from (list_calendar_senders); needed with guests."
    ),
  calendarId: z
    .string()
    .optional()
    .describe("Which calendar (list_calendars); the default one if left out."),
};

/** How long a day given a time lasts when its end isn't given. */
const HOUR_MS = 3_600_000;

/** What the API answered, checked against its own schema. */
const CalendarList = Schema.decodeUnknownSync(
  Schema.Struct({ calendars: Schema.Array(Calendar), preferences: Preferences })
);

const OccurrenceList = Schema.decodeUnknownSync(
  Schema.Struct({ occurrences: Schema.Array(Occurrence) })
);

const OneEvent = Schema.decodeUnknownSync(Schema.Struct({ event: Occurrence }));

const BookingList = Schema.decodeUnknownSync(
  Schema.Struct({ bookings: Schema.Array(Booking) })
);

const BookingTypeList = Schema.decodeUnknownSync(
  Schema.Struct({
    handle: Schema.String,
    types: Schema.Array(BookingType),
  })
);

const BusyList = Schema.decodeUnknownSync(
  Schema.Struct({
    people: Schema.Array(
      Schema.Struct({
        address: Schema.String,
        busy: Schema.Array(
          Schema.Struct({ start: Schema.Number, end: Schema.Number })
        ),
      })
    ),
  })
);

export const registerCalendarTools: McpToolRegistrar = (tool, { api }) => {
  const defaults = async () => {
    const list = CalendarList(await api.json("/calendar/calendars"));

    return {
      calendarId:
        list.calendars.find((calendar) => calendar.isDefault)?.id ??
        list.calendars[0]?.id ??
        "",
      timeZone: list.preferences.timeZone,
    };
  };

  /** The API's event input from the tool's, with the person's defaults. */
  const input = async (fields: {
    title: string;
    start: string;
    end: string;
    allDay?: boolean | undefined;
    timeZone?: string | undefined;
    location?: string | undefined;
    description?: string | undefined;
    rrule?: string | null | undefined;
    reminders?: number[] | undefined;
    busy?: boolean | undefined;
    guests?: string[] | undefined;
    mailboxId?: string | undefined;
    calendarId?: string | undefined;
  }) => {
    const fallback = await defaults();
    const allDay = fields.allDay ?? false;
    const timeZone = fields.timeZone ?? fallback.timeZone;

    const read = (value: string) =>
      allDay ? day(value) : instant(value, timeZone);

    return {
      calendarId: fields.calendarId ?? fallback.calendarId,
      title: fields.title,
      description: fields.description ?? "",
      location: fields.location ?? "",
      start: read(fields.start),
      end: read(fields.end),
      allDay,
      timeZone,
      rrule: fields.rrule ?? null,
      reminders: fields.reminders,
      busy: fields.busy,
      guests: (fields.guests ?? []).map((address) => ({ address })),
      mailboxId: fields.mailboxId ?? null,
    };
  };

  tool(CALENDAR_READ_SCOPE)(
    "list_calendars",
    {
      title: "List calendars",
      description:
        "List the person's calendars and their preferences (time zone, default calendar). One with a teamId is a team's: everyone on the team sees and changes its events.",
      annotations: readOnly,
    },
    () => runTool(() => api.json("/calendar/calendars"))
  );

  tool(CALENDAR_READ_SCOPE)(
    "list_calendar_senders",
    {
      title: "List invitation senders",
      description: "List the mailboxes the person can send invitations from.",
      annotations: readOnly,
    },
    () => runTool(() => api.json("/calendar/senders"))
  );

  tool(CALENDAR_READ_SCOPE)(
    "list_events",
    {
      title: "List events",
      description:
        "List the events on the person's calendars, their teams' included, between two times (at most 400 days apart), each repeat of a series on its own. Optionally search titles, places and guests.",
      inputSchema: z.object({
        from: time,
        to: time,
        query: z.string().optional(),
      }),
      annotations: readOnly,
    },
    ({ from, to, query }) =>
      runTool(async () => {
        const { timeZone } = await defaults();

        const params = new URLSearchParams({
          from: String(instant(from, timeZone)),
          to: String(instant(to, timeZone)),
        });

        if (query) params.set("q", query);

        const list = OccurrenceList(
          await api.json(`/calendar/events?${params}`)
        );

        return { events: list.occurrences.map(readable) };
      })
  );

  tool(CALENDAR_READ_SCOPE)(
    "find_busy_times",
    {
      title: "Find busy times",
      description:
        "When colleagues in the workspace are busy between two times, to find a time that suits them. Shows only busy blocks, never what the events are.",
      inputSchema: z.object({
        people: z.array(z.string().email()).min(1).max(20),
        from: time,
        to: time,
      }),
      annotations: readOnly,
    },
    ({ people, from, to }) =>
      runTool(async () => {
        const { timeZone } = await defaults();

        const params = new URLSearchParams({
          from: String(instant(from, timeZone)),
          to: String(instant(to, timeZone)),
          people: people.join(","),
        });

        const result = BusyList(await api.json(`/calendar/busy?${params}`));

        return {
          people: result.people.map((person) => ({
            address: person.address,
            busy: person.busy.map((block) => ({
              start: new Date(block.start).toISOString(),
              end: new Date(block.end).toISOString(),
            })),
          })),
        };
      })
  );

  tool(CALENDAR_WRITE_SCOPE)(
    "create_event",
    {
      title: "Create an event",
      description:
        "Add an event to the person's calendar. Guests get an invitation by email from mailboxId.",
      inputSchema: z.object(eventFields),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (fields) =>
      runTool(async () => {
        const created = OneEvent(
          await api.json("/calendar/events", {
            method: "POST",
            json: await input(fields),
          })
        );

        return { event: readable(created.event) };
      })
  );

  tool(CALENDAR_WRITE_SCOPE)(
    "update_event",
    {
      title: "Change an event",
      description:
        "Change an event; fields left out keep their value, and a start without an end moves it, as long as it was. For a repeating event, scope says which repeats: this one, following ones, or all. Without a scope, a repeat named by its occurrence (its start, as list_events gives it), or a changed repeat's own eventId, changes alone; anything else changes whole. Guests get the update by email.",
      inputSchema: z
        .object(eventFields)
        .partial()
        .extend({
          eventId: z.string(),
          scope: z.enum(["this", "following", "all"]).optional(),
          occurrence: time
            .optional()
            .describe(
              "The start of the repeat being changed, as list_events gave it."
            ),
        }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    (fields) =>
      runTool(async () => {
        const { event } = OneEvent(
          await api.json(
            `/calendar/events/${encodeURIComponent(fields.eventId)}`
          )
        );

        const home = (await defaults()).timeZone;

        const occurrence =
          fields.occurrence === undefined
            ? null
            : instant(fields.occurrence, home);

        // An occurrence of the series the id names; a changed one is where it is.
        const shift =
          occurrence === null || event.occurrence !== null
            ? 0
            : occurrence - event.start;

        const allDay = fields.allDay ?? event.allDay;

        // A day has no zone of its own: given a time, it's in the person's.
        const timeZone =
          fields.timeZone ?? (event.allDay ? home : event.timeZone);

        // The person says a time in their own zone, wherever the event is.
        const read = (value: string) =>
          allDay ? day(value) : instant(value, fields.timeZone ?? home);

        // A timed event made all-day takes the days it's on.
        const dayOf = (at: number) =>
          allDay && !event.allDay
            ? wallClockMs({
                ...wallClock(at, timeZone),
                hour: 0,
                minute: 0,
                second: 0,
              })
            : at;

        const was = event.start + shift;
        const ended = event.end + shift;

        const start =
          fields.start === undefined ? dayOf(was) : read(fields.start);

        const length =
          allDay === event.allDay
            ? ended - was
            : allDay
              ? dayOf(Math.max(was, ended - 1)) + DAY_MS - dayOf(was)
              : HOUR_MS;

        const end =
          fields.end === undefined ? start + length : read(fields.end);

        // An invitation's words and guests are its organizer's.
        const own = event.answer === null;

        await api.json(
          `/calendar/events/${encodeURIComponent(event.eventId)}`,
          {
            method: "PUT",
            json: {
              calendarId: fields.calendarId ?? event.calendarId,
              title: fields.title ?? event.title,
              description: own
                ? (fields.description ?? event.description)
                : undefined,
              location: own ? (fields.location ?? event.location) : undefined,
              start,
              end,
              allDay,
              timeZone,
              rrule: fields.rrule === undefined ? event.rrule : fields.rrule,
              reminders: fields.reminders,
              busy: fields.busy,
              guests: own
                ? (
                    fields.guests ??
                    event.attendees.map((attendee) => attendee.address)
                  ).map((address) => ({ address }))
                : undefined,
              mailboxId: fields.mailboxId ?? event.organizer?.mailboxId ?? null,
              scope: fields.scope,
              occurrence,
            },
          }
        );

        return { ok: true };
      })
  );

  tool(CALENDAR_WRITE_SCOPE)(
    "delete_event",
    {
      title: "Delete an event",
      description:
        "Delete an event. For a repeating one, scope says which repeats: this one, following ones, or all. Without a scope, a repeat named by its occurrence (its start, as list_events gives it), or a changed repeat's own eventId, goes alone; anything else goes whole. Guests are told by email; deleting an invitation declines it. Of a repeating invitation, one occurrence or all of it can go, not the following ones: when it ends is the organizer's to say.",
      inputSchema: z.object({
        eventId: z.string(),
        scope: z.enum(["this", "following", "all"]).optional(),
        occurrence: time.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ eventId, scope, occurrence }) =>
      runTool(async () => {
        const params = new URLSearchParams();

        if (scope) params.set("scope", scope);

        if (occurrence) {
          const { timeZone } = await defaults();
          params.set("occurrence", String(instant(occurrence, timeZone)));
        }

        await api.json(
          `/calendar/events/${encodeURIComponent(eventId)}?${params}`,
          { method: "DELETE" }
        );

        return { ok: true };
      })
  );

  tool(CALENDAR_WRITE_SCOPE)(
    "answer_invitation",
    {
      title: "Answer an invitation",
      description:
        "Accept, tentatively accept or decline an invitation on the person's calendar; the organizer is told. For a repeating event, scope says this one or all. Without a scope, a repeat named by its occurrence (its start, as list_events gives it), or a changed repeat's own eventId, is answered alone; anything else is answered whole.",
      inputSchema: z.object({
        eventId: z.string(),
        answer: z.enum(["ACCEPTED", "TENTATIVE", "DECLINED"]),
        scope: z.enum(["this", "all"]).optional(),
        occurrence: time.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ eventId, answer, scope, occurrence }) =>
      runTool(async () =>
        api.json(`/calendar/events/${encodeURIComponent(eventId)}/answer`, {
          method: "POST",
          json: {
            answer,
            scope,
            occurrence: occurrence
              ? instant(occurrence, (await defaults()).timeZone)
              : null,
          },
        })
      )
  );

  tool(CALENDAR_READ_SCOPE)(
    "list_bookings",
    {
      title: "List bookings",
      description:
        "List upcoming meetings guests booked on the person's booking pages.",
      annotations: readOnly,
    },
    () =>
      runTool(async () => {
        const result = BookingList(await api.json("/calendar/bookings"));

        return {
          bookings: result.bookings.map((booking) => ({
            ...booking,
            start: new Date(booking.start).toISOString(),
            end: new Date(booking.end).toISOString(),
          })),
        };
      })
  );

  tool(CALENDAR_READ_SCOPE)(
    "list_booking_types",
    {
      title: "List booking pages",
      description:
        "List the person's booking pages (the kinds of meeting guests can book): each one's title, length, hours, limits, whether it's on, and its public link.",
      annotations: readOnly,
    },
    () =>
      runTool(async () => {
        const result = BookingTypeList(
          await api.json("/calendar/booking-types")
        );

        return {
          handle: result.handle,
          types: result.types.map((type) => ({
            id: type.id,
            title: type.title,
            slug: type.slug,
            description: type.description,
            location: type.location,
            durationMinutes: type.duration,
            enabled: type.enabled,
            url: type.url,
            timeZone: type.timeZone,
            weekly: type.weekly,
            noticeMinutes: type.notice,
            horizonDays: type.horizon,
            dailyCap: type.dailyCap,
          })),
        };
      })
  );

  tool(CALENDAR_WRITE_SCOPE)(
    "cancel_booking",
    {
      title: "Cancel a booking",
      description:
        "Cancel a meeting a guest booked on the person's booking page, by its id from list_bookings. The guest is told by email, and the time opens again.",
      inputSchema: z.object({ bookingId: z.string() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ bookingId }) =>
      runTool(async () => {
        await api.json(`/calendar/bookings/${encodeURIComponent(bookingId)}`, {
          method: "DELETE",
        });

        return { ok: true };
      })
  );
};
