/**
 * Calendars on their way in: `.ics` files taken apart into parts the
 * workspace accepts, and events of other APIs written as iCalendar, which
 * the workspace reads (what a zone or a rule means is worked out there).
 */

/** One calendar at the source. */
export type SourceCalendar = {
  /** Null for the person's main calendar, which goes into their default one. */
  name: string | null;
  /** What the events need around them: the calendar's own lines and its time zones. */
  frame: string[];
  /** Each VEVENT's lines. */
  events: string[][];
};

/** The workspace takes 2 MB a request (`MAX_ICS_BYTES`); fewer events keep each one short. */
const PART_LENGTH = 1_000_000;
const PART_EVENTS = 500;

/** A calendar's name is kept this long. */
const MAX_NAME = 80;

const unescaped = (value: string) =>
  value
    .replaceAll(/\\([nN,;\\])/gu, (_, char: string) =>
      char === "n" || char === "N" ? " " : char
    )
    .trim();

/** The lines, folded ones joined with the line they continue. */
function unfold(text: string) {
  return text
    .replaceAll(/\r?\n[ \t]/gu, "")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
}

const componentOf = (line: string, edge: "BEGIN" | "END") =>
  line.toUpperCase().startsWith(`${edge}:`)
    ? line
        .slice(edge.length + 1)
        .trim()
        .toUpperCase()
    : null;

/**
 * An `.ics` file's calendars (it may hold several), or null if it isn't one.
 * Tasks and journals are left out, and so are attachments, which can be
 * megabytes of a file inside an event and which the calendar has no use for.
 */
export function readIcsFile(text: string) {
  const calendars: SourceCalendar[] = [];
  let calendar: SourceCalendar | null = null;
  // Where the component being read goes; null for one left out.
  let lines: string[] | null = null;
  let depth = 0;

  for (const line of unfold(text)) {
    const begins = componentOf(line, "BEGIN");
    const ends = componentOf(line, "END");

    if (!calendar) {
      if (begins === "VCALENDAR") {
        calendar = { name: null, frame: [], events: [] };
        calendars.push(calendar);
      }

      continue;
    }

    if (depth === 0) {
      if (ends === "VCALENDAR") {
        calendar = null;
      } else if (begins) {
        depth = 1;
        lines = null;

        if (begins === "VEVENT") {
          lines = [];
          calendar.events.push(lines);
        } else if (begins === "VTIMEZONE") {
          lines = calendar.frame;
        }

        lines?.push(line);
      } else {
        const name = /^X-WR-CALNAME[^:]*:(.*)$/iu.exec(line)?.[1];

        if (name === undefined) calendar.frame.push(line);
        else calendar.name = unescaped(name).slice(0, MAX_NAME) || null;
      }

      continue;
    }

    if (!/^ATTACH[;:]/iu.test(line)) lines?.push(line);

    if (begins) depth += 1;
    else if (ends) depth -= 1;
  }

  return calendars.length > 0 ? calendars : null;
}

/** A calendar as files the workspace takes, each with the time zones its events name. */
export function icsParts({ frame, events }: SourceCalendar) {
  const parts: string[] = [];
  let part: string[] = [];
  let length = 0;

  const file = (lines: string[]) =>
    ["BEGIN:VCALENDAR", ...frame, ...lines, "END:VCALENDAR", ""].join("\r\n");

  let count = 0;

  for (const lines of events) {
    const size = lines.join("\r\n").length + 2;

    if (count > 0 && (count === PART_EVENTS || length + size > PART_LENGTH)) {
      parts.push(file(part));
      part = [];
      length = 0;
      count = 0;
    }

    part.push(...lines);
    length += size;
    count += 1;
  }

  if (count > 0) parts.push(file(part));

  return parts;
}

/** A file with no events: asking whether a person's calendar can be imported into. */
export const EMPTY_ICS =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//OpenWorkspace//Import//EN\r\nEND:VCALENDAR\r\n";

/** What an API's events are written in. */
export const API_FRAME = ["VERSION:2.0", "PRODID:-//OpenWorkspace//Import//EN"];

const escaped = (value: string) =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/gu, "\\n");

/** "2027-04-05T09:00:00" or "2027-04-05" without its dashes and colons, to the second. */
const compact = (value: string) => value.slice(0, 19).replaceAll(/[-:]/gu, "");

/** A time as the end of its property: what follows DTSTART. */
export const timeValue = {
  /** A day: "2027-04-05". */
  day: (date: string) => `;VALUE=DATE:${compact(date.slice(0, 10))}`,
  /** An instant. */
  utc: (time: number) => `:${compact(new Date(time).toISOString())}Z`,
  /** What a clock in `zone` shows: "2027-04-05T09:00:00". */
  local: (clock: string, zone: string) =>
    `;TZID="${zone.replaceAll(/["\r\n]/gu, "")}":${compact(clock)}`,
};

export type ApiEvent = {
  uid: string;
  title: string;
  description: string;
  location: string;
  /** Ends of their properties (`timeValue`). */
  start: string;
  end: string;
  /** The occurrence of a series this one replaces. */
  replaces: string | null;
  /** RRULE, EXDATE and such, whole lines. */
  repeats: string[];
  free: boolean;
  tentative: boolean;
  /** Minutes before the start. */
  reminders: number[];
  /** When it last changed there. */
  changed: number;
};

/** An API's event as a VEVENT's lines. */
export function vevent(event: ApiEvent) {
  return [
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    ...(event.replaces === null ? [] : [`RECURRENCE-ID${event.replaces}`]),
    `DTSTART${event.start}`,
    `DTEND${event.end}`,
    ...event.repeats,
    `SUMMARY:${escaped(event.title)}`,
    ...(event.description === ""
      ? []
      : [`DESCRIPTION:${escaped(event.description)}`]),
    ...(event.location === "" ? [] : [`LOCATION:${escaped(event.location)}`]),
    `TRANSP:${event.free ? "TRANSPARENT" : "OPAQUE"}`,
    `STATUS:${event.tentative ? "TENTATIVE" : "CONFIRMED"}`,
    `LAST-MODIFIED${timeValue.utc(event.changed)}`,
    ...event.reminders.flatMap((minutes) => [
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `TRIGGER:-PT${minutes}M`,
      "END:VALARM",
    ]),
    "END:VEVENT",
  ].map((line) => line.replaceAll(/[\r\n]+/gu, " "));
}
