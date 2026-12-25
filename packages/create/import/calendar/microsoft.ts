import { z } from "zod";

import { readDirectoryPage } from "../directory/read.ts";
import { PageError, readPages } from "../idp/pages.ts";
import type { Fetch } from "../oauth.ts";
import { API_FRAME, timeValue, vevent } from "./ics.ts";
import type { SourceCalendar } from "./ics.ts";
import { NoCalendars } from "./source.ts";
import type { Account } from "./source.ts";

/**
 * A Microsoft 365 organization's calendars, with an Entra app of its own
 * that has Graph's application permissions User.Read.All and Calendars.Read
 * (a signed-in administrator can't read other people's calendars).
 */

const GRAPH = "https://graph.microsoft.com/v1.0/";
const HALF_HOUR = 30 * 60_000;

export type EntraApp = { tenant: string; client: string; secret: string };

const tokenSchema = z.object({
  access_token: z.string().optional(),
  error_description: z.string().optional(),
});

/** Graph signed in as the app: a token lasts an hour, a big import longer. */
export function graphApp(app: EntraApp, fetchImpl: Fetch) {
  const url = `https://login.microsoftonline.com/${z.guid().parse(app.tenant)}/oauth2/v2.0/token`;
  let current: { token: Promise<string>; at: number } | null = null;

  async function signIn() {
    const response = await fetchImpl(url, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: app.client,
        client_secret: app.secret,
        scope: "https://graph.microsoft.com/.default",
      }),
    });

    const answer = tokenSchema.safeParse(
      await response.json().catch(() => null)
    );

    const { access_token: token, error_description: why } = answer.data ?? {};

    if (token) return token;

    throw new Error(`Microsoft refused the app: ${why ?? response.status}`);
  }

  return () => {
    if (!current || Date.now() - current.at > HALF_HOUR) {
      current = { token: signIn(), at: Date.now() };
    }

    return current.token;
  };
}

type Token = ReturnType<typeof graphApp>;

const userSchema = z.object({
  id: z.string(),
  mail: z.string().nullable(),
  userPrincipalName: z.string(),
  userType: z.string().nullable(),
  accountEnabled: z.boolean(),
});

/** The organization's own people who can sign in. */
export async function microsoftAccounts(token: Token, fetchImpl: Fetch) {
  const users = await readPages(
    new URL(
      "users?$select=id,mail,userPrincipalName,userType,accountEnabled&$top=999",
      GRAPH
    ),
    `Bearer ${await token()}`,
    userSchema,
    fetchImpl,
    true
  );

  return users.flatMap((user) =>
    user.userType === "Guest" || !user.accountEnabled
      ? []
      : [{ id: user.id, address: user.mail || user.userPrincipalName }]
  ) satisfies Account[];
}

const calendarSchema = z.object({
  id: z.string(),
  name: z.string(),
  isDefaultCalendar: z.boolean().optional(),
  canEdit: z.boolean().optional(),
  owner: z.object({ address: z.string().nullish() }).nullish(),
});

const time = z.object({ dateTime: z.string() });

const recurrence = z.object({
  pattern: z.object({
    type: z.string(),
    interval: z.number(),
    month: z.number().optional(),
    dayOfMonth: z.number().optional(),
    daysOfWeek: z.array(z.string()).optional(),
    firstDayOfWeek: z.string().optional(),
    index: z.string().optional(),
  }),
  range: z.object({
    type: z.string(),
    endDate: z.string().optional(),
    numberOfOccurrences: z.number().optional(),
  }),
});

type Recurrence = z.infer<typeof recurrence>;

const eventSchema = z.object({
  id: z.string(),
  iCalUId: z.string(),
  type: z.string(),
  subject: z.string().nullish(),
  body: z.object({ content: z.string().nullish() }).nullish(),
  location: z.object({ displayName: z.string().nullish() }).nullish(),
  onlineMeeting: z.object({ joinUrl: z.string().nullish() }).nullish(),
  start: time,
  end: time,
  isAllDay: z.boolean(),
  isCancelled: z.boolean().optional(),
  showAs: z.string().optional(),
  isReminderOn: z.boolean().optional(),
  reminderMinutesBeforeStart: z.number().nullish(),
  responseStatus: z.object({ response: z.string().nullish() }).nullish(),
  originalStart: z.string().nullish(),
  originalStartTimeZone: z.string().nullish(),
  lastModifiedDateTime: z.string(),
});

type GraphEvent = z.infer<typeof eventSchema>;

const seriesSchema = eventSchema.extend({
  recurrence,
  exceptionOccurrences: z.array(eventSchema).nullish(),
  cancelledOccurrences: z.array(z.string()).nullish(),
});

export type GraphSeries = z.infer<typeof seriesSchema>;

const FIELDS =
  "id,iCalUId,type,subject,body,location,onlineMeeting,start,end,isAllDay,isCancelled,showAs,isReminderOn,reminderMinutesBeforeStart,responseStatus,originalStart,originalStartTimeZone,lastModifiedDateTime";

const DAYS = new Map([
  ["monday", "MO"],
  ["tuesday", "TU"],
  ["wednesday", "WE"],
  ["thursday", "TH"],
  ["friday", "FR"],
  ["saturday", "SA"],
  ["sunday", "SU"],
]);

const PLACES = new Map([
  ["first", 1],
  ["second", 2],
  ["third", 3],
  ["fourth", 4],
  ["last", -1],
]);

/**
 * Graph's recurrence as an RRULE. `ahead` is how far the series' clock is
 * ahead of UTC, in ms: the last day is one there, and UNTIL is in UTC.
 */
export function rruleOf({ pattern, range }: Recurrence, ahead: number) {
  const days = (pattern.daysOfWeek ?? []).flatMap(
    (day) => DAYS.get(day.toLowerCase()) ?? []
  );

  const parts = [
    `FREQ=${pattern.type.replace(/^(?:absolute|relative)/u, "").toUpperCase()}`,
    `INTERVAL=${pattern.interval}`,
  ];

  if (pattern.type.endsWith("Yearly")) parts.push(`BYMONTH=${pattern.month}`);

  if (pattern.type.startsWith("absolute")) {
    parts.push(`BYMONTHDAY=${pattern.dayOfMonth}`);
  } else if (pattern.type !== "daily") {
    parts.push(`BYDAY=${days.join(",")}`);
  }

  // "The last weekday", of any of its days.
  if (pattern.type.startsWith("relative")) {
    parts.push(`BYSETPOS=${PLACES.get(pattern.index ?? "first") ?? 1}`);
  }

  if (pattern.type === "weekly") {
    parts.push(
      `WKST=${DAYS.get((pattern.firstDayOfWeek ?? "sunday").toLowerCase())}`
    );
  }

  if (range.type === "numbered") {
    parts.push(`COUNT=${range.numberOfOccurrences}`);
  } else if (range.type === "endDate") {
    const until = Date.parse(`${range.endDate}T23:59:59Z`) - ahead;
    parts.push(`UNTIL${timeValue.utc(until).replace(":", "=")}`);
  }

  return `RRULE:${parts.join(";")}`;
}

const declined = (event: GraphEvent) =>
  event.responseStatus?.response === "declined";

const usable = (event: GraphEvent) => !event.isCancelled && !declined(event);

/** Graph's times without a zone are UTC, unless asked for in another. */
const utcMs = (dateTime: string) => Date.parse(`${dateTime.slice(0, 19)}Z`);

function eventLines(
  event: GraphEvent,
  zone: string,
  series: { uid: string; repeats: string[]; replaces: string | null } | null
) {
  const at = ({ dateTime }: { dateTime: string }) => {
    if (event.isAllDay) return timeValue.day(dateTime);

    return zone === "UTC"
      ? timeValue.utc(utcMs(dateTime))
      : timeValue.local(dateTime, zone);
  };

  return vevent({
    uid: series?.uid ?? event.iCalUId,
    title: event.subject ?? "",
    description: event.body?.content?.trim() ?? "",
    location: event.location?.displayName || event.onlineMeeting?.joinUrl || "",
    start: at(event.start),
    end: at(event.end),
    replaces: series?.replaces ?? null,
    repeats: series?.repeats ?? [],
    free: ["free", "workingElsewhere"].includes(event.showAs ?? ""),
    tentative: event.showAs === "tentative",
    reminders:
      event.isReminderOn && event.reminderMinutesBeforeStart != null
        ? [event.reminderMinutesBeforeStart]
        : [],
    changed: Date.parse(event.lastModifiedDateTime),
  });
}

/**
 * A series and its changed occurrences, its times read in `zone`; `utc` is
 * its start there in UTC, as the list gives it.
 */
export function seriesEvents(series: GraphSeries, zone: string, utc: string) {
  const uid = series.iCalUId;
  const ahead = utcMs(series.start.dateTime) - utcMs(utc);
  const clock = series.start.dateTime.slice(10, 19);
  const changed = series.exceptionOccurrences ?? [];

  const originally = (event: GraphEvent) => {
    const start = event.originalStart ?? event.start.dateTime;

    return series.isAllDay
      ? timeValue.day(start)
      : timeValue.utc(Date.parse(start));
  };

  // "OID.<the series>.2027-05-21": the day it would have been.
  const cancelled = (series.cancelledOccurrences ?? []).map((id) => {
    const day = id.slice(-10);

    if (series.isAllDay) return timeValue.day(day);

    return zone === "UTC"
      ? timeValue.utc(utcMs(day + clock))
      : timeValue.local(day + clock, zone);
  });

  const left = [
    ...cancelled,
    ...changed.filter((event) => !usable(event)).map(originally),
  ];

  return [
    eventLines(series, zone, {
      uid,
      replaces: null,
      repeats: [
        rruleOf(series.recurrence, series.isAllDay ? 0 : ahead),
        ...left.map((when) => `EXDATE${when}`),
      ],
    }),
    ...changed.flatMap((event) =>
      usable(event)
        ? [
            eventLines(event, zone, {
              uid,
              repeats: [],
              replaces: originally(event),
            }),
          ]
        : []
    ),
  ];
}

/** A series' own zone, or UTC for one only Outlook's file knows. */
const zoneOf = (event: GraphEvent) => {
  const zone = event.originalStartTimeZone ?? "UTC";

  return /^tzone:|^Customized/iu.test(zone) ? "UTC" : zone;
};

const PLAIN = 'outlook.body-content-type="text"';

export async function microsoftCalendars(
  token: Token,
  account: Account,
  fetchImpl: Fetch
) {
  const person = `users/${encodeURIComponent(account.id)}`;

  async function list<T>(path: string, schema: z.ZodType<T>) {
    return readPages(
      new URL(path, GRAPH),
      `Bearer ${await token()}`,
      schema,
      fetchImpl,
      true,
      { prefer: PLAIN }
    );
  }

  async function seriesOf(event: GraphEvent) {
    const zone = zoneOf(event);

    const response = await readDirectoryPage(
      fetchImpl,
      new URL(
        `${person}/events/${encodeURIComponent(event.id)}?$select=${FIELDS},recurrence,exceptionOccurrences,cancelledOccurrences&$expand=exceptionOccurrences`,
        GRAPH
      ).href,
      {
        headers: {
          authorization: `Bearer ${await token()}`,
          prefer: `${PLAIN}, outlook.timezone="${zone}"`,
        },
        redirect: "error",
      }
    );

    if (!response.ok) throw new PageError("a series", response.status);

    return seriesEvents(
      seriesSchema.parse(await response.json()),
      zone,
      event.start.dateTime
    );
  }

  async function theirCalendars() {
    try {
      return await list(
        `${person}/calendars?$select=id,name,isDefaultCalendar,canEdit,owner&$top=100`,
        calendarSchema
      );
    } catch (error) {
      // An account without a license has no mailbox, and so no calendar.
      if (error instanceof PageError && error.status === 404) {
        throw new NoCalendars("They have no Exchange mailbox");
      }

      throw error;
    }
  }

  const calendars: SourceCalendar[] = [];

  /* oxlint-disable no-await-in-loop -- Exchange allows few requests at once for a mailbox */
  for (const calendar of await theirCalendars()) {
    // Birthdays and holidays can't be edited; a shared one has another owner.
    const theirs =
      calendar.isDefaultCalendar ||
      (calendar.canEdit !== false &&
        (calendar.owner?.address ?? account.address).toLowerCase() ===
          account.address.toLowerCase());

    if (!theirs) continue;

    const listed = await list(
      `${person}/calendars/${encodeURIComponent(calendar.id)}/events?$select=${FIELDS}&$top=200`,
      eventSchema
    );

    const events: string[][] = [];

    for (const event of listed) {
      if (!usable(event)) continue;

      if (event.type === "seriesMaster") {
        events.push(...(await seriesOf(event)));
      } else events.push(eventLines(event, "UTC", null));
    }

    calendars.push({
      name: calendar.isDefaultCalendar ? null : calendar.name,
      frame: API_FRAME,
      events,
    });
  }

  /* oxlint-enable no-await-in-loop */
  return calendars;
}
