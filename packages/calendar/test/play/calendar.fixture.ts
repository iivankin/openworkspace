/**
 * The calendar for Play tests: the fake API with core's and the calendar's
 * endpoints, and a small in-memory calendar (`FakeCalendar`) whose list
 * follows what was added, changed and deleted. The stack tests cover the
 * Worker's own rules (repeats, scopes, bookings).
 */
import type { SessionUser } from "@open-workspace/core/shared/api";
import { demoApi, demoWorkspace } from "@open-workspace/core/testing/play/demo";
import type {
  CoreGroups,
  Fakes,
  GroupsOf,
} from "@open-workspace/core/testing/play/fake-api";

import { CalendarApi } from "../../shared/api.ts";
import type {
  Calendar,
  EventInput,
  Occurrence,
  Preferences,
} from "../../shared/api.ts";

export type CalendarGroups = CoreGroups | GroupsOf<typeof CalendarApi>;

export type CalendarFakes = Fakes<CalendarGroups>;

export const HOUR = 3_600_000;

export const DAY = 24 * HOUR;

/** Who hears when an event is taken off, and until when; of a series, the same for this one and all. */
export const removal = (
  hears: Occurrence["removal"]["this"]["hears"],
  until: number
) => ({ this: { hears, until }, all: { hears, until } });

/** An occurrence with everything a test doesn't care about filled in. */
export function occurrence(
  fields: Partial<Occurrence> & Pick<Occurrence, "title" | "start" | "end">
) {
  const eventId =
    fields.eventId ??
    `evt_${fields.title.toLowerCase().replaceAll(/\W+/gu, "_")}`;

  const value: Occurrence = {
    key: eventId,
    eventId,
    calendarId: "cal_main",
    occurrence: null,
    description: "",
    location: "",
    allDay: false,
    timeZone: "UTC",
    rrule: null,
    status: "confirmed",
    busy: true,
    reminders: [10],
    organizer: null,
    attendees: [],
    answer: null,
    apart: false,
    booking: null,
    removal: removal(null, fields.end),
    ...fields,
  };

  return value;
}

/** The person's calendars and events, in memory. */
export class FakeCalendar {
  calendars: Calendar[] = [
    {
      id: "cal_main",
      name: "Calendar",
      color: "c1",
      hidden: false,
      isDefault: true,
      teamId: null,
      feed: false,
    },
  ];
  preferences: Preferences = {
    timeZone: "UTC",
    weekStart: "monday",
    defaultCalendarId: "cal_main",
    mailEvents: true,
  };
  events: Occurrence[];
  /** The mailboxes invitations can go out from: none, as without mail. */
  senders: { mailboxId: string; address: string; name: string }[] = [];
  private count = 0;

  constructor(events: Occurrence[] = []) {
    this.events = events;
  }

  private occurrenceOf(id: string, input: EventInput) {
    return occurrence({
      eventId: id,
      key: id,
      calendarId: input.calendarId,
      title: input.title,
      description: input.description ?? "",
      location: input.location ?? "",
      start: input.start,
      end: input.end,
      allDay: input.allDay,
      timeZone: input.timeZone,
      rrule: input.rrule ?? null,
      busy: input.busy ?? true,
      reminders: [...(input.reminders ?? [])],
      attendees: (input.guests ?? []).map((guest) => ({
        address: guest.address,
        name: guest.name ?? null,
        status: "NEEDS-ACTION" as const,
      })),
    });
  }

  fakes() {
    const fakes: CalendarFakes = {
      calendars: {
        list: () => ({
          ok: true,
          calendars: this.calendars,
          preferences: this.preferences,
        }),
        senders: () => ({ ok: true, senders: this.senders }),
        preferences: ({ payload }) => {
          this.preferences = {
            timeZone: payload.timeZone ?? this.preferences.timeZone,
            weekStart: payload.weekStart ?? this.preferences.weekStart,
            defaultCalendarId:
              payload.defaultCalendarId ?? this.preferences.defaultCalendarId,
            mailEvents: payload.mailEvents ?? this.preferences.mailEvents,
          };

          return { ok: true, preferences: this.preferences };
        },
      },
      booking: {
        types: () => ({
          ok: true,
          types: [],
          teams: [],
          handle: "sam",
          base: "https://example.com/book",
        }),
        bookings: () => ({ ok: true, bookings: [] }),
      },
      events: {
        list: ({ query }) => ({
          ok: true,
          occurrences: this.events.filter(
            (event) => event.start < query.to && event.end > query.from
          ),
        }),
        create: ({ payload }) => {
          this.count += 1;
          const event = this.occurrenceOf(`evt_new_${this.count}`, payload);
          this.events = [...this.events, event];

          return { ok: true, event };
        },
        update: ({ params, payload }) => {
          // SAFETY: what a change leaves out isn't among the body's fields, so the event's stay.
          this.events = this.events.map((event) =>
            event.eventId === params.id
              ? this.occurrenceOf(event.eventId, {
                  ...event,
                  guests: event.attendees,
                  mailboxId: null,
                  ...payload,
                } as EventInput)
              : event
          );

          return { ok: true, eventId: params.id };
        },
        delete: ({ params }) => {
          this.events = this.events.filter(
            (event) => event.eventId !== params.id
          );

          return { ok: true };
        },
        answer: ({ params, payload }) => {
          this.events = this.events.map((event) =>
            event.eventId === params.id &&
            (payload.scope !== "this" ||
              event.occurrence === payload.occurrence)
              ? { ...event, answer: payload.answer }
              : event
          );

          return { ok: true };
        },
      },
    };

    return fakes;
  }
}

/** The fake API with core's and the calendar's endpoints: the shell's answers, then `fakes`. */
export function calendarApi(
  user: SessionUser | null,
  fakes: CalendarFakes = {},
  workspace = demoWorkspace()
) {
  const api = demoApi<CalendarGroups>(user, {}, workspace, {
    apis: [CalendarApi],
  });

  api.answer(fakes);

  return api;
}
