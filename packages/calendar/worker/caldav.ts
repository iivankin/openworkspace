import {
  createDb,
  oidcIssuer,
  resourceAccessToken,
  resourceChallenges,
} from "@open-workspace/core/module";
import type { AppEnv, Database } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, asc, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";

import {
  CALDAV_PATH,
  CALENDAR_WRITE_SCOPE,
  calendarColors,
  invitationAnswers,
  MAX_CALENDARS,
  MAX_REMINDERS,
} from "../shared/module.ts";
import type { CalendarColor } from "../shared/module.ts";
import { hostChangeMails } from "./booking.ts";
import {
  freeBusyReply,
  freeBusyRequest,
  MAX_FREEBUSY_ATTENDEES,
  mergedBusy,
} from "./caldav-schedule.ts";
import {
  answerEvent,
  BookedTogetherError,
  cancelBookingOf,
  deleteCalendar,
  ensureSends,
  isBooked,
  knownToOthers,
  removeEvent,
  removeWhole,
} from "./events.ts";
import type { Actor } from "./events.ts";
import { MAX_ICS_BYTES, readCalendar, writeCalendar } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import { replayMail } from "./inbound.ts";
import { guestMails, replyMails, writable } from "./itip.ts";
import { sendingMailboxes } from "./mail.ts";
import {
  deferRemoval,
  removalFits,
  removalFor,
  takeRemoval,
} from "./removals.ts";
import { revised } from "./scheduling.ts";
import { calendars, events, invitations } from "./schema.ts";
import type { EventRow, StoredAttendee, StoredOrganizer } from "./schema.ts";
import { holds, masterOf, NEW } from "./series.ts";
import {
  busyBlocks,
  CalendarError,
  calendarsOf,
  colorOf,
  createCalendar,
  icsRowValues,
  seriesRows,
  setUp,
  usableBy,
} from "./store.ts";
import type { UsableCalendar } from "./store.ts";
import {
  calendarVersions,
  changedSince,
  changeOfToken,
  latestChange,
  syncToken,
  tokenStillValid,
} from "./sync.ts";
import { commit, fresh } from "./write.ts";
import { childOf, childrenOf, escapeXml, parseXml, XmlError } from "./xml.ts";
import type { XmlElement } from "./xml.ts";

/**
 * CalDAV (RFC 4791) for apps that sync: each person's calendars, and
 * their teams', as collections, an event (with its changed occurrences) as one `.ics`
 * resource. Apps find it from /.well-known/caldav (RFC 6764). It signs in
 * with an OAuth token issued for /caldav (or MCP), with the calendar's
 * scopes, or with the person's address and an app password made for it
 * (Basic auth, which Apple Calendar needs).
 *
 * It schedules for apps (RFC 6638, `calendar-auto-schedule`): an event an
 * app saves with guests invites them by mail, as the web app does, and
 * tells them of changes and cancellations; the person's answer to an
 * invitation goes to its organizer. Free-busy asked of the outbox comes
 * from the workspace's calendars. Invitations reach the person by mail and
 * the web app, not the inbox, which stays empty. Apps sync by sync token
 * (RFC 6578) from calendar_changes (sync.ts).
 *
 *     /caldav/principals/<user>/            the person
 *     /caldav/calendars/<user>/             their calendars
 *     /caldav/calendars/<user>/inbox/       scheduling inbox (empty)
 *     /caldav/calendars/<user>/outbox/      where free-busy is asked
 *     /caldav/calendars/<user>/<calendar>/  one calendar
 *     /caldav/calendars/<user>/<calendar>/<name>.ics
 */

const DAV = "DAV:";
const CAL = "urn:ietf:params:xml:ns:caldav";
const CS = "http://calendarserver.org/ns/";
const APPLE = "http://apple.com/ns/ical/";

const prefixes = new Map([
  [DAV, "d"],
  [CAL, "c"],
  [CS, "cs"],
  [APPLE, "ic"],
]);

const MAX_BODY = 1_000_000;

/** The most resources one multiget asks for: apps ask a hundred or so at a time. */
const MAX_MULTIGET = 1000;

/** The most VEVENTs (an event and its changed occurrences) a resource has. */
const MAX_COMPONENTS = 200;

const colorHex: Record<CalendarColor, string> = {
  c1: "#4F74E0",
  c2: "#E58A3C",
  c3: "#3FA46A",
  c4: "#A957B6",
  c5: "#808799",
  c6: "#E0B028",
  c7: "#E0533D",
  c8: "#36A3A0",
};

/** The palette color nearest an app's "#RRGGBB(AA)". */
function nearestColor(value: string) {
  const rgb = (hex: string) =>
    [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

  if (!/^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(value.trim())) return null;
  const [r = 0, g = 0, b = 0] = rgb(value.trim());

  const distance = (color: CalendarColor) => {
    const [cr = 0, cg = 0, cb = 0] = rgb(colorHex[color]);

    return (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
  };

  let best: CalendarColor = "c1";

  for (const color of calendarColors) {
    if (distance(color) < distance(best)) best = color;
  }

  return best;
}

type Dav = {
  readonly c: Context<AppEnv>;
  readonly db: Database;
  readonly actor: Actor;
  readonly canWrite: boolean;
};

// Responses.

/** What a calendar here holds. No to-do lists. */
const EVENTS_ONLY = `<c:comp name="VEVENT"/>`;

const xmlHeaders = { "content-type": "application/xml; charset=utf-8" };

const davHeaders = {
  DAV: "1, 3, calendar-access, calendar-auto-schedule, extended-mkcol",
  Allow:
    "OPTIONS, GET, HEAD, POST, PUT, DELETE, PROPFIND, PROPPATCH, REPORT, MKCOL, MKCALENDAR",
};

/** An element `name` in `ns` with inner XML, prefixed as the multistatus declares. */
function tag(ns: string, name: string, inner = "") {
  const prefix = prefixes.get(ns);

  const open =
    prefix === undefined
      ? `x:${name} xmlns:x="${escapeXml(ns)}"`
      : `${prefix}:${name}`;

  const close = prefix === undefined ? `x:${name}` : `${prefix}:${name}`;

  return inner === "" ? `<${open}/>` : `<${open}>${inner}</${close}>`;
}

const href = (path: string) => tag(DAV, "href", escapeXml(path));

const declarations = [...prefixes]
  .map(([ns, prefix]) => `xmlns:${prefix}="${ns}"`)
  .join(" ");

const multistatus = (responses: readonly string[]) =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${declarations}>${responses.join("")}</d:multistatus>`,
    { status: 207, headers: xmlHeaders }
  );

/** A DAV error with its precondition element (RFC 4918 §16). */
const davError = (status: number, ns: string, name: string) =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?>\n<d:error ${declarations}>${tag(ns, name)}</d:error>`,
    { status, headers: xmlHeaders }
  );

const statusLine = (status: number) =>
  tag(
    DAV,
    "status",
    `HTTP/1.1 ${status} ${status === 200 ? "OK" : status === 403 ? "Forbidden" : "Not Found"}`
  );

/** A property's value: inner XML, or undefined when the resource hasn't it. */
type Prop = () => string | Promise<string>;

type Props = ReadonlyMap<string, Prop>;

const key = (ns: string, name: string) => `{${ns}}${name}`;

/** One `<response>`: the asked properties it has (200), and those it hasn't (404). */
async function response(
  path: string,
  props: Props,
  asked: readonly XmlElement[] | "all"
) {
  const wanted =
    asked === "all"
      ? [...props.keys()].flatMap((name) => {
          const [, ns = "", local = ""] = /^\{(.*)\}(.+)$/u.exec(name) ?? [];

          return name === key(CAL, "calendar-data")
            ? []
            : [{ ns, name: local }];
        })
      : asked;

  const found: string[] = [];
  const missing: string[] = [];

  for (const prop of wanted) {
    const value = props.get(key(prop.ns, prop.name));

    // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of properties, most of them sync
    if (value) found.push(tag(prop.ns, prop.name, await value()));
    else missing.push(tag(prop.ns, prop.name));
  }

  const propstat = (items: string[], status: number) =>
    items.length === 0
      ? ""
      : tag(
          DAV,
          "propstat",
          tag(DAV, "prop", items.join("")) + statusLine(status)
        );

  return tag(
    DAV,
    "response",
    href(path) + propstat(found, 200) + propstat(missing, 404)
  );
}

const notFoundResponse = (path: string) =>
  tag(DAV, "response", href(path) + statusLine(404));

// Paths.

const principalPath = (userId: string) =>
  `${CALDAV_PATH}/principals/${userId}/`;

const homePath = (userId: string) => `${CALDAV_PATH}/calendars/${userId}/`;

const calendarPath = (userId: string, calendarId: string) =>
  `${homePath(userId)}${encodeURIComponent(calendarId)}/`;

/** The scheduling collections' names, which no calendar may take. */
const INBOX = "inbox";

const OUTBOX = "outbox";

const objectPath = (userId: string, calendarId: string, name: string) =>
  `${calendarPath(userId, calendarId)}${encodeURIComponent(name)}`;

type Target =
  | { kind: "root" }
  | { kind: "principal"; userId: string }
  | { kind: "home"; userId: string }
  | { kind: "inbox"; userId: string }
  | { kind: "outbox"; userId: string }
  | { kind: "calendar"; userId: string; calendarId: string }
  | { kind: "object"; userId: string; calendarId: string; name: string };

function targetOf(pathname: string) {
  if (!pathname.startsWith(CALDAV_PATH)) return null;
  let parts: string[];

  try {
    parts = pathname
      .slice(CALDAV_PATH.length)
      .split("/")
      .filter((part) => part !== "")
      .map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }

  const [area, userId, calendarId, name, ...rest] = parts;

  if (rest.length > 0) return null;

  if (area === undefined) return { kind: "root" } satisfies Target;

  if (userId === undefined) return null;

  if (area === "principals") {
    return calendarId === undefined
      ? ({ kind: "principal", userId } satisfies Target)
      : null;
  }

  if (area !== "calendars") return null;

  if (calendarId === undefined) {
    return { kind: "home", userId } satisfies Target;
  }

  if (name === undefined && calendarId === INBOX) {
    return { kind: "inbox", userId } satisfies Target;
  }

  if (name === undefined && calendarId === OUTBOX) {
    return { kind: "outbox", userId } satisfies Target;
  }

  if (name === undefined) {
    return { kind: "calendar", userId, calendarId } satisfies Target;
  }

  return { kind: "object", userId, calendarId, name } satisfies Target;
}

/** A path from an href in a request: absolute or a full URL on this host. */
function pathOfHref(value: string, origin: string) {
  try {
    const url = new URL(value.trim(), origin);

    return url.origin === origin ? url.pathname : null;
  } catch {
    return null;
  }
}

// The person's data.

/** The calendar at a path segment, theirs or their team's: its id, or the name an app made it under. */
async function calendarAt(dav: Dav, segment: string) {
  const [row] = await calendarsOf(
    dav.db,
    dav.actor.id,
    or(eq(calendars.id, segment), eq(calendars.davName, segment))
  );

  return row ?? null;
}

/** A calendar's path segment. */
const segmentOf = (row: UsableCalendar) => row.davName ?? row.id;

const defaultName = (uid: string) => `${uid}.ics`;

/** A calendar's events, one resource per UID (a series with its changed occurrences). */
async function resourcesOf(db: Database, calendarId: string) {
  const rows = await db
    .select()
    .from(events)
    .where(eq(events.calendarId, calendarId))
    .orderBy(asc(events.uid), asc(events.recurrenceId));

  const byUid = new Map<string, EventRow[]>();

  for (const row of rows) {
    byUid.set(row.uid, [...(byUid.get(row.uid) ?? []), row]);
  }

  return [...byUid.values()].map((group) => resource(group));
}

/** The resources of some UIDs in a calendar, by UID. */
async function resourcesWithUids(
  db: Database,
  calendarId: string,
  uids: readonly string[]
) {
  const found = new Map<string, Resource>();

  // D1 binds at most 100 values a query.
  const chunks = Array.from({ length: Math.ceil(uids.length / 90) }, (_, at) =>
    uids.slice(at * 90, at * 90 + 90)
  );

  const rows = await Promise.all(
    chunks.map((chunk) =>
      db
        .select()
        .from(events)
        .where(
          and(eq(events.calendarId, calendarId), inArray(events.uid, chunk))
        )
        .orderBy(asc(events.recurrenceId))
    )
  );

  const byUid = new Map<string, EventRow[]>();

  for (const item of rows.flat()) {
    byUid.set(item.uid, [...(byUid.get(item.uid) ?? []), item]);
  }

  for (const [uid, group] of byUid) found.set(uid, resource(group));

  return found;
}

function resource(rows: readonly EventRow[]) {
  const named = rows.find((row) => row.davName !== null);
  const first = rows[0];

  return {
    rows,
    uid: first?.uid ?? "",
    name: named?.davName ?? defaultName(first?.uid ?? ""),
  };
}

type Resource = ReturnType<typeof resource>;

/**
 * The resources stored under some names in a calendar, by name: a
 * multiget's, read in a few queries rather than two a name.
 */
async function resourcesNamed(
  db: Database,
  calendarId: string,
  names: readonly string[]
) {
  const chunks = Array.from({ length: Math.ceil(names.length / 90) }, (_, at) =>
    names.slice(at * 90, at * 90 + 90)
  );

  // Names an app gave, and the UIDs behind them; the rest are "<uid>.ics".
  const named = await Promise.all(
    chunks.map((chunk) =>
      db
        .selectDistinct({ uid: events.uid })
        .from(events)
        .where(
          and(eq(events.calendarId, calendarId), inArray(events.davName, chunk))
        )
    )
  );

  const uids = new Set([
    ...named.flat().map((row) => row.uid),
    ...names.flatMap((name) =>
      name.endsWith(".ics") ? [name.slice(0, -4)] : []
    ),
  ]);

  const found = await resourcesWithUids(db, calendarId, [...uids]);

  return new Map([...found.values()].map((item) => [item.name, item]));
}

/** The resource stored under `name` in a calendar, if any. */
async function resourceNamed(db: Database, calendarId: string, name: string) {
  const [named] = await db
    .select({ uid: events.uid })
    .from(events)
    .where(and(eq(events.calendarId, calendarId), eq(events.davName, name)))
    .limit(1);

  const uid = named?.uid ?? (name.endsWith(".ics") ? name.slice(0, -4) : null);

  if (uid === null) return null;

  const rows = await db
    .select()
    .from(events)
    .where(and(eq(events.calendarId, calendarId), eq(events.uid, uid)))
    .orderBy(asc(events.recurrenceId));

  if (rows.length === 0) return null;
  const found = resource(rows);

  // A UID under another name isn't this one.
  return found.name === name ? found : null;
}

const encoder = new TextEncoder();

async function shortHash(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));

  return [...new Uint8Array(digest).slice(0, 12)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Every change to an event's rows moves its `updatedAt`, so the rows' ids and times name a version. */
const etagOf = async (found: Resource) =>
  `"${await shortHash(
    found.rows
      .map((row) => `${row.id}:${row.updatedAt}:${row.sequence}`)
      .join("|")
  )}"`;

const calendarData = (found: Resource) =>
  writeCalendar(
    found.rows.map((row) => writable(row, { reminders: row.reminders }))
  );

// Properties.

const privileges = (canWrite: boolean) =>
  [
    "read",
    "read-current-user-privilege-set",
    ...(canWrite
      ? ["write", "write-content", "write-properties", "bind", "unbind"]
      : []),
  ]
    .map((name) => tag(DAV, "privilege", tag(DAV, name)))
    .join("");

function commonProps(dav: Dav) {
  return new Map<string, () => string>([
    [
      key(DAV, "current-user-principal"),
      () => href(principalPath(dav.actor.id)),
    ],
    [key(DAV, "owner"), () => href(principalPath(dav.actor.id))],
    [key(DAV, "current-user-privilege-set"), () => privileges(dav.canWrite)],
  ]);
}

function rootProps(dav: Dav) {
  return new Map([
    ...commonProps(dav),
    [key(DAV, "resourcetype"), () => tag(DAV, "collection")],
    [key(DAV, "principal-URL"), () => href(principalPath(dav.actor.id))],
  ]) satisfies Props;
}

/**
 * The person's addresses as a calendar user: the mailboxes they send from,
 * their own first, which an app makes the organizer of what it schedules.
 */
async function calendarAddresses(dav: Dav) {
  const senders = await sendingMailboxes(dav.c.env, dav.actor.id);
  const own = dav.actor.email.toLowerCase();

  const addresses = senders
    .map((sender) => sender.address.toLowerCase())
    .toSorted((a, b) => Number(b === own) - Number(a === own));

  return [...new Set(addresses.length > 0 ? addresses : [own])].filter(
    (address) => address !== ""
  );
}

async function principalProps(dav: Dav) {
  const addresses = await calendarAddresses(dav);
  const me = dav.actor.id;

  return new Map([
    ...commonProps(dav),
    [
      key(DAV, "resourcetype"),
      () => tag(DAV, "collection") + tag(DAV, "principal"),
    ],
    [key(DAV, "displayname"), () => escapeXml(dav.actor.name)],
    [key(DAV, "principal-URL"), () => href(principalPath(dav.actor.id))],
    [key(CAL, "calendar-home-set"), () => href(homePath(dav.actor.id))],
    [
      key(CAL, "calendar-user-address-set"),
      () => addresses.map((address) => href(`mailto:${address}`)).join(""),
    ],
    [key(CAL, "calendar-user-type"), () => "INDIVIDUAL"],
    [key(CAL, "schedule-inbox-URL"), () => href(calendarPath(me, INBOX))],
    [key(CAL, "schedule-outbox-URL"), () => href(calendarPath(me, OUTBOX))],
  ]) satisfies Props;
}

/** The scheduling inbox (always empty here) and outbox. */
function scheduleProps(dav: Dav, kind: "inbox" | "outbox", defaultId: string) {
  return new Map<string, Prop>([
    ...commonProps(dav),
    [
      key(DAV, "current-user-privilege-set"),
      () =>
        privileges(dav.canWrite) +
        (kind === "inbox"
          ? tag(DAV, "privilege", tag(CAL, "schedule-deliver"))
          : tag(DAV, "privilege", tag(CAL, "schedule-send"))),
    ],
    [
      key(DAV, "resourcetype"),
      () =>
        tag(DAV, "collection") +
        tag(CAL, kind === "inbox" ? "schedule-inbox" : "schedule-outbox"),
    ],
    [key(DAV, "displayname"), () => (kind === "inbox" ? "Inbox" : "Outbox")],
    ...(kind === "inbox"
      ? [
          [
            key(CAL, "schedule-default-calendar-URL"),
            async () => {
              const row = await calendarAt(dav, defaultId);

              return href(
                calendarPath(dav.actor.id, row ? segmentOf(row) : defaultId)
              );
            },
          ] as const,
        ]
      : []),
  ]) satisfies Props;
}

function homeProps(dav: Dav) {
  return new Map([
    ...commonProps(dav),
    [key(DAV, "resourcetype"), () => tag(DAV, "collection")],
    [key(DAV, "displayname"), () => "Calendars"],
    // Events only: without this, an iPhone tries to make a list for its
    // Reminders here.
    [
      key(CAL, "supported-calendar-component-sets"),
      () => tag(CAL, "supported-calendar-component-set", EVENTS_ONLY),
    ],
  ]) satisfies Props;
}

function calendarProps(dav: Dav, row: UsableCalendar, version: number) {
  return new Map([
    ...commonProps(dav),
    [
      key(DAV, "resourcetype"),
      () => tag(DAV, "collection") + tag(CAL, "calendar"),
    ],
    [key(DAV, "displayname"), () => escapeXml(row.name)],
    [key(APPLE, "calendar-color"), () => `${colorHex[colorOf(row.color)]}FF`],
    // Teams' calendars after the person's own.
    [
      key(APPLE, "calendar-order"),
      () => String((row.teamId === null ? row.position : MAX_CALENDARS) + 1),
    ],
    [key(CS, "getctag"), () => `"${version}"`],
    [key(DAV, "sync-token"), () => syncToken(version)],
    [key(CAL, "supported-calendar-component-set"), () => EVENTS_ONLY],
    [key(CAL, "max-resource-size"), () => String(MAX_ICS_BYTES)],
    [
      key(DAV, "supported-report-set"),
      () =>
        [
          tag(CAL, "calendar-multiget"),
          tag(CAL, "calendar-query"),
          tag(DAV, "sync-collection"),
        ]
          .map((name) => tag(DAV, "supported-report", tag(DAV, "report", name)))
          .join(""),
    ],
  ]) satisfies Props;
}

function objectProps(found: Resource) {
  const etag = etagOf(found);

  return new Map<string, Prop>([
    [key(DAV, "resourcetype"), () => ""],
    [key(DAV, "getetag"), async () => escapeXml(await etag)],
    [
      key(DAV, "getcontenttype"),
      () => "text/calendar; charset=utf-8; component=vevent",
    ],
    [key(CAL, "calendar-data"), () => escapeXml(calendarData(found))],
  ]);
}

// Requests.

async function bodyXml(c: Context<AppEnv>) {
  const text = await c.req.raw.text();

  if (text.length > MAX_BODY) throw new XmlError("The body is too large");

  return text.trim() === "" ? null : parseXml(text);
}

/** The properties a PROPFIND or REPORT asks for: a list, or "all". */
function askedProps(body: XmlElement | null) {
  const prop = body ? childOf(body, DAV, "prop") : undefined;

  return prop ? prop.children : "all";
}

async function propfind(dav: Dav, target: Target) {
  const body = await bodyXml(dav.c);

  if (body && (body.ns !== DAV || body.name !== "propfind")) {
    return new Response("Expected a propfind", { status: 400 });
  }

  const asked = askedProps(body);
  const deep = dav.c.req.header("depth") !== "0";
  const me = dav.actor.id;

  switch (target.kind) {
    case "root": {
      return multistatus([
        await response(`${CALDAV_PATH}/`, rootProps(dav), asked),
      ]);
    }

    case "principal": {
      return multistatus([
        await response(principalPath(me), await principalProps(dav), asked),
      ]);
    }

    case "home": {
      const responses = [await response(homePath(me), homeProps(dav), asked)];

      if (deep) {
        const rows = await calendarsOf(dav.db, me);

        const versions = await calendarVersions(
          dav.db,
          rows.map((row) => row.id)
        );

        const prefs = await setUp(dav.db, me);

        const listed = await Promise.all([
          ...rows.map((row) =>
            response(
              calendarPath(me, segmentOf(row)),
              calendarProps(dav, row, versions.get(row.id) ?? 0),
              asked
            )
          ),
          ...(["inbox", "outbox"] as const).map((kind) =>
            response(
              calendarPath(me, kind === "inbox" ? INBOX : OUTBOX),
              scheduleProps(dav, kind, prefs.defaultCalendarId ?? ""),
              asked
            )
          ),
        ]);

        responses.push(...listed);
      }

      return multistatus(responses);
    }

    case "calendar": {
      const row = await calendarAt(dav, target.calendarId);

      if (!row) return new Response("Not found", { status: 404 });
      const versions = await calendarVersions(dav.db, [row.id]);

      const responses = [
        await response(
          calendarPath(me, segmentOf(row)),
          calendarProps(dav, row, versions.get(row.id) ?? 0),
          asked
        ),
      ];

      if (deep) {
        const objects = await resourcesOf(dav.db, row.id);

        const listed = await Promise.all(
          objects.map((found) =>
            response(
              objectPath(me, segmentOf(row), found.name),
              objectProps(found),
              asked === "all"
                ? [
                    {
                      ns: DAV,
                      name: "getetag",
                      attributes: new Map(),
                      children: [],
                      text: "",
                    },
                    {
                      ns: DAV,
                      name: "getcontenttype",
                      attributes: new Map(),
                      children: [],
                      text: "",
                    },
                  ]
                : asked
            )
          )
        );

        responses.push(...listed);
      }

      return multistatus(responses);
    }

    case "inbox":
    case "outbox": {
      const prefs = await setUp(dav.db, me);

      return multistatus([
        await response(
          calendarPath(me, target.kind === "inbox" ? INBOX : OUTBOX),
          scheduleProps(dav, target.kind, prefs.defaultCalendarId ?? ""),
          asked
        ),
      ]);
    }

    case "object": {
      const row = await calendarAt(dav, target.calendarId);

      const found = row
        ? await resourceNamed(dav.db, row.id, target.name)
        : null;

      if (!row || !found) return new Response("Not found", { status: 404 });

      return multistatus([
        await response(
          objectPath(me, segmentOf(row), found.name),
          objectProps(found),
          asked
        ),
      ]);
    }

    default: {
      return new Response("Not found", { status: 404 });
    }
  }
}

/** iCalendar's UTC form ("20260101T000000Z") as ms; null for anything else. */
function utcOf(value: string | undefined) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u.exec(
    value ?? ""
  );

  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);

  return Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, s ?? 0);
}

/**
 * What a calendar-query's filter keeps: VEVENTs, within its time range
 * when it has one. Anything it doesn't ask about VEVENTs matches nothing.
 * A series is in range from its start to its last end, a little more than
 * its occurrences, which RFC 4791 lets a client filter again.
 */
function queryRange(filter: XmlElement | undefined) {
  const calendar = filter ? childOf(filter, CAL, "comp-filter") : undefined;

  if (!calendar || calendar.attributes.get("name") !== "VCALENDAR") {
    return { from: -Infinity, to: Infinity };
  }

  const components = childrenOf(calendar, CAL, "comp-filter");

  if (components.length === 0) return { from: -Infinity, to: Infinity };

  const event = components.find(
    (item) => item.attributes.get("name") === "VEVENT"
  );

  if (!event) return null;
  const range = childOf(event, CAL, "time-range");

  return {
    from: utcOf(range?.attributes.get("start")) ?? -Infinity,
    to: utcOf(range?.attributes.get("end")) ?? Infinity,
  };
}

const inRange = (found: Resource, range: { from: number; to: number }) =>
  found.rows.some(
    (row) =>
      row.startAt < range.to &&
      (row.lastEndAt ?? Number.POSITIVE_INFINITY) > range.from
  );

async function report(dav: Dav, target: Target) {
  const body = await bodyXml(dav.c);

  if (!body) return new Response("Expected a report", { status: 400 });

  // The inbox holds nothing: invitations come by mail.
  if (target.kind === "inbox") {
    return body.ns === DAV && body.name === "sync-collection"
      ? syncResponse([], await latestChange(dav.db))
      : multistatus([]);
  }

  if (target.kind !== "calendar") {
    return davError(403, DAV, "supported-report");
  }

  const row = await calendarAt(dav, target.calendarId);

  if (!row) return new Response("Not found", { status: 404 });
  const asked = askedProps(body);
  const me = dav.actor.id;

  if (body.ns === DAV && body.name === "sync-collection") {
    return syncCollection(dav, row, body, asked);
  }

  if (body.ns === CAL && body.name === "calendar-multiget") {
    const { origin } = new URL(dav.c.req.url);
    const paths = childrenOf(body, DAV, "href").map((item) => item.text.trim());

    if (paths.length > MAX_MULTIGET) {
      return davError(403, DAV, "number-of-matches-within-limits");
    }

    const wanted = paths.map((path) => {
      const at = pathOfHref(path, origin);
      const named = at === null ? null : targetOf(at);

      return named?.kind === "object" &&
        [row.id, row.davName].includes(named.calendarId) &&
        named.userId === me
        ? { path, name: named.name }
        : { path, name: null };
    });

    const stored = await resourcesNamed(
      dav.db,
      row.id,
      wanted.flatMap((item) => (item.name === null ? [] : [item.name]))
    );

    const responses = await Promise.all(
      wanted.map(({ path, name }) => {
        const found = name === null ? undefined : stored.get(name);

        return found
          ? response(
              objectPath(me, segmentOf(row), found.name),
              objectProps(found),
              asked
            )
          : notFoundResponse(path);
      })
    );

    return multistatus(responses);
  }

  if (body.ns === CAL && body.name === "calendar-query") {
    const range = queryRange(childOf(body, CAL, "filter"));
    const objects = range === null ? [] : await resourcesOf(dav.db, row.id);

    const responses = await Promise.all(
      objects
        .filter((found) => range !== null && inRange(found, range))
        .map((found) =>
          response(
            objectPath(me, segmentOf(row), found.name),
            objectProps(found),
            asked
          )
        )
    );

    return multistatus(responses);
  }

  return davError(403, DAV, "supported-report");
}

/** A sync-collection's multistatus: the changed and the removed, and the new token. */
const syncResponse = (responses: readonly string[], upTo: number) =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${declarations}>${responses.join("")}${tag(DAV, "sync-token", syncToken(upTo))}</d:multistatus>`,
    { status: 207, headers: xmlHeaders }
  );

/**
 * RFC 6578: with no token, every event; with one, the events changed since
 * (their properties) and those gone (404), up to the change the new token
 * names. A token whose changes were pruned answers valid-sync-token, and
 * the app starts over.
 */
async function syncCollection(
  dav: Dav,
  row: UsableCalendar,
  body: XmlElement,
  asked: readonly XmlElement[] | "all"
) {
  const me = dav.actor.id;
  const token = childOf(body, DAV, "sync-token")?.text.trim() ?? "";
  // Read first: a change landing meanwhile is listed again next time, never lost.
  const upTo = await latestChange(dav.db);

  if (token === "") {
    const objects = await resourcesOf(dav.db, row.id);

    return syncResponse(
      await Promise.all(
        objects.map((found) =>
          response(
            objectPath(me, segmentOf(row), found.name),
            objectProps(found),
            asked
          )
        )
      ),
      upTo
    );
  }

  const after = changeOfToken(token);

  if (
    after === null ||
    after > upTo ||
    !(await tokenStillValid(dav.db, row.id, after))
  ) {
    return davError(403, DAV, "valid-sync-token");
  }

  const changed = await changedSince(dav.db, row.id, after, upTo);

  const current = await resourcesWithUids(
    dav.db,
    row.id,
    changed.map((item) => item.uid)
  );

  const responses = await Promise.all(
    changed.map(({ uid, davName }) => {
      const found = current.get(uid);

      return found
        ? response(
            objectPath(me, segmentOf(row), found.name),
            objectProps(found),
            asked
          )
        : Promise.resolve(
            notFoundResponse(
              objectPath(me, segmentOf(row), davName ?? defaultName(uid))
            )
          );
    })
  );

  return syncResponse(responses, upTo);
}

const clip = (text: string, max: number) => text.slice(0, max);

/** Checks If-Match and If-None-Match against what's stored; a 412 when they fail. */
async function preconditionFailed(
  c: Context<AppEnv>,
  existing: Resource | null
) {
  const ifMatch = c.req.header("if-match");
  const ifNoneMatch = c.req.header("if-none-match");

  if (ifNoneMatch?.trim() === "*" && existing) return true;

  if (ifMatch === undefined) return false;

  if (!existing) return true;

  if (ifMatch.trim() === "*") return false;
  const etag = await etagOf(existing);

  return !ifMatch.split(",").some((value) => value.trim() === etag);
}

async function put(dav: Dav, target: Target) {
  if (target.kind !== "object") {
    return new Response("Only events can be written", { status: 405 });
  }

  if (!dav.canWrite) return davError(403, DAV, "need-privileges");
  const row = await calendarAt(dav, target.calendarId);

  if (!row) return new Response("Not found", { status: 404 });
  const text = await dav.c.req.raw.text();

  if (text.length > MAX_ICS_BYTES) {
    return davError(403, CAL, "max-resource-size");
  }

  const file = readCalendar(text);

  if (!file) return davError(403, CAL, "valid-calendar-data");
  const [main] = file.events;

  if (!main) {
    return davError(403, CAL, "supported-calendar-component");
  }

  // A VEVENT the calendar can't keep isn't dropped quietly; nor is the
  // whole of a file with more occurrences changed than anyone makes.
  if (
    file.skipped.length > 0 ||
    file.events.length > MAX_COMPONENTS ||
    file.events.some((event) => event.uid !== main.uid)
  ) {
    return davError(403, CAL, "valid-calendar-object-resource");
  }

  let existing = await resourceNamed(dav.db, row.id, target.name);
  const created = existing === null;

  if (await preconditionFailed(dav.c, existing)) {
    return new Response("Precondition failed", { status: 412 });
  }

  if (existing && existing.uid !== main.uid) {
    return davError(403, CAL, "valid-calendar-object-resource");
  }

  if (!existing) {
    // The same UID under another name in this calendar (RFC 4791 §5.3.2.1).
    const [taken] = await dav.db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.calendarId, row.id), eq(events.uid, main.uid)))
      .limit(1);

    if (taken) return davError(403, CAL, "no-uid-conflict");
    existing = await movedHere(dav, row, target.name, main.uid);
  }

  const moved = created && existing !== null;

  return await fresh(async (attempt) => {
    if (attempt === 0) {
      return putEvent(dav, row, target.name, existing, file.events, created);
    }

    // Changed since: what the app named by its ETag may be gone.
    const current = await resourceNamed(dav.db, row.id, target.name);

    return !moved && (await preconditionFailed(dav.c, current))
      ? new Response("Precondition failed", { status: 412 })
      : putEvent(dav, row, target.name, current, file.events, created);
  });
}

/** Saves a file's events as the resource `existing` is, or a new one: by whose event it is. */
async function putEvent(
  dav: Dav,
  row: UsableCalendar,
  name: string,
  existing: Resource | null,
  items: readonly IcsEvent[],
  created: boolean
) {
  const [main] = items;

  if (!main) throw new Error("A file put has an event");

  const invitation = existing?.rows.find((item) => item.replyAddress !== null);

  if (invitation) {
    // Back from another calendar or a delete (an app moving it): the app's
    // copy may be older than the mail applied since, so its PARTSTAT isn't
    // taken as a new answer.
    await putAnswer(dav, existing?.rows ?? [], items, !created);

    return new Response(null, { status: created ? 201 : 204 });
  }

  const addresses = await calendarAddresses(dav);

  const organizer = (main.recurrenceId === null ? main : items[0])?.organizer
    ?.address;

  const mine = new Set([...addresses, dav.actor.email.toLowerCase()]);

  // Someone else's event the person is invited to, accepted in the app
  // (from an invitation it read elsewhere): theirs to answer, not to send.
  const myAddress = main.attendees.find((attendee) =>
    addresses.includes(attendee.address)
  )?.address;

  if (
    !existing &&
    organizer !== undefined &&
    !mine.has(organizer) &&
    myAddress !== undefined
  ) {
    if (row.teamId !== null) throw new OwnOnlyError();
    await putInvitationCopy(dav, row.id, name, items, myAddress);

    return new Response(null, { status: 201 });
  }

  const refused = await putOwn(dav, row, name, existing, items);

  return refused ?? new Response(null, { status: created ? 201 : 204 });
}

/** An invitation or a booking put on a team's calendar: it's with the person, not the team. */
class OwnOnlyError extends CalendarError {
  constructor() {
    super(
      "FORBIDDEN",
      "Invitations and bookings stay on your own calendars, not a team's"
    );
  }
}

/**
 * An app moving an event here from another calendar the person uses: a
 * PUT here and a DELETE there, in either order. Its rows come here, as
 * they are, from the other calendar or from the delete waiting to tell
 * others (removals.ts); the PUT then changes them as any other, and no one
 * hears of the move. Null when the UID is new to the person. A team's
 * event they're a guest of isn't moved: this is their invitation to it.
 */
async function movedHere(
  dav: Dav,
  row: UsableCalendar,
  name: string,
  uid: string
) {
  const davName = name === defaultName(uid) ? null : name;

  const there = await dav.db
    .select({ event: events, teamId: calendars.teamId })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(
      and(
        usableBy(dav.db, dav.actor.id),
        ne(events.calendarId, row.id),
        eq(events.uid, uid)
      )
    );

  const addresses = await calendarAddresses(dav);

  const elsewhere = there.find(
    ({ event, teamId }) =>
      teamId === null ||
      !event.attendees.some((guest) => addresses.includes(guest.address))
  )?.event;

  /** Refuses what stays where it is: an invitation the person got or a booking with them off a team's calendar, one with several of a team on it. */
  const ensureMoves = async (rows: readonly EventRow[]) => {
    const from = rows[0]?.calendarId;

    // Put back where it was.
    if (from === undefined || from === row.id) return;
    const booked = await isBooked(dav.db, rows);

    if (
      row.teamId !== null &&
      (booked || rows.some((item) => item.replyAddress !== null))
    ) {
      throw new OwnOnlyError();
    }

    if (!booked) return;

    const [team] = await dav.db
      .select({ id: calendars.teamId })
      .from(calendars)
      .where(and(eq(calendars.id, from), isNotNull(calendars.teamId)));

    if (team) throw new BookedTogetherError();
  };

  if (elsewhere) {
    await ensureMoves(await seriesRows(dav.db, elsewhere.calendarId, uid));

    await dav.db
      .update(events)
      .set({ calendarId: row.id, davName })
      .where(
        and(eq(events.calendarId, elsewhere.calendarId), eq(events.uid, uid))
      );
  } else {
    const waiting = await removalFor(dav.db, dav.actor.id, uid);

    if (waiting) await ensureMoves(waiting.rows);
    const removed = waiting && (await takeRemoval(dav.db, waiting.id));

    const [first, ...rest] = (removed?.rows ?? []).map((item) =>
      dav.db
        .insert(events)
        .values({ ...item, calendarId: row.id, davName })
        .onConflictDoNothing()
    );

    if (!removed || !first) return null;
    await dav.db.batch([first, ...rest]);
    // What came for it while it was gone (a reply, a newer time, a cancellation).
    await replayMail(dav.c.env, removed.rows, removed.removedAt);
  }

  return await resourceNamed(dav.db, row.id, name);
}

/**
 * An invitation: only the person's own answer (PARTSTAT) and reminders
 * change. The answer goes to the organizer, as from the web app.
 */
async function putAnswer(
  dav: Dav,
  rows: readonly EventRow[],
  items: readonly IcsEvent[],
  answers = true
) {
  const master = rows.find((item) => item.recurrenceId === 0) ?? rows[0];

  if (!master) return;

  const sent = items.find(
    (item) => (item.recurrenceId ?? 0) === master.recurrenceId
  );

  const after = rows.map((item) => {
    const match = items.find(
      (event) => (event.recurrenceId ?? 0) === item.recurrenceId
    );

    return match
      ? { ...item, reminders: match.reminders.slice(0, MAX_REMINDERS) }
      : item;
  });

  await commit(dav.c.env, { changes: [{ before: rows, after }] });

  if (!answers) return;

  const mine = master.attendees.find(
    (attendee) => attendee.address === master.replyAddress
  );

  const answer = invitationAnswers.find(
    (status) =>
      status ===
      sent?.attendees.find(
        (attendee) => attendee.address === master.replyAddress
      )?.status
  );

  const answered = answer && answer !== mine?.status ? answer : null;

  if (answered) await answerEvent(dav.c.env, dav.actor, master.id, answered);

  // An answer to one occurrence, which has its own row.
  for (const item of rows) {
    if (item.id === master.id) continue;

    const stored =
      answered ??
      item.attendees.find((attendee) => attendee.address === item.replyAddress)
        ?.status;

    const sentAnswer = invitationAnswers.find(
      (status) =>
        status ===
        items
          .find((event) => (event.recurrenceId ?? 0) === item.recurrenceId)
          ?.attendees.find((attendee) => attendee.address === item.replyAddress)
          ?.status
    );

    if (sentAnswer && sentAnswer !== stored) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each emails the organizer; one after another
      await answerEvent(dav.c.env, dav.actor, item.id, sentAnswer);
    }
  }

  if (master.recurrenceId !== 0 || master.rrule === null) return;

  // An occurrence the app removed (a new EXDATE): declined, and gone here too.
  const removed = (sent?.exdates ?? []).filter(
    (start) => !master.exdates.includes(start) && occurs(master, rows, start)
  );

  // An occurrence the app answered alone that has no row of its own yet.
  const seriesAnswer = answered ?? mine?.status;

  const alone = items.flatMap((event) => {
    const start = event.recurrenceId;

    const status = invitationAnswers.find(
      (given) =>
        given ===
        event.attendees.find(
          (attendee) => attendee.address === master.replyAddress
        )?.status
    );

    return start === null ||
      status === undefined ||
      status === seriesAnswer ||
      removed.includes(start) ||
      rows.some((item) => item.recurrenceId === start) ||
      !holds(master, start)
      ? []
      : [{ start, status }];
  });

  for (const { start, status } of alone) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each emails the organizer; one after another
    await answerEvent(dav.c.env, dav.actor, master.id, status, {
      scope: "this",
      occurrence: start,
    });
  }

  for (const start of removed) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- see above
    await removeEvent(dav.c.env, dav.actor, master.id, {
      scope: "this",
      occurrence: start,
    });
  }
}

/** Whether the series has `start`: one of its starts, or a changed occurrence's. */
const occurs = (master: EventRow, rows: readonly EventRow[], start: number) =>
  rows.some((item) => item.recurrenceId === start) || holds(master, start);

/** The addresses of a resource's guests, over all its rows. */
const guestsOf = (
  rows: readonly { attendees: readonly { address: string }[] }[]
) =>
  new Set(rows.flatMap((row) => row.attendees.map((guest) => guest.address)));

/**
 * The person's own event: the file's VEVENTs become its rows. With guests
 * it's scheduled (RFC 6638): they're invited from the organizer's mailbox,
 * told of what they'd see change, and those taken off are told so; the
 * ones the app invites itself (SCHEDULE-AGENT=CLIENT) are left alone.
 * Without a mailbox of the person's as organizer, guests can't be invited:
 * valid-organizer.
 */
async function putOwn(
  dav: Dav,
  { id: calendarId, teamId }: UsableCalendar,
  name: string,
  existing: Resource | null,
  items: readonly IcsEvent[]
) {
  const now = Date.now();
  const me = dav.actor.email.toLowerCase();
  const master = existing?.rows.find((item) => item.recurrenceId === 0);
  // On a team's calendar it may be a guest who changes it: they stay one.
  const host = (teamId === null ? null : master?.organizer?.address) ?? me;

  const fileMaster =
    items.find((item) => item.recurrenceId === null) ?? items[0];

  const named = fileMaster?.organizer?.address;
  const senders = await sendingMailboxes(dav.c.env, dav.actor.id);

  // The sender the file names as organizer; without one, the person's own.
  const sender =
    named === undefined
      ? (senders.find((item) => item.address.toLowerCase() === me) ??
        senders[0])
      : senders.find((item) => item.address.toLowerCase() === named);

  const inviter: StoredOrganizer | null =
    master?.organizer ??
    (sender
      ? {
          address: sender.address.toLowerCase(),
          name: fileMaster?.organizer?.name ?? dav.actor.name,
          mailboxId: sender.mailboxId,
        }
      : null);

  const guests = (item: IcsEvent) =>
    item.attendees.filter(
      (attendee) =>
        attendee.address !== host &&
        attendee.address !== inviter?.address &&
        attendee.address !== named
    );

  const invites = items.some((item) => guests(item).length > 0);

  // An event whose guests nobody mails (a booking of a page that emails no
  // one, or without mail) stays so until the app adds a guest.
  const had = guestsOf(existing?.rows ?? []);

  const unmailed =
    master !== undefined &&
    master.organizer === null &&
    had.size > 0 &&
    items.every((item) =>
      guests(item).every((guest) => had.has(guest.address))
    );

  // Without guests it has none, as one made in the web app, unless the app names one.
  const invited = invites || master?.organizer || named !== undefined;
  const organizer = unmailed || !invited ? null : inviter;

  // Someone else's event, kept as the app had it; only the person's own are scheduled.
  const theirs =
    !master?.organizer?.mailboxId &&
    named !== undefined &&
    inviter?.address !== named &&
    !(unmailed && named === me);

  if (invites && !theirs && !unmailed && !organizer?.mailboxId) {
    return davError(403, CAL, "valid-organizer");
  }

  const davName = name === defaultName(items[0]?.uid ?? "") ? null : name;
  // A booked event set to cancelled cancels its booking, which tells the guest.

  if (
    master &&
    master.status !== "cancelled" &&
    fileMaster?.recurrenceId === null &&
    fileMaster.status === "cancelled" &&
    (await cancelBookingOf(dav.c.env, dav.db, dav.actor.id, [master]))
  ) {
    return null;
  }

  const before = existing?.rows ?? [];

  const after = items.map((item) => {
    const recurrenceId = item.recurrenceId ?? 0;
    const row = before.find((other) => other.recurrenceId === recurrenceId);

    const known = new Map(
      (row?.attendees ?? []).map((attendee) => [attendee.address, attendee])
    );

    const attendees = guests(item).map((attendee) => ({
      address: attendee.address,
      name: attendee.name,
      // Guests answer by mail; a client's copy of their answers may be old.
      status:
        known.get(attendee.address)?.status ??
        invitationAnswers.find((status) => status === attendee.status) ??
        "NEEDS-ACTION",
    }));

    return {
      id: row?.id ?? NEW,
      calendarId,
      uid: item.uid,
      recurrenceId,
      ...icsRowValues(item),
      removed: row?.removed ?? [],
      sequence: Math.max(row?.sequence ?? 0, item.sequence),
      // Someone else's guests aren't the person's to keep: the app would
      // invite them later, from the person's mailbox (as importing does).
      attendees: theirs ? [] : attendees,
      organizer: theirs ? null : organizer,
      replyMailboxId: null,
      replyAddress: null,
      davName,
      createdAt: row?.createdAt ?? now,
      updatedAt: row?.updatedAt ?? now,
      lastEndAt: null,
    } satisfies EventRow;
  });

  const quiet = new Set(items.flatMap((item) => item.selfScheduled));
  const news = await hostChangeMails(dav.c.env, dav.db, dav.actor.id, before);
  const saving = revised({ before, after });

  // Someone else on the team invited its guests: only they can tell them.
  if (teamId !== null) {
    await ensureSends(dav.c.env, dav.actor.id, news(saving, quiet));
  }

  await commit(dav.c.env, {
    changes: [saving],
    mails: (saved) => saved.flatMap((change) => news(change, quiet)),
  });

  return null;
}

/**
 * An invitation the person accepted (or answered) in the app, which this
 * calendar hadn't kept: it goes on the calendar as an invitation, and the
 * answer to its organizer from the mailbox it was sent to, as the web app
 * does. Later PUTs change only the answer and reminders (putAnswer).
 */
async function putInvitationCopy(
  dav: Dav,
  calendarId: string,
  name: string,
  items: readonly IcsEvent[],
  address: string
) {
  const now = Date.now();
  const senders = await sendingMailboxes(dav.c.env, dav.actor.id);

  const mailbox = senders.find(
    (sender) => sender.address.toLowerCase() === address
  );

  const davName = name === defaultName(items[0]?.uid ?? "") ? null : name;

  const rows: EventRow[] = items.map((item) => ({
    ...icsRowValues(item),
    removed: [],
    id: NEW,
    calendarId,
    uid: item.uid,
    recurrenceId: item.recurrenceId ?? 0,
    sequence: item.sequence,
    organizer: item.organizer ? { ...item.organizer, mailboxId: null } : null,
    attendees: item.attendees.map(
      (attendee) =>
        ({
          address: attendee.address,
          name: attendee.name,
          status:
            invitationAnswers.find((status) => status === attendee.status) ??
            "NEEDS-ACTION",
        }) satisfies StoredAttendee
    ),
    replyMailboxId: mailbox?.mailboxId ?? null,
    replyAddress: address,
    davName,
    createdAt: now,
    updatedAt: now,
  }));

  const head = rows.find((row) => row.recurrenceId === 0) ?? rows[0];

  const answer = invitationAnswers.find(
    (status) =>
      status ===
      head?.attendees.find((attendee) => attendee.address === address)?.status
  );

  await commit(dav.c.env, {
    changes: [{ before: [], after: rows }],
    mails: ([saved]) => {
      const kept = masterOf(saved?.after ?? []) ?? saved?.after[0];

      return kept && answer ? replyMails(dav.actor, kept, answer) : [];
    },
    // The card on the invitation's message shows the answer too.
    also:
      head && answer && mailbox
        ? [
            dav.db
              .update(invitations)
              .set({ answer })
              .where(
                and(
                  eq(invitations.mailboxId, mailbox.mailboxId),
                  eq(invitations.uid, head.uid),
                  eq(invitations.method, "REQUEST")
                )
              ),
          ]
        : [],
  });
}

const remove = (dav: Dav, target: Target) =>
  fresh(() => removeOnce(dav, target));

async function removeOnce(dav: Dav, target: Target) {
  if (!dav.canWrite) return davError(403, DAV, "need-privileges");

  if (target.kind === "calendar") {
    const row = await calendarAt(dav, target.calendarId);

    if (!row) return new Response("Not found", { status: 404 });
    // As in the app: guests and booking guests of what's to come hear of it.
    await deleteCalendar(dav.c.env, dav.actor, row.id);

    return new Response(null, { status: 204 });
  }

  if (target.kind !== "object") {
    return new Response("Not allowed", { status: 405 });
  }

  const row = await calendarAt(dav, target.calendarId);
  const found = row ? await resourceNamed(dav.db, row.id, target.name) : null;

  if (!row || !found) return new Response("Not found", { status: 404 });

  if (await preconditionFailed(dav.c, found)) {
    return new Response("Precondition failed", { status: 412 });
  }

  if (row.teamId !== null) {
    const change = { before: found.rows, after: [] };
    await ensureSends(
      dav.c.env,
      dav.actor.id,
      guestMails(dav.actor.id, change)
    );
  }

  // As deleting in the app: guests hear of it, an invitation is declined,
  // a booking cancelled. But a little later: an app moving the event to
  // another calendar PUTs it there next, which takes it back unnoticed.
  if ((await knownToOthers(dav.db, found.rows)) && removalFits(found.rows)) {
    await deferRemoval(dav.c.env, dav.actor.id, found.rows);
  } else {
    // One that tells no one, or is too big to keep for the grace.
    await removeWhole(dav.c.env, dav.actor, found.rows);
  }

  return new Response(null, { status: 204 });
}

/** displayname and calendar-color from a PROPPATCH's or MKCALENDAR's `set`. */
function setProps(body: XmlElement | null) {
  const props = (body ? childrenOf(body, DAV, "set") : []).flatMap(
    (set) => childOf(set, DAV, "prop")?.children ?? []
  );

  return props;
}

/** What PROPPATCH may change of a calendar. */
type CalendarChanges = { name?: string; color?: CalendarColor };

async function proppatch(dav: Dav, target: Target) {
  if (target.kind !== "calendar") {
    return davError(403, DAV, "cannot-modify-protected-property");
  }

  if (!dav.canWrite) return davError(403, DAV, "need-privileges");
  const row = await calendarAt(dav, target.calendarId);

  if (!row) return new Response("Not found", { status: 404 });
  const props = setProps(await bodyXml(dav.c));
  const changes: CalendarChanges = {};
  const statuses: string[] = [];

  for (const prop of props) {
    const name = prop.text.trim();
    const color = nearestColor(prop.text);

    if (row.teamId !== null) {
      // Named as the team is, in the color Administration gave it.
      statuses.push(propstatOne(prop, 403));
    } else if (prop.ns === DAV && prop.name === "displayname" && name !== "") {
      changes.name = clip(name, 80);
      statuses.push(propstatOne(prop, 200));
    } else if (prop.ns === APPLE && prop.name === "calendar-color" && color) {
      changes.color = color;
      statuses.push(propstatOne(prop, 200));
    } else {
      statuses.push(propstatOne(prop, 403));
    }
  }

  if (changes.name !== undefined || changes.color !== undefined) {
    await dav.db.update(calendars).set(changes).where(eq(calendars.id, row.id));
  }

  return multistatus([
    tag(
      DAV,
      "response",
      href(calendarPath(dav.actor.id, segmentOf(row))) + statuses.join("")
    ),
  ]);
}

const propstatOne = (prop: XmlElement, status: number) =>
  tag(
    DAV,
    "propstat",
    tag(DAV, "prop", tag(prop.ns, prop.name)) + statusLine(status)
  );

/**
 * A new calendar at the URL the app picked: MKCALENDAR (RFC 4791), or an
 * extended MKCOL (RFC 5689) naming a calendar resourcetype. Cloudflare's
 * runtime answers MKCALENDAR with a 501 before the Worker sees it, so apps
 * that fall back to MKCOL (DAVx⁵, Thunderbird) can make calendars here and
 * others make them in the web app.
 */
async function mkcalendar(
  dav: Dav,
  target: Target,
  method: "MKCALENDAR" | "MKCOL"
) {
  if (target.kind !== "calendar") {
    return new Response("Not allowed", { status: 405 });
  }

  if (!dav.canWrite) return davError(403, DAV, "need-privileges");

  if (
    target.userId !== dav.actor.id ||
    !/^[\w.@-]{1,100}$/u.test(target.calendarId) ||
    [INBOX, OUTBOX].includes(target.calendarId.toLowerCase())
  ) {
    return new Response("Pick another name", { status: 403 });
  }

  // The name is the person's own: another person's calendars don't matter.
  if (await calendarAt(dav, target.calendarId)) {
    return davError(405, DAV, "resource-must-be-null");
  }

  const props = setProps(await bodyXml(dav.c));

  const resourcetype = props.find(
    (prop) => prop.ns === DAV && prop.name === "resourcetype"
  );

  if (
    method === "MKCOL" &&
    !(resourcetype && childOf(resourcetype, CAL, "calendar"))
  ) {
    return davError(403, DAV, "valid-resourcetype");
  }

  const name = props
    .find((prop) => prop.ns === DAV && prop.name === "displayname")
    ?.text.trim();

  const color = props.find(
    (prop) => prop.ns === APPLE && prop.name === "calendar-color"
  );

  await createCalendar(dav.db, dav.actor.id, {
    davName: target.calendarId,
    name: clip(name || "Calendar", 80),
    color: (color ? nearestColor(color.text) : null) ?? "c1",
  });

  return new Response(null, { status: 201 });
}

/**
 * A free-busy request POSTed to the outbox (RFC 6638 §5): each guest who is
 * in the workspace gets their busy time back, without what the events are;
 * anyone else, "no such calendar user".
 */
async function post(dav: Dav, target: Target) {
  if (target.kind !== "outbox") {
    return new Response("Not allowed", { status: 405 });
  }

  const text = await dav.c.req.raw.text();
  const request = text.length > MAX_BODY ? null : freeBusyRequest(text);

  if (!request) return davError(400, CAL, "valid-calendar-data");

  if (
    request.organizer !== null &&
    !(await calendarAddresses(dav)).includes(request.organizer)
  ) {
    return davError(403, CAL, "organizer-allowed");
  }

  if (request.attendees.length > MAX_FREEBUSY_ATTENDEES) {
    return davError(403, CAL, "recipient-specified");
  }

  const people =
    request.attendees.length === 0
      ? []
      : await dav.db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(
            and(
              inArray(users.email, request.attendees),
              eq(users.status, "active")
            )
          );

  const answers = await Promise.all(
    request.attendees.map(async (address) => {
      const person = people.find((item) => item.email === address);
      const recipient = tag(CAL, "recipient", href(`mailto:${address}`));

      if (!person) {
        return tag(
          CAL,
          "response",
          recipient + tag(CAL, "request-status", "3.7;Invalid calendar user")
        );
      }

      const busy = mergedBusy(
        await busyBlocks(dav.db, person.id, request.from, request.to),
        request.from,
        request.to
      );

      return tag(
        CAL,
        "response",
        recipient +
          tag(CAL, "request-status", "2.0;Success") +
          tag(
            CAL,
            "calendar-data",
            escapeXml(freeBusyReply(request, address, busy))
          )
      );
    })
  );

  return new Response(
    `<?xml version="1.0" encoding="utf-8"?>\n<c:schedule-response ${declarations}>${answers.join("")}</c:schedule-response>`,
    { status: 200, headers: xmlHeaders }
  );
}

async function get(dav: Dav, target: Target, head: boolean) {
  if (target.kind !== "object") {
    return new Response("Use PROPFIND", { status: 405 });
  }

  const row = await calendarAt(dav, target.calendarId);
  const found = row ? await resourceNamed(dav.db, row.id, target.name) : null;

  if (!found) return new Response("Not found", { status: 404 });
  const etag = await etagOf(found);

  return new Response(head ? null : calendarData(found), {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      etag,
    },
  });
}

/**
 * The person the token is for, and whether it may write; null without
 * one, "forbidden" for a token without the calendar's scopes.
 */
async function signedIn(c: Context<AppEnv>) {
  const identity = await resourceAccessToken(c, CALDAV_PATH);

  if (!identity) return null;

  if (identity.scopes.length === 0) return "forbidden" as const;
  const db = createDb(c.env.DB);

  const [person] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, identity.user.id));

  await setUp(db, identity.user.id);

  return {
    c,
    db,
    actor: {
      id: identity.user.id,
      name: identity.user.name,
      email: person?.email ?? "",
    },
    canWrite: identity.scopes.includes(CALENDAR_WRITE_SCOPE),
  } satisfies Dav;
}

async function serve(c: Context<AppEnv>) {
  const method = c.req.method.toUpperCase();
  const target = targetOf(new URL(c.req.url).pathname);

  if (method === "OPTIONS") {
    return new Response(null, { status: 200, headers: davHeaders });
  }

  const dav = await signedIn(c);

  if (!dav) {
    const headers = new Headers();

    for (const challenge of resourceChallenges(c, CALDAV_PATH)) {
      headers.append("www-authenticate", challenge);
    }

    return new Response("Sign in with OAuth or an app password", {
      status: 401,
      headers,
    });
  }

  if (dav === "forbidden") {
    return new Response("This sign-in can't use the calendar", {
      status: 403,
    });
  }

  // Everyone's calendars, their teams' too, are under their own address.
  if (!target || ("userId" in target && target.userId !== dav.actor.id)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const answer = await dispatch(dav, method, target);

    for (const [name, value] of Object.entries(davHeaders)) {
      answer.headers.set(name, value);
    }

    return answer;
  } catch (error) {
    if (error instanceof XmlError) {
      return new Response(error.message, { status: 400 });
    }

    if (error instanceof CalendarError) {
      return new Response(error.message, {
        status: error.code === "NOT_FOUND" ? 404 : 403,
      });
    }

    throw error;
  }
}

function dispatch(dav: Dav, method: string, target: Target) {
  switch (method) {
    case "PROPFIND": {
      return propfind(dav, target);
    }

    case "REPORT": {
      return report(dav, target);
    }

    case "GET": {
      return get(dav, target, false);
    }

    case "HEAD": {
      return get(dav, target, true);
    }

    case "PUT": {
      return put(dav, target);
    }

    case "POST": {
      return post(dav, target);
    }

    case "DELETE": {
      return remove(dav, target);
    }

    case "PROPPATCH": {
      return proppatch(dav, target);
    }

    case "MKCALENDAR":
    case "MKCOL": {
      return mkcalendar(dav, target, method);
    }

    default: {
      return Promise.resolve(
        new Response("Method not allowed", { status: 405 })
      );
    }
  }
}

export const caldavRoutes = new Hono<AppEnv>()
  // RFC 6764 §5: the well-known URI leads to the context path. Also on the
  // workspace's domains, where an app looks first from an address.
  .all("/.well-known/caldav", (c) =>
    c.redirect(new URL(`${CALDAV_PATH}/`, oidcIssuer(c.env)).toString(), 301)
  )
  .all(CALDAV_PATH, (c) => serve(c))
  .all(`${CALDAV_PATH}/*`, (c) => serve(c));
