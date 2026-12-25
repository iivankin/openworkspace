import { MAX_DESCRIPTION, MAX_LOCATION, MAX_TITLE } from "../shared/module.ts";
import {
  icsUtc,
  monthDaysOf,
  parseRule,
  weekdayOf,
  weekdays,
} from "../shared/recurrence.ts";
import {
  DAY_MS,
  fromWallClockMs,
  isTimeZone,
  wallClock,
  wallClockMs,
  zonedToUtc,
  zoneOffset,
} from "../shared/time.ts";
import { windowsZones } from "./windows-zones.ts";

/**
 * iCalendar (RFC 5545) as the calendar reads and writes it: imported files,
 * the subscription feeds, and the invitations mail carries (iTIP, RFC 5546).
 * Reading is forgiving, as files from other calendars need: unknown
 * properties are skipped, and an event the calendar can't keep is reported
 * with the reason rather than kept wrongly.
 */

export type IcsProperty = {
  readonly name: string;
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
};

export type IcsComponent = {
  readonly name: string;
  readonly properties: IcsProperty[];
  readonly components: IcsComponent[];
};

/** At most this much text is read from one file. */
export const MAX_ICS_BYTES = 2_000_000;

/** Lines folded with a leading space or tab are one line (RFC 5545 §3.1). */
function unfold(text: string) {
  return text.replaceAll(/\r?\n[ \t]/gu, "").split(/\r?\n/u);
}

/**
 * One content line: `NAME;PARAM=a;PARAM="b;c":value`. Scanned once, so a
 * line of many semicolons costs no more than its length.
 */
export function parseLine(line: string) {
  let i = 0;

  while (i < line.length && line[i] !== ";" && line[i] !== ":") i += 1;
  const name = line.slice(0, i).toUpperCase();

  if (name === "" || i >= line.length) return null;
  const params = new Map<string, string>();

  while (line[i] === ";") {
    i += 1;
    const keyStart = i;

    while (
      i < line.length &&
      line[i] !== "=" &&
      line[i] !== ";" &&
      line[i] !== ":"
    ) {
      i += 1;
    }

    const key = line.slice(keyStart, i).toUpperCase();
    let value = "";

    if (line[i] === "=") {
      i += 1;
      const parts: string[] = [];

      // A value is a list of plain or quoted parts, split by commas.
      for (;;) {
        if (line[i] === '"') {
          const close = line.indexOf('"', i + 1);

          if (close === -1) return null;
          parts.push(line.slice(i + 1, close));
          i = close + 1;
        } else {
          const partStart = i;

          while (
            i < line.length &&
            line[i] !== "," &&
            line[i] !== ";" &&
            line[i] !== ":"
          ) {
            i += 1;
          }

          parts.push(line.slice(partStart, i));
        }

        if (line[i] !== ",") break;
        i += 1;
      }

      value = parts.join(",");
    }

    if (key !== "") params.set(key, value);
  }

  if (line[i] !== ":") return null;

  return { name, params, value: line.slice(i + 1) };
}

/** The components of a file (usually one VCALENDAR), or null if it isn't iCalendar. */
export function parseIcs(text: string) {
  const roots: IcsComponent[] = [];
  const stack: IcsComponent[] = [];

  for (const line of unfold(text)) {
    if (line.trim() === "") continue;
    const property = parseLine(line);

    if (!property) continue;

    if (property.name === "BEGIN") {
      const component = {
        name: property.value.toUpperCase(),
        properties: [],
        components: [],
      };

      (stack.at(-1)?.components ?? roots).push(component);
      stack.push(component);

      // Deeper than a calendar ever nests: not a file to trust.
      if (stack.length > 8) return null;
    } else if (property.name === "END") {
      if (stack.at(-1)?.name !== property.value.toUpperCase()) return null;
      stack.pop();
    } else {
      stack.at(-1)?.properties.push(property);
    }
  }

  return roots.some((root) => root.name === "VCALENDAR") ? roots : null;
}

/** A TEXT value as written: `\n`, `\,`, `\;` and `\\` read back. */
export function unescapeText(value: string) {
  return value.replaceAll(/\\([nN,;\\])/gu, (_, char: string) =>
    char === "n" || char === "N" ? "\n" : char
  );
}

export function escapeText(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/gu, "\\n");
}

/** Control characters but tab: a line break in a value would start a property of its own. */
// oxlint-disable-next-line no-control-regex -- the point is to match them
const CONTROL = /[\u0000-\u0008\u000A-\u001F\u007F]/gu;

/** The IANA zone a TZID names, or null for one the calendar doesn't know. */
export function zoneOf(tzid: string) {
  const name = tzid.replace(/^\/+/u, "").trim();

  if (isTimeZone(name)) return name;

  return windowsZones.get(name) ?? null;
}

/** The offset a zone's rules last set ("+0200"), in ms; null without one. */
function offsetOf(zone: IcsComponent, part: "STANDARD" | "DAYLIGHT") {
  const rules = zone.components.findLast(({ name }) => name === part);

  const match = /^([+-])(\d{2})(\d{2})/u.exec(
    (rules && first(rules, "TZOFFSETTO")?.value) ?? ""
  );

  if (!rules || !match) return null;
  const ms = (Number(match[2]) * 60 + Number(match[3])) * 60_000;

  return {
    ms: match[1] === "-" ? -ms : ms,
    month: Number(first(rules, "DTSTART")?.value.slice(4, 6) ?? 0),
  };
}

/**
 * The zone whose clocks read as a VTIMEZONE's say, for one under a name no
 * one knows (Outlook's "Customized Time Zone"): the first of the usual ones
 * with its offsets in winter and in summer.
 */
function zoneLike(zone: IcsComponent) {
  const standard = offsetOf(zone, "STANDARD");
  const daylight = offsetOf(zone, "DAYLIGHT") ?? standard;

  if (!standard || !daylight) return null;
  const northern = daylight.month < 7;
  const year = new Date().getUTCFullYear();

  const [january, july] = northern
    ? [standard.ms, daylight.ms]
    : [daylight.ms, standard.ms];

  return (
    [...windowsZones.values()].find(
      (name) =>
        zoneOffset(Date.UTC(year, 0, 15), name) === january &&
        zoneOffset(Date.UTC(year, 6, 15), name) === july
    ) ?? null
  );
}

/** A calendar whose own zones, where their names aren't known, are named by the ones they read as. */
function withKnownZones(calendar: IcsComponent) {
  const named = new Map(
    calendar.components.flatMap((zone) => {
      const tzid = zone.name === "VTIMEZONE" ? first(zone, "TZID")?.value : "";

      if (!tzid || zoneOf(tzid) !== null) return [];
      const like = zoneLike(zone);

      return like === null ? [] : [[tzid, like] as const];
    })
  );

  if (named.size === 0) return calendar;

  const rename = (component: IcsComponent) => ({
    ...component,
    properties: component.properties.map((property) => {
      const zone = named.get(property.params.get("TZID") ?? "");

      return zone === undefined
        ? property
        : {
            ...property,
            params: new Map(property.params).set("TZID", zone),
          };
    }),
  });

  return { ...calendar, components: calendar.components.map(rename) };
}

export type IcsTime = {
  readonly ms: number;
  /** A DATE value: the day, as midnight UTC. */
  readonly allDay: boolean;
  /** The zone the time is in; null for UTC or a date. */
  readonly timeZone: string | null;
  /** Its TZID wasn't one the calendar knows, so it was read as UTC. */
  readonly unknownZone: boolean;
};

const DATE = /^(\d{4})(\d{2})(\d{2})$/u;
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/u;

/** A DATE or DATE-TIME value; a floating time is read in `floating`'s zone. */
export function parseTime(
  value: string,
  params: ReadonlyMap<string, string>,
  floating = "UTC"
) {
  const date = DATE.exec(value);

  if (date) {
    return {
      ms: Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])),
      allDay: true,
      timeZone: null,
      unknownZone: false,
    };
  }

  const match = DATE_TIME.exec(value);

  if (!match) return null;

  const clock = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6]),
  };

  if (match[7] === "Z") {
    return {
      ms: Date.UTC(
        clock.year,
        clock.month - 1,
        clock.day,
        clock.hour,
        clock.minute,
        clock.second
      ),
      allDay: false,
      timeZone: null,
      unknownZone: false,
    };
  }

  const tzid = params.get("TZID");
  const zone = tzid === undefined ? floating : zoneOf(tzid);

  return {
    ms: zonedToUtc(clock, zone ?? "UTC"),
    allDay: false,
    timeZone: zone === "UTC" ? null : zone,
    unknownZone: tzid !== undefined && zone === null,
  };
}

/** "-PT15M", "PT1H", "-P1D", "P1DT2H": a DURATION in ms, or null. */
export function parseDuration(value: string) {
  const match =
    /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/u.exec(
      value
    );

  if (!match || value.endsWith("P") || value.endsWith("T")) return null;
  const [, sign, w, d, h, m, s] = match;

  const ms =
    (Number(w ?? 0) * 7 * 24 * 3600 +
      Number(d ?? 0) * 24 * 3600 +
      Number(h ?? 0) * 3600 +
      Number(m ?? 0) * 60 +
      Number(s ?? 0)) *
    1000;

  return sign === "-" ? -ms : ms;
}

export type IcsPerson = {
  readonly address: string;
  readonly name: string | null;
};

export type IcsAttendee = IcsPerson & {
  /** NEEDS-ACTION, ACCEPTED, TENTATIVE or DECLINED. */
  readonly status: string;
  readonly role: string;
};

/** What the calendar keeps of a VEVENT. */
export type IcsEvent = {
  readonly uid: string;
  readonly title: string;
  readonly description: string;
  readonly location: string;
  readonly url: string;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  /** The zone it repeats in (the start's), "UTC" when written in UTC. */
  readonly timeZone: string;
  readonly rrule: string | null;
  readonly exdates: readonly number[];
  /** The occurrence of a series this one replaces (RECURRENCE-ID). */
  readonly recurrenceId: number | null;
  readonly status: "confirmed" | "tentative" | "cancelled";
  readonly busy: boolean;
  readonly sequence: number;
  /** When it last changed where it's from (LAST-MODIFIED), or null if the file doesn't say. */
  readonly changedAt: number | null;
  readonly organizer: IcsPerson | null;
  readonly attendees: readonly IcsAttendee[];
  /**
   * Attendees whose invitations the app sends itself (SCHEDULE-AGENT=CLIENT
   * or NONE, RFC 6638 §7.1), which CalDAV mustn't email.
   */
  readonly selfScheduled: readonly string[];
  /** Minutes before the start, from VALARM triggers relative to it. */
  readonly reminders: readonly number[];
};

export type IcsSkipped = { readonly title: string; readonly reason: string };

const first = (component: IcsComponent, name: string) =>
  component.properties.find((property) => property.name === name);

const text = (component: IcsComponent, name: string) => {
  const found = first(component, name);

  return found ? unescapeText(found.value).trim() : "";
};

/** "mailto:sam@acme.com" as an address, lowercased. */
export function mailtoAddress(value: string) {
  const address = value
    .replace(/^mailto:/iu, "")
    .trim()
    .toLowerCase();

  return /^[^\s@]+@[^\s@]+$/u.test(address) ? address : null;
}

/** A person's name in a file is kept this long. */
const MAX_NAME = 200;

function person(property: IcsProperty | undefined) {
  if (!property) return null;
  const address = mailtoAddress(property.value);

  if (!address) return null;
  // As long as a backup takes it.
  const name = property.params.get("CN")?.trim().slice(0, MAX_NAME);

  return { address, name: name === undefined || name === "" ? null : name };
}

/** Meeting links Google and Teams put in their own properties, used when LOCATION is empty. */
function conferenceUrl(component: IcsComponent) {
  for (const name of [
    "X-GOOGLE-CONFERENCE",
    "X-MICROSOFT-SKYPETEAMSMEETINGURL",
    "CONFERENCE",
  ]) {
    const found = first(component, name);

    if (found && /^https:\/\//iu.test(found.value)) return found.value.trim();
  }

  return "";
}

const unkept = (reason: string) =>
  `It repeats in a way the calendar can't: ${reason}`;

/** A VEVENT as the calendar keeps it, or why it can't; its times in no zone are `floating`'s. */
export function readEvent(
  component: IcsComponent,
  floating: string
  // oxlint-disable-next-line landmines/no-explicit-return-types -- a discriminated result: inferred, its two shapes merge and `"event" in` no longer tells them apart
): { readonly event: IcsEvent } | { readonly skipped: IcsSkipped } {
  const title = text(component, "SUMMARY") || "Untitled";
  const skip = (reason: string) => ({ skipped: { title, reason } });
  const uid = text(component, "UID");

  if (uid === "" || uid.length > 255) return skip("It has no usable UID");
  const startProperty = first(component, "DTSTART");

  const start =
    startProperty &&
    parseTime(startProperty.value, startProperty.params, floating);

  if (!start) return skip("It has no start time");

  if (start.unknownZone) {
    return skip(
      `Its time zone “${startProperty?.params.get("TZID") ?? ""}” isn't known`
    );
  }

  const endProperty = first(component, "DTEND");
  const durationProperty = first(component, "DURATION");
  let end: number;

  if (endProperty) {
    const parsed = parseTime(
      endProperty.value,
      endProperty.params,
      start.timeZone ?? floating
    );

    if (!parsed) return skip("Its end time can't be read");
    end = parsed.ms;
  } else if (durationProperty) {
    const duration = parseDuration(durationProperty.value);

    if (duration === null || duration < 0) {
      return skip("Its duration can't be read");
    }

    end = start.ms + duration;
  } else {
    // RFC 5545: a day for a date, the start itself for a time.
    end = start.allDay ? start.ms + DAY_MS : start.ms;
  }

  if (end < start.ms) return skip("It ends before it starts");

  // Some apps end a one-day event on the day itself.
  if (start.allDay) end = Math.max(end, start.ms + DAY_MS);

  for (const unsupported of ["RDATE", "EXRULE"]) {
    if (first(component, unsupported)) {
      return skip(unkept(`${unsupported} isn't supported`));
    }
  }

  const rruleProperty = first(component, "RRULE");
  let rrule: string | null = null;

  if (rruleProperty) {
    const parsed = parseRule(rruleProperty.value);

    if ("error" in parsed) return skip(unkept(parsed.error));
    rrule = rruleProperty.value.trim().toUpperCase();
  }

  const exdates: number[] = [];

  for (const property of component.properties) {
    if (property.name !== "EXDATE") continue;

    for (const value of property.value.split(",")) {
      const parsed = parseTime(
        value.trim(),
        property.params,
        start.timeZone ?? "UTC"
      );

      if (parsed) exdates.push(parsed.ms);
    }
  }

  const recurrenceProperty = first(component, "RECURRENCE-ID");

  const recurrenceId = recurrenceProperty
    ? (parseTime(
        recurrenceProperty.value,
        recurrenceProperty.params,
        start.timeZone ?? "UTC"
      )?.ms ?? null)
    : null;

  const changed = parseTime(text(component, "LAST-MODIFIED"), new Map());
  const status = text(component, "STATUS").toUpperCase();
  const sequence = Number(text(component, "SEQUENCE") || "0");

  const reminders = component.components
    .filter((alarm) => alarm.name === "VALARM")
    .flatMap((alarm) => {
      const trigger = first(alarm, "TRIGGER");

      if (!trigger || trigger.params.get("VALUE") === "DATE-TIME") return [];

      if (
        (trigger.params.get("RELATED") ?? "START").toUpperCase() !== "START"
      ) {
        return [];
      }

      const offset = parseDuration(trigger.value);

      // One after the start is only an all-day event's: "on the day at 9:00".
      return offset === null || offset >= (start.allDay ? DAY_MS : 1)
        ? []
        : [Math.round(-offset / 60_000)];
    });

  return {
    event: {
      uid,
      title,
      description: text(component, "DESCRIPTION"),
      location: text(component, "LOCATION") || conferenceUrl(component),
      url: text(component, "URL"),
      start: start.ms,
      end,
      allDay: start.allDay,
      timeZone: start.timeZone ?? "UTC",
      rrule,
      exdates,
      recurrenceId,
      status:
        status === "CANCELLED"
          ? "cancelled"
          : status === "TENTATIVE"
            ? "tentative"
            : "confirmed",
      busy: text(component, "TRANSP").toUpperCase() !== "TRANSPARENT",
      sequence: Number.isInteger(sequence) && sequence >= 0 ? sequence : 0,
      changedAt: changed?.ms ?? null,
      organizer: person(first(component, "ORGANIZER")),
      attendees: component.properties
        .filter((property) => property.name === "ATTENDEE")
        .flatMap((property) => {
          const found = person(property);

          return found
            ? [
                {
                  ...found,
                  status: (
                    property.params.get("PARTSTAT") ?? "NEEDS-ACTION"
                  ).toUpperCase(),
                  role: (
                    property.params.get("ROLE") ?? "REQ-PARTICIPANT"
                  ).toUpperCase(),
                },
              ]
            : [];
        }),
      selfScheduled: component.properties.flatMap((property) => {
        const agent = property.params.get("SCHEDULE-AGENT")?.toUpperCase();
        const found = property.name === "ATTENDEE" ? person(property) : null;

        return found && (agent === "CLIENT" || agent === "NONE")
          ? [found.address]
          : [];
      }),
      reminders: [...new Set(reminders)].sort((a, b) => a - b),
    },
  };
}

/**
 * An invitation's event and the changed occurrences of it the file
 * carries: the VEVENT without RECURRENCE-ID (else the first), and the
 * others of its UID.
 */
export function mainAndOverrides(items: readonly IcsEvent[]) {
  const main = items.find((item) => item.recurrenceId === null) ?? items[0];

  return {
    main,
    overrides: items
      .filter(
        (item) =>
          item !== main &&
          item.uid === main?.uid &&
          item.recurrenceId !== null &&
          item.recurrenceId !== main.recurrenceId
      )
      // As many as a calendar keeps of one event.
      .slice(0, 200),
  };
}

/** A file's words, as long as the calendar keeps them: a backup takes no longer ones. */
export const clippedText = (
  event: Pick<IcsEvent, "title" | "description" | "location">
) => ({
  title: event.title.slice(0, MAX_TITLE),
  description: event.description.slice(0, MAX_DESCRIPTION),
  location: event.location.slice(0, MAX_LOCATION),
});

const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

const decoded = (html: string) =>
  html.replaceAll(/&(?:#(\d{1,6})|([a-z]+));/giu, (all, code, name) =>
    code === undefined
      ? (entities.get(String(name).toLowerCase()) ?? all)
      : String.fromCodePoint(Number(code))
  );

const LINK = /<a\b[^>]*\bhref=(["'])(.*?)\1[^>]*>(.*?)<\/a>/gisu;

/** HTML as Google and Outlook write descriptions, as the plain text the calendar keeps; other text as it is. */
export function plainDescription(description: string) {
  if (!/<(?:br|p|div|span|a|b|i|u|ul|ol|li|html)\b[^>]*>/iu.test(description)) {
    return description;
  }

  return decoded(
    description
      .replaceAll(LINK, (_, _quote, href, inner) => {
        const label = String(inner).replaceAll(/<[^>]*>/gu, "");

        return label === "" || String(href).includes(label)
          ? String(href)
          : `${label} (${String(href)})`;
      })
      .replaceAll(/<br\b[^>]*>|<\/(?:p|div|li|ul|ol|tr|h[1-6])>/giu, "\n")
      .replaceAll(/<(?:ul|ol)\b[^>]*>/giu, "\n")
      .replaceAll(/<li\b[^>]*>/giu, "- ")
      .replaceAll(/<[^>]*>/gu, "")
  )
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * An event from another calendar, as people read it: its description
 * without HTML, and its web address, which the calendar has no field for,
 * at the description's end.
 */
export function readable(event: IcsEvent) {
  const description = plainDescription(event.description);

  const shown =
    !/^https?:\/\//iu.test(event.url) ||
    description.includes(event.url) ||
    event.location.includes(event.url);

  return {
    ...event,
    description: shown
      ? description
      : [description, event.url].filter((part) => part !== "").join("\n\n"),
  } satisfies IcsEvent;
}

/** A file's METHOD (iTIP: REQUEST, REPLY, CANCEL…) and its events. */
export function readCalendar(source: string, floating = "UTC") {
  const roots = parseIcs(source);

  if (!roots) return null;
  const events: IcsEvent[] = [];
  const skipped: IcsSkipped[] = [];
  let method: string | null = null;

  for (const calendar of roots
    .filter((root) => root.name === "VCALENDAR")
    .map(withKnownZones)) {
    method ??= first(calendar, "METHOD")?.value.trim().toUpperCase() ?? null;

    for (const component of calendar.components) {
      if (component.name !== "VEVENT") continue;
      const read = readEvent(component, floating);

      if ("event" in read) events.push(read.event);
      else skipped.push(read.skipped);
    }
  }

  return { method, events, skipped };
}

// Writing.

const encoder = new TextEncoder();

/**
 * A content line folded at 75 octets (RFC 5545 §3.1), never inside a
 * character: continuation lines start with a space.
 */
export function foldLine(line: string) {
  if (encoder.encode(line).length <= 75) return line;
  const lines: string[] = [];
  let current = "";
  let size = 0;

  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = lines.length === 0 ? 75 : 74;

    if (size + bytes > limit) {
      lines.push(current);
      current = "";
      size = 0;
    }

    current += char;
    size += bytes;
  }

  lines.push(current);

  return lines.join("\r\n ");
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

function icsDate(ms: number) {
  const date = new Date(ms);

  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

function icsLocal(ms: number, timeZone: string) {
  const clock = wallClock(ms, timeZone);

  return `${pad(clock.year, 4)}${pad(clock.month)}${pad(clock.day)}T${pad(clock.hour)}${pad(clock.minute)}${pad(clock.second)}`;
}

function offsetText(ms: number) {
  const minutes = Math.round(ms / 60_000);
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);

  return `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

/** One change of a zone's offset: when, and the offsets before and after it. */
type OffsetChange = {
  readonly at: number;
  readonly from: number;
  readonly to: number;
};

/** Each change of a zone's offset between two days, found by halving the day it falls in. */
function offsetChanges(timeZone: string, start: number, end: number) {
  const found: OffsetChange[] = [];
  let offset = zoneOffset(start, timeZone);

  for (let day = start; day < end; day += DAY_MS) {
    const next = zoneOffset(day + DAY_MS, timeZone);

    if (next === offset) continue;
    let low = day;
    let high = day + DAY_MS;

    while (high - low > 60_000) {
      const mid = Math.floor((low + high) / 2 / 60_000) * 60_000;

      if (zoneOffset(mid, timeZone) === offset) low = mid;
      else high = mid;
    }

    found.push({ at: high, from: offset, to: next });
    offset = next;
  }

  return found;
}

/**
 * The yearly rule a change of offset follows ("the last Sunday of March"),
 * or null when the ten years after it don't keep to one.
 */
function yearlyRule(timeZone: string, change: OffsetChange) {
  const { year, month, day, ...time } = fromWallClockMs(
    change.at + change.from
  );

  const weekday = weekdayOf(Date.UTC(year, month - 1, day));

  const follows = (nth: number) =>
    Array.from({ length: 10 }, (_, index) => year + 1 + index).every(
      (later) => {
        const on = monthDaysOf(later, month, `${nth}${weekdays[weekday]}`)[0];

        if (on === undefined) return false;

        const at =
          wallClockMs({ year: later, month, day: on, ...time }) - change.from;

        return (
          zoneOffset(at - 1000, timeZone) === change.from &&
          zoneOffset(at, timeZone) === change.to
        );
      }
    );

  const nth = [-1, Math.ceil(day / 7)].find(follows);

  return nth === undefined
    ? null
    : `RRULE:FREQ=YEARLY;BYMONTH=${month};BYDAY=${nth}${weekdays[weekday]}`;
}

/**
 * A zone's changes from one year to another, the last ones with the yearly
 * rules they follow. A zone without such rules gives the changes up to two
 * years after, one by one.
 */
function zoneChanges(timeZone: string, firstYear: number, lastYear: number) {
  const between = (start: number, end: number) =>
    offsetChanges(timeZone, Date.UTC(start, 0, 1), Date.UTC(end, 0, 1));

  /** A year's changes, if each is by a yearly rule (which holds ten years at least). */
  const ruled = (year: number) => {
    const found = between(year, year + 1).map((change) => ({
      change,
      rule: yearlyRule(timeZone, change),
    }));

    return found.length > 0 && found.every(({ rule }) => rule !== null)
      ? found
      : null;
  };

  const single = (change: OffsetChange) => ({ change, rule: null });
  const early = lastYear - firstYear <= 10 ? ruled(firstYear) : null;

  if (early !== null) return early;
  const late = ruled(lastYear);

  return late === null
    ? between(firstYear, lastYear + 3).map(single)
    : [...between(firstYear, lastYear).map(single), ...late];
}

/** Changes worked out already: an app's first sync writes the same zone for each of its events. */
const worked = new Map<string, ReturnType<typeof zoneChanges>>();

/**
 * A VTIMEZONE for `timeZone` for times between `from` and `to`, so a
 * calendar that doesn't know IANA names (Outlook) still places them: the
 * changes of its offset since the year before, with the rules they follow,
 * so a series keeps its time however long it runs.
 */
export function vtimezone(timeZone: string, from: number, to = from) {
  const firstYear = new Date(from).getUTCFullYear() - 1;
  const lastYear = new Date(to).getUTCFullYear() - 1;
  const lines = ["BEGIN:VTIMEZONE", `TZID:${timeZone}`];
  const key = `${timeZone} ${firstYear} ${lastYear}`;
  const changes = worked.get(key) ?? zoneChanges(timeZone, firstYear, lastYear);

  if (worked.size > 500) worked.clear();
  worked.set(key, changes);

  // The offset before any of the changes, if a time is.
  if ((changes[0]?.change.at ?? Number.POSITIVE_INFINITY) > from) {
    const offset = offsetText(zoneOffset(from, timeZone));
    lines.push(
      "BEGIN:STANDARD",
      "DTSTART:19700101T000000",
      `TZOFFSETFROM:${offset}`,
      `TZOFFSETTO:${offset}`,
      "END:STANDARD"
    );
  }

  for (const { change, rule } of changes) {
    const kind = change.to > change.from ? "DAYLIGHT" : "STANDARD";
    lines.push(
      `BEGIN:${kind}`,
      `DTSTART:${icsLocal(change.at + change.from, "UTC")}`,
      `TZOFFSETFROM:${offsetText(change.from)}`,
      `TZOFFSETTO:${offsetText(change.to)}`,
      ...(rule === null ? [] : [rule]),
      `END:${kind}`
    );
  }

  lines.push("END:VTIMEZONE");

  return lines;
}

export type SeriesClock = {
  readonly allDay: boolean;
  readonly timeZone: string;
};

/** What the calendar writes of an event. */
export type WritableEvent = {
  readonly uid: string;
  readonly title: string;
  readonly description: string;
  readonly location: string;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  readonly timeZone: string;
  readonly rrule: string | null;
  readonly exdates: readonly number[];
  readonly recurrenceId: number | null;
  /** How the series of a changed occurrence keeps time, for its RECURRENCE-ID; the series in the same file says it itself. */
  readonly series?: SeriesClock | undefined;
  readonly status: "confirmed" | "tentative" | "cancelled";
  readonly busy: boolean;
  readonly sequence: number;
  readonly updatedAt: number;
  readonly organizer: IcsPerson | null;
  readonly attendees: readonly IcsAttendee[];
  readonly reminders: readonly number[];
  readonly url?: string;
};

// A quoted parameter holds no quote or control character (RFC 5545 §3.1).
const personParams = (who: IcsPerson) =>
  who.name
    ? `;CN="${who.name.replaceAll('"', "'").replaceAll(CONTROL, " ")}"`
    : "";

function timeLine(
  name: string,
  ms: number,
  { allDay, timeZone }: SeriesClock,
  zoned: boolean
) {
  if (allDay) return `${name};VALUE=DATE:${icsDate(ms)}`;

  return zoned && timeZone !== "UTC"
    ? `${name};TZID=${timeZone}:${icsLocal(ms, timeZone)}`
    : `${name}:${icsUtc(ms)}`;
}

function eventLines(event: WritableEvent, zoned: boolean) {
  const time = (name: string, ms: number) => timeLine(name, ms, event, zoned);

  const lines = [
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${icsUtc(event.updatedAt)}`,
    `LAST-MODIFIED:${icsUtc(event.updatedAt)}`,
    `SEQUENCE:${event.sequence}`,
    time("DTSTART", event.start),
    time("DTEND", event.end),
    `SUMMARY:${escapeText(event.title)}`,
  ];

  if (event.recurrenceId !== null) {
    // As the series writes its starts: a date for the 9:00 of a timed
    // series, once one is all-day, names none of them.
    const clock =
      event.series ??
      (event.allDay && event.recurrenceId % DAY_MS !== 0
        ? { allDay: false, timeZone: "UTC" }
        : event);

    lines.push(timeLine("RECURRENCE-ID", event.recurrenceId, clock, true));
  }

  if (event.description !== "") {
    lines.push(`DESCRIPTION:${escapeText(event.description)}`);
  }

  if (event.location !== "") {
    lines.push(`LOCATION:${escapeText(event.location)}`);
  }

  if (event.url) lines.push(`URL:${event.url}`);

  if (event.rrule) lines.push(`RRULE:${event.rrule}`);

  for (const exdate of event.exdates) lines.push(time("EXDATE", exdate));

  lines.push(
    `STATUS:${event.status.toUpperCase()}`,
    `TRANSP:${event.busy ? "OPAQUE" : "TRANSPARENT"}`
  );

  if (event.organizer) {
    lines.push(
      `ORGANIZER${personParams(event.organizer)}:mailto:${event.organizer.address}`
    );
  }

  for (const attendee of event.attendees) {
    lines.push(
      `ATTENDEE${personParams(attendee)};ROLE=${attendee.role};PARTSTAT=${attendee.status}${
        attendee.status === "NEEDS-ACTION" ? ";RSVP=TRUE" : ""
      }:mailto:${attendee.address}`
    );
  }

  for (const minutes of event.reminders) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(event.title)}`,
      `TRIGGER:${minutes < 0 ? "" : "-"}PT${Math.abs(minutes)}M`,
      "END:VALARM"
    );
  }

  lines.push("END:VEVENT");

  return lines;
}

/**
 * A VCALENDAR of the events. Timed events are written in their zone (with
 * its VTIMEZONE), so they keep their wall-clock time across DST changes,
 * also when an app makes a one-off repeat; all-day ones as dates.
 */
export function writeCalendar(
  written: readonly WritableEvent[],
  options: { readonly method?: string; readonly name?: string } = {}
) {
  const masters = new Map(
    written.flatMap((event) =>
      event.recurrenceId === null ? [[event.uid, event] as const] : []
    )
  );

  const events = written.map((event) =>
    event.recurrenceId === null
      ? event
      : { ...event, series: masters.get(event.uid) ?? event.series }
  );

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OpenWorkspace//Calendar//EN",
    "CALSCALE:GREGORIAN",
  ];

  if (options.method) lines.push(`METHOD:${options.method}`);

  if (options.name) lines.push(`X-WR-CALNAME:${escapeText(options.name)}`);

  const zoned = (event: WritableEvent) =>
    !event.allDay && event.timeZone !== "UTC";

  // Each zone, with the first and last time in it.
  const zones = new Map<string, readonly [number, number]>();

  const use = (timeZone: string, ...times: readonly number[]) => {
    const all = [...(zones.get(timeZone) ?? []), ...times];
    zones.set(timeZone, [Math.min(...all), Math.max(...all)]);
  };

  for (const event of events) {
    if (zoned(event)) {
      // A series goes on: its zone is as it is today.
      const now = event.rrule === null ? event.start : Date.now();
      use(event.timeZone, event.start, Math.max(event.start, now));
    }

    // The zone its RECURRENCE-ID is in.
    if (
      event.series &&
      !event.series.allDay &&
      event.series.timeZone !== "UTC"
    ) {
      use(
        event.series.timeZone,
        event.start,
        event.recurrenceId ?? event.start
      );
    }
  }

  for (const [zone, [from, to]] of zones) {
    lines.push(...vtimezone(zone, from, to));
  }

  for (const event of events) lines.push(...eventLines(event, zoned(event)));
  lines.push("END:VCALENDAR");

  // Whatever a value let through, no line breaks into another.
  return `${lines
    .map((line) => foldLine(line.replaceAll(CONTROL, " ")))
    .join("\r\n")}\r\n`;
}
