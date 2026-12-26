import { ApiFailure } from "@open-workspace/core/shared/api";
import { ModuleSeeds } from "@open-workspace/core/ui/module-seeds";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { HttpApiClient, HttpApiClientError } from "effect/http-api";
import { AsyncResult } from "effect/reactivity";
import { Query, UiHttpApi } from "effect/ui";

import { CalendarApi, CalendarStartup } from "../shared/api";
import type { Calendar } from "../shared/api";
import { CALENDAR_MODULE } from "../shared/module";

/** The calendar API's typed client. The app's entry provides the `HttpClient`. */
export class CalendarClient extends Context.Service<
  CalendarClient,
  HttpApiClient.ForApi<typeof CalendarApi>
>()("calendar/CalendarClient") {
  static readonly layer = Layer.effect(
    CalendarClient,
    HttpApiClient.make(CalendarApi)
  );
}

/** Calendars, preferences and events: every write to them invalidates it. */
export const CalendarTag = Query.Tag("calendar/calendar");

/** Booking pages and what guests booked. */
export const BookingTag = Query.Tag("calendar/booking");

/** Invitations mail received (their cards follow the events they made). */
export const InvitationTag = Query.Tag("calendar/invitations");

const service = { api: CalendarApi, client: CalendarClient } as const;

/** This device's zone, which starts a person's calendar in it until they pick one. */
const deviceZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
})();

/** GetCalendars' arguments, the same everywhere so every screen shares one read. */
export const calendarsArgs = { query: { zone: deviceZone } };

const decodeStartup = Schema.decodeUnknownOption(CalendarStartup);

/**
 * What `read` finds in the calendar's startup data, the first time `key` asks
 * while it's fresh (`ModuleSeeds`); otherwise `fetch`, from the server.
 */
const orStartup = <A, E, R>(
  seeds: ModuleSeeds["Service"],
  key: string,
  read: (startup: typeof CalendarStartup.Type) => A | null,
  fetch: Effect.Effect<A, E, R>
) =>
  seeds.take(CALENDAR_MODULE, key).pipe(
    Effect.map((seed) =>
      Option.flatMap(Option.flatMap(seed, decodeStartup), (startup) =>
        Option.fromNullishOr(read(startup))
      )
    ),
    Effect.flatMap(
      Option.match({ onNone: () => fetch, onSome: Effect.succeed })
    )
  );

/** GET /api/calendar/calendars: the calendars and the person's preferences. */
export class GetCalendars extends Query.Service<GetCalendars>()(
  "calendar/GetCalendars",
  {
    ...UiHttpApi.schemas({ ...service, group: "calendars", endpoint: "list" }),
    staleTime: "1 minute",
    tags: [CalendarTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CalendarClient;
      const seeds = yield* ModuleSeeds;

      return (args) =>
        orStartup(
          seeds,
          "calendars",
          (startup) => startup.calendars,
          HttpApiClientError.wrap(client.calendars.list(args))
        );
    })
  );
}

/** GET /api/calendar/senders: the mailboxes invitations can go out from. */
export class GetSenders extends UiHttpApi.QueryService<GetSenders>()(
  "calendar/GetSenders",
  {
    ...service,
    group: "calendars",
    endpoint: "senders",
    staleTime: "5 minutes",
    tags: [CalendarTag],
  }
) {}

/** GET /api/calendar/events?from&to: the occurrences in a range. */
export class GetEvents extends Query.Service<GetEvents>()(
  "calendar/GetEvents",
  {
    ...UiHttpApi.schemas({ ...service, group: "events", endpoint: "list" }),
    staleTime: "30 seconds",
    // A calendar left open all day shows what guests and phones changed.
    refetchInterval: "1 minute",
    tags: [CalendarTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CalendarClient;
      const seeds = yield* ModuleSeeds;

      return (args) => {
        const { from, to } = args.query;

        return orStartup(
          seeds,
          "events",
          ({ events }) =>
            events !== null && events.from <= from && to <= events.to
              ? {
                  ok: true as const,
                  occurrences: events.occurrences.filter(
                    ({ start, end }) => start < to && end > from
                  ),
                }
              : null,
          HttpApiClientError.wrap(client.events.list(args))
        );
      };
    })
  );
}

/** GET /api/calendar/busy: when workspace people are busy, for guests. */
export class GetBusy extends UiHttpApi.QueryService<GetBusy>()(
  "calendar/GetBusy",
  {
    ...service,
    group: "events",
    endpoint: "busy",
    staleTime: "30 seconds",
    tags: [CalendarTag],
  }
) {}

export class CreateCalendar extends UiHttpApi.CommandService<CreateCalendar>()(
  "calendar/CreateCalendar",
  {
    ...service,
    group: "calendars",
    endpoint: "create",
    invalidates: () => [CalendarTag],
  }
) {}

/** PATCH: a calendar's name, color, or whether it shows (at once). */
export class UpdateCalendar extends UiHttpApi.CommandService<UpdateCalendar>()(
  "calendar/UpdateCalendar",
  {
    ...service,
    group: "calendars",
    endpoint: "update",
    runGroup: ["params"],
    invalidates: () => [CalendarTag],
    optimistic: ({ params, payload }) => [
      GetCalendars.patchAll((list) => ({
        ...list,
        calendars: list.calendars.map((calendar) =>
          calendar.id === params.id
            ? {
                ...calendar,
                name: payload.name ?? calendar.name,
                color: payload.color ?? calendar.color,
                hidden: payload.hidden ?? calendar.hidden,
              }
            : calendar
        ),
      })),
    ],
  }
) {}

export class DeleteCalendar extends UiHttpApi.CommandService<DeleteCalendar>()(
  "calendar/DeleteCalendar",
  {
    ...service,
    group: "calendars",
    endpoint: "delete",
    invalidates: () => [CalendarTag],
  }
) {}

export class StartFeed extends UiHttpApi.CommandService<StartFeed>()(
  "calendar/StartFeed",
  {
    ...service,
    group: "calendars",
    endpoint: "feed",
    invalidates: () => [CalendarTag],
  }
) {}

export class StartProfile extends UiHttpApi.CommandService<StartProfile>()(
  "calendar/StartProfile",
  { ...service, group: "calendars", endpoint: "startProfile" }
) {}

export class StopFeed extends UiHttpApi.CommandService<StopFeed>()(
  "calendar/StopFeed",
  {
    ...service,
    group: "calendars",
    endpoint: "stopFeed",
    invalidates: () => [CalendarTag],
  }
) {}

export class ImportIcs extends UiHttpApi.CommandService<ImportIcs>()(
  "calendar/ImportIcs",
  {
    ...service,
    group: "calendars",
    endpoint: "import",
    invalidates: () => [CalendarTag],
  }
) {}

export class SavePreferences extends UiHttpApi.CommandService<SavePreferences>()(
  "calendar/SavePreferences",
  {
    ...service,
    group: "calendars",
    endpoint: "preferences",
    invalidates: () => [CalendarTag, BookingTag],
  }
) {}

export class CreateEvent extends UiHttpApi.CommandService<CreateEvent>()(
  "calendar/CreateEvent",
  {
    ...service,
    group: "events",
    endpoint: "create",
    invalidates: () => [CalendarTag],
  }
) {}

export class UpdateEvent extends UiHttpApi.CommandService<UpdateEvent>()(
  "calendar/UpdateEvent",
  {
    ...service,
    group: "events",
    endpoint: "update",
    invalidates: () => [CalendarTag, BookingTag],
  }
) {}

export class DeleteEvent extends UiHttpApi.CommandService<DeleteEvent>()(
  "calendar/DeleteEvent",
  {
    ...service,
    group: "events",
    endpoint: "delete",
    invalidates: () => [CalendarTag, BookingTag, InvitationTag],
  }
) {}

/** POST: the person's answer to an event they were invited to. */
export class AnswerEvent extends UiHttpApi.CommandService<AnswerEvent>()(
  "calendar/AnswerEvent",
  {
    ...service,
    group: "events",
    endpoint: "answer",
    invalidates: () => [CalendarTag, InvitationTag],
  }
) {}

/** GET: the invitation a message carries, for its card. One that only just came is asked for again until the calendar has taken it in. */
export class GetInvitation extends UiHttpApi.QueryService<GetInvitation>()(
  "calendar/GetInvitation",
  {
    ...service,
    group: "invitations",
    endpoint: "get",
    staleTime: "30 seconds",
    refetchInterval: (result) =>
      AsyncResult.isSuccess(result) &&
      result.value.invitation?.state === "arriving"
        ? "3 seconds"
        : undefined,
    tags: [InvitationTag, CalendarTag],
  }
) {}

export class AnswerInvitation extends UiHttpApi.CommandService<AnswerInvitation>()(
  "calendar/AnswerInvitation",
  {
    ...service,
    group: "invitations",
    endpoint: "answer",
    invalidates: () => [InvitationTag, CalendarTag],
  }
) {}

/** GET /api/calendar/mail-events: the appointment a plain message names, if any. */
export class GetMailEvent extends UiHttpApi.QueryService<GetMailEvent>()(
  "calendar/GetMailEvent",
  {
    ...service,
    group: "mailEvents",
    endpoint: "get",
    staleTime: "30 seconds",
    refetchInterval: (result) =>
      AsyncResult.isSuccess(result) && result.value.arriving
        ? "3 seconds"
        : undefined,
    tags: [InvitationTag, CalendarTag],
  }
) {}

/** POST /api/calendar/mail-events/add: puts it on the default calendar. */
export class AddMailEvent extends UiHttpApi.CommandService<AddMailEvent>()(
  "calendar/AddMailEvent",
  {
    ...service,
    group: "mailEvents",
    endpoint: "add",
    invalidates: () => [InvitationTag, CalendarTag],
  }
) {}

export class GetBookingTypes extends UiHttpApi.QueryService<GetBookingTypes>()(
  "calendar/GetBookingTypes",
  {
    ...service,
    group: "booking",
    endpoint: "types",
    staleTime: "1 minute",
    tags: [BookingTag],
  }
) {}

export class GetBookings extends UiHttpApi.QueryService<GetBookings>()(
  "calendar/GetBookings",
  {
    ...service,
    group: "booking",
    endpoint: "bookings",
    staleTime: "30 seconds",
    tags: [BookingTag],
  }
) {}

export class CreateBookingType extends UiHttpApi.CommandService<CreateBookingType>()(
  "calendar/CreateBookingType",
  {
    ...service,
    group: "booking",
    endpoint: "createType",
    invalidates: () => [BookingTag],
  }
) {}

export class UpdateBookingType extends UiHttpApi.CommandService<UpdateBookingType>()(
  "calendar/UpdateBookingType",
  {
    ...service,
    group: "booking",
    endpoint: "updateType",
    invalidates: () => [BookingTag],
  }
) {}

export class DeleteBookingType extends UiHttpApi.CommandService<DeleteBookingType>()(
  "calendar/DeleteBookingType",
  {
    ...service,
    group: "booking",
    endpoint: "deleteType",
    invalidates: () => [BookingTag],
  }
) {}

export class CancelBooking extends UiHttpApi.CommandService<CancelBooking>()(
  "calendar/CancelBooking",
  {
    ...service,
    group: "booking",
    endpoint: "cancel",
    invalidates: () => [BookingTag, CalendarTag],
  }
) {}

/** The endpoints' refusals (`{ ok: false, error: { code, message } }`), as the API declares them. */
const isRefusal = Schema.is(Schema.Union(ApiFailure));

/** Whether what a call was for is gone, as an event deleted meanwhile. */
export const isGone = (error: ApiFailure | { readonly _tag: string }) =>
  isRefusal(error) && error.error.code === "NOT_FOUND";

/**
 * The API's own sentence for a refused call, or what to do when it couldn't
 * be reached (a transport or decoding error, whose message is for developers).
 */
export function failureMessage(error: ApiFailure | { readonly _tag: string }) {
  return isRefusal(error)
    ? error.error.message
    : "Couldn't reach the workspace. Check your connection and try again.";
}

/** Teams' calendars and booking pages, and people's calendar data, for Administration. */
export const CalendarAdminTag = Query.Tag("calendar/admin");

/** GET: a team's calendar, null while it's off. */
export class GetTeamCalendar extends UiHttpApi.QueryService<GetTeamCalendar>()(
  "calendar/GetTeamCalendar",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "team",
    staleTime: "30 seconds",
    tags: [CalendarAdminTag],
  }
) {}

/** PUT: turns a team's calendar on, or changes its color. */
export class SaveTeamCalendar extends UiHttpApi.CommandService<SaveTeamCalendar>()(
  "calendar/SaveTeamCalendar",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "saveTeam",
    invalidates: () => [CalendarAdminTag, CalendarTag],
  }
) {}

/** DELETE: a team's calendar with its events. */
export class DeleteTeamCalendar extends UiHttpApi.CommandService<DeleteTeamCalendar>()(
  "calendar/DeleteTeamCalendar",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "deleteTeam",
    invalidates: () => [CalendarAdminTag, CalendarTag],
  }
) {}

/** GET: a team's booking pages, and what one is made from. */
export class GetTeamBooking extends UiHttpApi.QueryService<GetTeamBooking>()(
  "calendar/GetTeamBooking",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "teamBooking",
    staleTime: "30 seconds",
    tags: [CalendarAdminTag],
  }
) {}

/** POST: one that all its hosts take turns the team's calendar on. */
export class CreateTeamBookingType extends UiHttpApi.CommandService<CreateTeamBookingType>()(
  "calendar/CreateTeamBookingType",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "createTeamType",
    invalidates: () => [CalendarAdminTag, CalendarTag, BookingTag],
  }
) {}

export class UpdateTeamBookingType extends UiHttpApi.CommandService<UpdateTeamBookingType>()(
  "calendar/UpdateTeamBookingType",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "updateTeamType",
    invalidates: () => [CalendarAdminTag, CalendarTag, BookingTag],
  }
) {}

export class DeleteTeamBookingType extends UiHttpApi.CommandService<DeleteTeamBookingType>()(
  "calendar/DeleteTeamBookingType",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "deleteTeamType",
    invalidates: () => [CalendarAdminTag, BookingTag],
  }
) {}

/** GET: what a person has in the calendar, null if they never opened it. */
export class GetCalendarPerson extends UiHttpApi.QueryService<GetCalendarPerson>()(
  "calendar/GetCalendarPerson",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "person",
    staleTime: "30 seconds",
    tags: [CalendarAdminTag],
  }
) {}

/** DELETE: someone's calendar data. */
export class EraseCalendarData extends UiHttpApi.CommandService<EraseCalendarData>()(
  "calendar/EraseCalendarData",
  {
    ...service,
    group: "calendarAdmin",
    endpoint: "erase",
    invalidates: () => [CalendarAdminTag, CalendarTag, BookingTag],
  }
) {}

/** The person's own calendars: what invitations, bookings, imports and new events go on. */
export const ownOf = (calendars: readonly Calendar[]) =>
  calendars.filter((calendar) => calendar.teamId === null);
