import {
  AppPasswordError,
  can,
  createDb,
  deferWebhookTask,
  fail,
  queueWebhookEvent,
  ReadableInputLive,
  run,
  translateErrors,
  userTargetRefusal,
  WorkerRequest,
} from "@open-workspace/core/module";
import type { MountedApi } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { apiFailure, CurrentUser } from "@open-workspace/core/shared/api";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { CalendarApi } from "../shared/api.ts";
import {
  CALENDAR_WRITE_SCOPE,
  EVENT_CREATED_EVENT,
  MANAGE_CALENDARS,
  MAX_RANGE_DAYS,
} from "../shared/module.ts";
import { isTimeZone } from "../shared/time.ts";
import { calendarPerson, eraseCalendarData } from "./admin.ts";
import {
  bookingBase,
  deleteType,
  listTypes,
  ownHandle,
  publicType,
  saveTeamType,
  saveType,
  startBookingPages,
  teamBooking,
  teamPagesOf,
} from "./booking-types.ts";
import { cancelBooking, upcomingBookings } from "./booking.ts";
import {
  answerEvent,
  changeEvent,
  createEvent,
  deleteCalendar,
  removeEvent,
} from "./events.ts";
import type { Actor } from "./events.ts";
import {
  bringIcs,
  exportCalendar,
  importIcs,
  startFeed,
  stopFeed,
} from "./feeds.ts";
import {
  answerInvitation,
  invitationCard,
  justArrived,
} from "./invitations.ts";
import { addMailEvent, mailEventCard } from "./mail-events.ts";
import { mailInstalled, sendingMailboxes } from "./mail.ts";
import { startProfile } from "./profile.ts";
import { bookings, calendars, preferences } from "./schema.ts";
import { expand } from "./series.ts";
import {
  bookingLinks,
  busyBlocks,
  CalendarError,
  calendarFor,
  calendarsOf,
  createCalendar,
  eventFor,
  hideCalendar,
  hostedBy,
  listCalendars,
  ownCalendar,
  publicCalendar,
  publicOccurrence,
  seriesRows,
  rowsInRange,
  setUp,
} from "./store.ts";
import {
  deleteTeamCalendar,
  saveTeamCalendar,
  teamCalendar,
} from "./team-calendars.ts";

/**
 * The calendar's handlers: thin, over store.ts, events.ts, booking.ts and
 * invitations.ts, with a refusal (`CalendarError`) answered as the API's
 * `{ ok: false, error }`.
 */

// The calendar's refusals, answered as `{ ok: false, error }` by `run`.
translateErrors((error) =>
  error instanceof CalendarError || error instanceof AppPasswordError
    ? apiFailure(error.code, error.message)
    : undefined
);

const context = Effect.gen(function* () {
  const c = yield* WorkerRequest;
  const { user } = yield* CurrentUser;
  const db = createDb(c.env.DB);

  const [person] = yield* run(() =>
    db.select({ email: users.email }).from(users).where(eq(users.id, user.id))
  );

  const actor: Actor = {
    id: user.id,
    name: user.name,
    email: person?.email ?? "",
  };

  return { c, env: c.env, db, actor };
});

export const publicPreferences = (prefs: typeof preferences.$inferSelect) => ({
  timeZone: prefs.timeZone,
  weekStart: prefs.weekStart,
  defaultCalendarId: prefs.defaultCalendarId,
  mailEvents: mailInstalled() ? prefs.mailEvents : null,
});

/** Only for those given "Manage calendars". */
const requireManageCalendars = Effect.gen(function* () {
  const c = yield* WorkerRequest;

  if (!can(c, MANAGE_CALENDARS)) {
    return yield* fail(
      "FORBIDDEN",
      "You do not have permission to manage this"
    );
  }

  return { env: c.env, db: createDb(c.env.DB) };
});

/** The same, for a person the caller may act on (an administrator only by one). */
const requireManagePerson = (userId: string) =>
  Effect.gen(function* () {
    const admin = yield* requireManageCalendars;
    const c = yield* WorkerRequest;

    const refusal = yield* run(() => userTargetRefusal(c, admin.db, [userId]));

    if (refusal) return yield* fail(refusal.code, refusal.message);

    return admin;
  });

/** Whom a request may import for: the caller, or with "Manage calendars" anyone. */
const importsTo = (actor: Actor, address: string | undefined) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;
    const wanted = address?.trim().toLowerCase();

    const own = wanted === undefined || wanted === actor.email.toLowerCase();

    const writes =
      c.get("authKind") !== "oauth" ||
      c.get("oauthScopes").includes(CALENDAR_WRITE_SCOPE);

    if (own && writes) return actor.id;
    const { db } = yield* requireManageCalendars;

    const [person] = own
      ? [actor]
      : yield* run(() =>
          db
            .select({ id: users.id })
            .from(users)
            .where(eq(sql`lower(${users.email})`, wanted))
        );

    if (!person) {
      return yield* fail(
        "NOT_FOUND",
        `${address ?? ""} isn't in the workspace`
      );
    }

    yield* requireManagePerson(person.id);

    return person.id;
  });

const CalendarsHandlers = HttpApiBuilder.group(
  CalendarApi,
  "calendars",
  (handlers) =>
    handlers
      .handle("list", ({ query }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          const { prefs, rows } = yield* run(() =>
            listCalendars(db, actor.id, query.zone)
          );

          return {
            ok: true as const,
            calendars: rows.map((row) =>
              publicCalendar(row, prefs.defaultCalendarId)
            ),
            preferences: publicPreferences(prefs),
          };
        })
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          const row = yield* run(() => createCalendar(db, actor.id, payload));

          const prefs = yield* run(() => setUp(db, actor.id));

          return {
            ok: true as const,
            calendar: publicCalendar(row, prefs.defaultCalendarId),
          };
        })
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          const row = yield* run(async () => {
            const { hidden, ...changes } = payload;

            if (Object.values(changes).some((value) => value !== undefined)) {
              await ownCalendar(db, actor.id, params.id);

              // Drizzle leaves out the fields that are undefined (not sent).
              await db
                .update(calendars)
                .set(changes)
                .where(eq(calendars.id, params.id));
            }

            // Hiding is the person's own, also of a team's calendar.
            if (hidden !== undefined) {
              await calendarFor(db, actor.id, params.id);
              await hideCalendar(db, actor.id, params.id, hidden);
            }

            return calendarFor(db, actor.id, params.id);
          });

          const prefs = yield* run(() => setUp(db, actor.id));

          return {
            ok: true as const,
            calendar: publicCalendar(row, prefs.defaultCalendarId),
          };
        })
      )
      .handle("delete", ({ params }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;
          yield* run(() => deleteCalendar(env, actor, params.id));

          return { ok: true as const };
        })
      )
      .handle("feed", ({ params }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const url = yield* run(() => startFeed(env, actor.id, params.id));

          return { ok: true as const, url };
        })
      )
      .handle("startProfile", () =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;
          const url = yield* run(() => startProfile(env, actor.id));

          return { ok: true as const, url };
        })
      )
      .handle("export", ({ params }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const file = yield* run(() =>
            exportCalendar(env, actor.id, params.id)
          );

          return HttpServerResponse.text(file.body, {
            contentType: "text/calendar; charset=utf-8",
            headers: {
              "content-disposition": `attachment; filename="${file.filename}"`,
              "cache-control": "private, no-store",
            },
          });
        })
      )
      .handle("stopFeed", ({ params }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;
          yield* run(() => stopFeed(env, actor.id, params.id));

          return { ok: true as const };
        })
      )
      .handle("import", ({ params, payload }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          const result = yield* run(() =>
            importIcs(db, actor.id, params.id, payload.ics)
          );

          return { ok: true as const, ...result };
        })
      )
      .handle("bring", ({ payload }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;
          const userId = yield* importsTo(actor, payload.person);

          const result = yield* run(() =>
            bringIcs(db, userId, payload.calendar, payload.ics)
          );

          return { ok: true as const, ...result };
        })
      )
      .handle("preferences", ({ payload }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          const prefs = yield* run(async () => {
            await setUp(db, actor.id);

            if (
              payload.timeZone !== undefined &&
              !isTimeZone(payload.timeZone)
            ) {
              throw new CalendarError(
                "BAD_REQUEST",
                `“${payload.timeZone}” isn't a time zone`
              );
            }

            if (payload.defaultCalendarId !== undefined) {
              await ownCalendar(db, actor.id, payload.defaultCalendarId);
            }

            // Drizzle leaves out the fields that are undefined (not sent).
            const changes = {
              timeZone: payload.timeZone,
              timeZoneSet: payload.timeZone === undefined ? undefined : true,
              weekStart: payload.weekStart,
              defaultCalendarId: payload.defaultCalendarId,
              mailEvents: payload.mailEvents,
            };

            // Nothing sent: no row update to make.
            const [saved] = Object.values(changes).every(
              (value) => value === undefined
            )
              ? []
              : await db
                  .update(preferences)
                  .set(changes)
                  .where(eq(preferences.userId, actor.id))
                  .returning();

            return saved ?? (await setUp(db, actor.id));
          });

          return {
            ok: true as const,
            preferences: publicPreferences(prefs),
          };
        })
      )
      .handle("senders", () =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;
          const senders = yield* run(() => sendingMailboxes(env, actor.id));

          return {
            ok: true as const,
            senders: senders.map((sender) => ({
              mailboxId: sender.mailboxId,
              address: sender.address,
              name: sender.personal ? actor.name : sender.name,
            })),
          };
        })
      )
);

const checkRange = (from: number, to: number) =>
  to <= from || to - from > MAX_RANGE_DAYS * 86_400_000
    ? fail("BAD_REQUEST", `A range can be at most ${MAX_RANGE_DAYS} days`)
    : Effect.void;

/** The events in a range on the calendars the person shows. */
export async function occurrencesIn(
  db: ReturnType<typeof createDb>,
  userId: string,
  from: number,
  to: number,
  q?: string
) {
  await setUp(db, userId);

  const usable = await calendarsOf(db, userId);

  const rows = await rowsInRange(
    db,
    usable.filter((row) => !row.hidden).map((row) => row.id),
    from,
    to
  );

  const needle = q?.trim().toLowerCase() ?? "";

  const found = expand(rows, from, to).filter(
    (item) =>
      needle === "" ||
      item.row.title.toLowerCase().includes(needle) ||
      item.row.location.toLowerCase().includes(needle) ||
      item.row.attendees.some(
        (attendee) =>
          attendee.address.includes(needle) ||
          (attendee.name ?? "").toLowerCase().includes(needle)
      )
  );

  const links = await bookingLinks(
    db,
    found.map((item) => item.row.id)
  );

  return found.map((item) =>
    publicOccurrence(item, links.get(item.row.id) ?? null)
  );
}

const EventsHandlers = HttpApiBuilder.group(CalendarApi, "events", (handlers) =>
  handlers
    .handle("list", ({ query }) =>
      Effect.gen(function* () {
        yield* checkRange(query.from, query.to);
        const { db, actor } = yield* context;

        const occurrences = yield* run(() =>
          occurrencesIn(db, actor.id, query.from, query.to, query.q)
        );

        return { ok: true as const, occurrences };
      })
    )
    .handle("get", ({ params }) =>
      Effect.gen(function* () {
        const { db, actor } = yield* context;

        const event = yield* run(async () => {
          const { event: row } = await eventFor(db, actor.id, params.id);
          const links = await bookingLinks(db, [row.id]);

          // A changed occurrence: keyed and ruled as its series has it.
          const [item] =
            row.recurrenceId === 0
              ? []
              : expand(
                  await seriesRows(db, row.calendarId, row.uid),
                  row.startAt,
                  row.startAt + 1
                ).filter((found) => found.row.id === row.id);

          return publicOccurrence(
            item ?? {
              row,
              start: row.startAt,
              end: row.endAt,
              occurrence: row.recurrenceId === 0 ? null : row.recurrenceId,
            },
            links.get(row.id) ?? null
          );
        });

        return { ok: true as const, event };
      })
    )
    .handle("create", ({ payload }) =>
      Effect.gen(function* () {
        const { c, env, actor } = yield* context;
        const { notify, ...input } = payload;

        const row = yield* run(() =>
          createEvent(env, actor, input, notify ?? true)
        );

        const event = publicOccurrence({
          row,
          start: row.startAt,
          end: row.endAt,
          occurrence: null,
        });

        deferWebhookTask((eventId) =>
          queueWebhookEvent(c.env, {
            eventId,
            eventType: EVENT_CREATED_EVENT,
            occurredAt: Date.now(),
            source: {
              kind: "data",
              data: {
                event: {
                  id: event.eventId,
                  title: event.title,
                  start: new Date(event.start).toISOString(),
                  end: new Date(event.end).toISOString(),
                  allDay: event.allDay,
                  location: event.location,
                  guests: event.attendees.map((attendee) => attendee.address),
                },
                owner: { id: actor.id, name: actor.name },
              },
            },
          })
        );

        return { ok: true as const, event };
      })
    )
    .handle("update", ({ params, payload }) =>
      Effect.gen(function* () {
        const { env, actor } = yield* context;
        const { notify, ...change } = payload;

        const eventId = yield* run(() =>
          changeEvent(env, actor, params.id, change, notify ?? true)
        );

        return { ok: true as const, eventId };
      })
    )
    .handle("delete", ({ params, query }) =>
      Effect.gen(function* () {
        const { env, actor } = yield* context;
        yield* run(() =>
          removeEvent(env, actor, params.id, {
            scope: query.scope,
            occurrence: query.occurrence ?? null,
            notify: query.notify !== "false",
          })
        );

        return { ok: true as const };
      })
    )
    .handle("answer", ({ params, payload }) =>
      Effect.gen(function* () {
        const { env, actor } = yield* context;
        yield* run(() =>
          answerEvent(env, actor, params.id, payload.answer, {
            scope: payload.scope,
            occurrence: payload.occurrence ?? null,
          })
        );

        return { ok: true as const };
      })
    )
    .handle("busy", ({ query }) =>
      Effect.gen(function* () {
        yield* checkRange(query.from, query.to);
        const { db } = yield* context;

        const addresses = [
          ...new Set(
            query.people
              .split(",")
              .map((address) => address.trim().toLowerCase())
              .filter(Boolean)
          ),
        ].slice(0, 20);

        const people = yield* run(async () => {
          if (addresses.length === 0) return [];

          // Only the workspace's active people, and only when they're busy.
          const found = await db
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(
              and(
                inArray(sql`lower(${users.email})`, addresses),
                eq(users.status, "active")
              )
            );

          return Promise.all(
            found.map(async (person) => ({
              address: person.email.toLowerCase(),
              busy: await busyBlocks(db, person.id, query.from, query.to),
            }))
          );
        });

        return { ok: true as const, people };
      })
    )
);

const InvitationsHandlers = HttpApiBuilder.group(
  CalendarApi,
  "invitations",
  (handlers) =>
    handlers
      .handle("get", ({ query }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const invitation = yield* run(() =>
            invitationCard(env, actor, query.mailboxId, query.messageId)
          );

          return { ok: true as const, invitation };
        })
      )
      .handle("answer", ({ payload }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const eventId = yield* run(() =>
            answerInvitation(env, actor, payload)
          );

          return { ok: true as const, eventId };
        })
      )
);

const MailEventsHandlers = HttpApiBuilder.group(
  CalendarApi,
  "mailEvents",
  (handlers) =>
    handlers
      .handle("get", ({ query }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const event = yield* run(() => mailEventCard(env, actor, query));

          return {
            ok: true as const,
            event,
            arriving:
              event === null &&
              query.receivedAt !== undefined &&
              justArrived(Date.parse(query.receivedAt)),
          };
        })
      )
      .handle("add", ({ payload }) =>
        Effect.gen(function* () {
          const { env, actor } = yield* context;

          const eventId = yield* run(() =>
            addMailEvent(env, actor, payload.mailboxId, payload.messageId)
          );

          return { ok: true as const, eventId };
        })
      )
);

const CalendarAdminHandlers = HttpApiBuilder.group(
  CalendarApi,
  "calendarAdmin",
  (handlers) =>
    handlers
      .handle("team", ({ params }) =>
        Effect.gen(function* () {
          const { db } = yield* requireManageCalendars;
          const calendar = yield* run(() => teamCalendar(db, params.teamId));

          return { ok: true as const, calendar };
        })
      )
      .handle("saveTeam", ({ params, payload }) =>
        Effect.gen(function* () {
          const { db } = yield* requireManageCalendars;

          const calendar = yield* run(() =>
            saveTeamCalendar(db, params.teamId, payload.color)
          );

          return { ok: true as const, calendar };
        })
      )
      .handle("deleteTeam", ({ params }) =>
        Effect.gen(function* () {
          const { db } = yield* requireManageCalendars;
          yield* run(() => deleteTeamCalendar(db, params.teamId));

          return { ok: true as const };
        })
      )
      .handle("teamBooking", ({ params: { teamId } }) =>
        Effect.gen(function* () {
          const { env, db } = yield* requireManageCalendars;
          const booking = yield* run(() => teamBooking(env, db, teamId));

          return { ok: true as const, ...booking };
        })
      )
      .handle("createTeamType", ({ params, payload }) =>
        Effect.gen(function* () {
          const { env } = yield* requireManageCalendars;

          const type = yield* run(() =>
            saveTeamType(env, params.teamId, null, payload)
          );

          return { ok: true as const, type };
        })
      )
      .handle("updateTeamType", ({ params, payload }) =>
        Effect.gen(function* () {
          const { env } = yield* requireManageCalendars;

          const type = yield* run(() =>
            saveTeamType(env, params.teamId, params.id, payload)
          );

          return { ok: true as const, type };
        })
      )
      .handle("deleteTeamType", ({ params }) =>
        Effect.gen(function* () {
          const { db } = yield* requireManageCalendars;
          yield* run(() =>
            deleteType(db, { teamId: params.teamId }, params.id)
          );

          return { ok: true as const };
        })
      )
      .handle("person", ({ params }) =>
        Effect.gen(function* () {
          const { db } = yield* requireManagePerson(params.userId);
          const person = yield* run(() => calendarPerson(db, params.userId));

          return { ok: true as const, person };
        })
      )
      .handle("erase", ({ params }) =>
        Effect.gen(function* () {
          const { env } = yield* requireManagePerson(params.userId);

          const cancelled = yield* run(() =>
            eraseCalendarData(env, params.userId)
          );

          return { ok: true as const, cancelled };
        })
      )
);

const BookingHandlers = HttpApiBuilder.group(
  CalendarApi,
  "booking",
  (handlers) =>
    handlers
      .handle("types", ({ query }) =>
        Effect.gen(function* () {
          const { env, db, actor } = yield* context;

          const { rows, teams, handle } = yield* run(async () => {
            await startBookingPages(db, actor.id, query.zone);

            return {
              rows: await listTypes(db, { userId: actor.id }),
              teams: await teamPagesOf(env, db, actor.id),
              handle: await ownHandle(db, actor),
            };
          });

          return {
            ok: true as const,
            handle,
            base: bookingBase(env),
            types: rows.map((row) => publicType(row, bookingBase(env), handle)),
            teams,
          };
        })
      )
      .handle("createType", ({ payload }) =>
        Effect.gen(function* () {
          const { env, db, actor } = yield* context;

          const row = yield* run(() => saveType(env, actor.id, null, payload));

          const handle = yield* run(() => ownHandle(db, actor));

          return {
            ok: true as const,
            type: publicType(row, bookingBase(env), handle),
          };
        })
      )
      .handle("updateType", ({ params, payload }) =>
        Effect.gen(function* () {
          const { env, db, actor } = yield* context;

          const row = yield* run(() =>
            saveType(env, actor.id, params.id, payload)
          );

          const handle = yield* run(() => ownHandle(db, actor));

          return {
            ok: true as const,
            type: publicType(row, bookingBase(env), handle),
          };
        })
      )
      .handle("deleteType", ({ params }) =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;

          yield* run(() => deleteType(db, { userId: actor.id }, params.id));

          return { ok: true as const };
        })
      )
      .handle("bookings", () =>
        Effect.gen(function* () {
          const { db, actor } = yield* context;
          const rows = yield* run(() => upcomingBookings(db, actor.id));

          return {
            ok: true as const,
            bookings: rows.map(({ booking, typeTitle }) => ({
              id: booking.id,
              typeTitle,
              guestName: booking.guestName,
              guestEmail: booking.guestEmail,
              notes: booking.notes,
              start: booking.startAt,
              end: booking.endAt,
              eventId: booking.eventId,
            })),
          };
        })
      )
      .handle("cancel", ({ params }) =>
        Effect.gen(function* () {
          const { env, db, actor } = yield* context;
          yield* run(async () => {
            const [row] = await db
              .select({ id: bookings.id })
              .from(bookings)
              .where(and(eq(bookings.id, params.id), hostedBy([actor.id])));

            if (!row) throw new CalendarError("NOT_FOUND", "Booking not found");
            await cancelBooking(env, row.id, { host: actor.id });
          });

          return { ok: true as const };
        })
      )
);

export const calendarHttpApi: MountedApi = {
  // SAFETY: MountedApi takes any HttpApi; core serves it with these handlers.
  api: CalendarApi as never,
  handlers: Layer.mergeAll(
    CalendarsHandlers,
    EventsHandlers,
    InvitationsHandlers,
    MailEventsHandlers,
    CalendarAdminHandlers,
    BookingHandlers
  ).pipe(Layer.provide(ReadableInputLive)),
};
