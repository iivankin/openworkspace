import { z } from "zod";

import {
  GoogleRefusal,
  pages,
  serviceAccountToken,
} from "../directory/google.ts";
import type { ServiceAccountKey } from "../directory/google.ts";
import type { Fetch } from "../oauth.ts";
import { API_FRAME, timeValue, vevent } from "./ics.ts";
import type { SourceCalendar } from "./ics.ts";
import { NoCalendars } from "./source.ts";
import type { Account } from "./source.ts";

/**
 * A Google Workspace's calendars, with a service account that acts as each
 * person in turn (domain-wide delegation): the ones they own, not those
 * others share with them or the holidays they follow.
 */

const USERS_SCOPE =
  "https://www.googleapis.com/auth/admin.directory.user.readonly";

const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

const usersPage = z.object({
  users: z
    .array(
      z.object({
        primaryEmail: z.string(),
        suspended: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
    )
    .optional(),
});

/** Everyone in the organization who can sign in. */
export async function googleAccounts(
  key: ServiceAccountKey,
  options: { admin: string; customer?: string; fetch: Fetch }
) {
  const token = await serviceAccountToken(
    key,
    options.admin,
    [USERS_SCOPE],
    options.fetch
  );

  const url = new URL(
    "https://admin.googleapis.com/admin/directory/v1/users?maxResults=500&projection=basic"
  );

  url.searchParams.set("customer", options.customer ?? "my_customer");

  const users = await pages(
    token,
    url,
    usersPage,
    (page) => page.users,
    options.fetch
  );

  return users.flatMap((user) =>
    user.suspended || user.archived
      ? []
      : [{ id: user.primaryEmail, address: user.primaryEmail }]
  ) satisfies Account[];
}

const reminder = z.object({ minutes: z.number() });

const calendarsPage = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        summary: z.string().optional(),
        summaryOverride: z.string().optional(),
        primary: z.boolean().optional(),
        accessRole: z.string(),
        dataOwner: z.string().optional(),
        defaultReminders: z.array(reminder).optional(),
      })
    )
    .optional(),
});

const time = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
  timeZone: z.string().optional(),
});

type Time = z.infer<typeof time>;

const googleEvent = z.object({
  id: z.string(),
  iCalUID: z.string().optional(),
  status: z.string().optional(),
  eventType: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  hangoutLink: z.string().optional(),
  start: time.optional(),
  end: time.optional(),
  recurrence: z.array(z.string()).optional(),
  recurringEventId: z.string().optional(),
  originalStartTime: time.optional(),
  transparency: z.string().optional(),
  updated: z.string().optional(),
  attendees: z
    .array(
      z.object({
        self: z.boolean().optional(),
        responseStatus: z.string().optional(),
      })
    )
    .optional(),
  reminders: z
    .object({
      useDefault: z.boolean().optional(),
      overrides: z.array(reminder).optional(),
    })
    .optional(),
});

type GoogleEvent = z.infer<typeof googleEvent>;

const eventsPage = z.object({ items: z.array(googleEvent).optional() });

/** What a clock in `zone` shows at an instant: "2027-04-05T09:00:00". */
const clockIn = (ms: number, zone: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .format(ms)
    .replace(" ", "T");

/** A time in its own zone: Google writes its offset in the calendar's. */
function inZone({ date, dateTime, timeZone }: Time) {
  if (date !== undefined) return timeValue.day(date);
  const ms = Date.parse(dateTime ?? "");

  if (timeZone === undefined || timeZone === "UTC") return timeValue.utc(ms);

  return timeValue.local(clockIn(ms, timeZone), timeZone);
}

const instant = ({ date, dateTime }: Time) =>
  date === undefined
    ? timeValue.utc(Date.parse(dateTime ?? ""))
    : timeValue.day(date);

/** Not events someone made: contacts' birthdays, and where they work from. */
const NOT_EVENTS = new Set(["birthday", "workingLocation"]);

const declined = (event: GoogleEvent) =>
  event.attendees?.some(
    ({ self, responseStatus }) => self && responseStatus === "declined"
  ) ?? false;

/** A calendar's events, a series' cancelled occurrences as its EXDATEs. */
export function googleEvents(
  events: GoogleEvent[],
  defaultReminders: { minutes: number }[]
) {
  const uids = new Map(events.map(({ id, iCalUID }) => [id, iCalUID]));
  const left = new Map<string, string[]>();

  for (const event of events) {
    const { recurringEventId: series, originalStartTime: original } = event;

    if (!series || !original) continue;

    if (event.status !== "cancelled" && !declined(event)) continue;
    left.set(series, [
      ...(left.get(series) ?? []),
      `EXDATE${instant(original)}`,
    ]);
  }

  return events.flatMap((event) => {
    const { start, end, originalStartTime: original, reminders } = event;

    if (!start || !end || event.status === "cancelled") return [];

    if (NOT_EVENTS.has(event.eventType ?? "") || declined(event)) return [];

    const uid =
      event.iCalUID ?? uids.get(event.recurringEventId ?? "") ?? event.id;

    // An all-day event's default reminders aren't the calendar's timed ones.
    const usual = start.date === undefined ? defaultReminders : [];
    const picked = reminders?.useDefault ? usual : reminders?.overrides;

    return [
      vevent({
        uid,
        title: event.summary ?? "",
        description: event.description ?? "",
        location: event.location ?? event.hangoutLink ?? "",
        start: inZone(start),
        end: inZone(end),
        replaces: event.recurringEventId && original ? instant(original) : null,
        repeats: [...(event.recurrence ?? []), ...(left.get(event.id) ?? [])],
        free: event.transparency === "transparent",
        tentative: event.status === "tentative",
        reminders: (picked ?? []).map(({ minutes }) => minutes),
        changed: Date.parse(event.updated ?? "") || 0,
      }),
    ];
  });
}

const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

async function calendarList(token: string, fetchImpl: Fetch) {
  try {
    return await pages(
      token,
      new URL(`${CALENDAR_API}/users/me/calendarList?maxResults=250`),
      calendarsPage,
      (page) => page.items,
      fetchImpl
    );
  } catch (error) {
    if (error instanceof GoogleRefusal && error.reason === "notACalendarUser") {
      throw new NoCalendars("Google Calendar is off for them");
    }

    throw error;
  }
}

export async function googleCalendars(
  key: ServiceAccountKey,
  address: string,
  fetchImpl: Fetch
) {
  const token = await serviceAccountToken(
    key,
    address,
    [CALENDAR_SCOPE],
    fetchImpl
  );

  const list = await calendarList(token, fetchImpl);
  const calendars: SourceCalendar[] = [];

  for (const calendar of list) {
    // One several people own is its data owner's, not a copy for each.
    const theirs =
      calendar.primary ||
      (calendar.accessRole === "owner" &&
        (calendar.dataOwner ?? address).toLowerCase() ===
          address.toLowerCase());

    if (!theirs) continue;

    // oxlint-disable-next-line eslint/no-await-in-loop -- one calendar at a time stays under Google's quota for a person
    const events = await pages(
      token,
      new URL(
        `${CALENDAR_API}/calendars/${encodeURIComponent(calendar.id)}/events?maxResults=2500`
      ),
      eventsPage,
      (page) => page.items,
      fetchImpl
    );

    calendars.push({
      name: calendar.primary
        ? null
        : (calendar.summaryOverride ?? calendar.summary ?? calendar.id),
      frame: API_FRAME,
      events: googleEvents(events, calendar.defaultReminders ?? []),
    });
  }

  return calendars;
}
