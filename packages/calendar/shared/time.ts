/**
 * Wall-clock times in IANA time zones, with nothing but `Intl`: Workers and
 * browsers have no `Temporal` yet. A recurring event repeats at the same
 * wall-clock time in its zone, so a daily 9:00 stays 9:00 across a DST
 * change; these turn such a time into an instant and back.
 */

/** A date and time as a clock on the wall shows it, months from 1. */
export type WallClock = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let found = formatters.get(timeZone);

  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, found);
  }

  return found;
}

/** Whether `Intl` knows the zone ("Europe/Berlin", "UTC"). */
export function isTimeZone(value: string) {
  if (value === "" || value.length > 64) return false;

  try {
    formatter(value);

    return true;
  } catch {
    return false;
  }
}

/** What a clock in `timeZone` shows at the instant `ms`. */
export function wallClock(ms: number, timeZone: string) {
  const parts: Record<string, number> = {};

  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }

  return {
    year: parts.year ?? 1970,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** The wall clock read as if it were UTC: a number to compare and do day sums on. */
export function wallClockMs(value: WallClock) {
  return Date.UTC(
    value.year,
    value.month - 1,
    value.day,
    value.hour,
    value.minute,
    value.second
  );
}

/** The wall clock of a `wallClockMs` number. */
export function fromWallClockMs(ms: number) {
  const date = new Date(ms);

  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

/** How far `timeZone` is ahead of UTC at the instant `ms`, in milliseconds. */
export function zoneOffset(ms: number, timeZone: string) {
  const whole = Math.floor(ms / 1000) * 1000;

  return wallClockMs(wallClock(whole, timeZone)) - whole;
}

/**
 * The instant a clock in `timeZone` shows `value`. A time that happens
 * twice (clocks going back) is the first one; a time that never happens
 * (clocks going forward) moves forward by the gap, as RFC 5545 §3.3.5 says:
 * 02:30 on the night clocks jump from 02:00 to 03:00 is 03:30.
 */
export function zonedToUtc(value: WallClock, timeZone: string) {
  const local = wallClockMs(value);

  // The offsets a day either side cover any change near this time.
  const before = zoneOffset(local - 86_400_000, timeZone);
  const after = zoneOffset(local + 86_400_000, timeZone);

  const candidates = [local - before, local - after].filter(
    (ms) => wallClockMs(wallClock(ms, timeZone)) === local
  );

  if (candidates.length > 0) return Math.min(...candidates);

  // In the gap: the time with the offset from before the change.
  return local - before;
}

/** How much later a clock in `toZone` shows at `to` than one in `fromZone` shows at `from`. */
export const clockDelta = (
  from: number,
  fromZone: string,
  to: number,
  toZone: string
) =>
  wallClockMs(wallClock(to, toZone)) - wallClockMs(wallClock(from, fromZone));

/**
 * The instant `ms` moved by `delta` on the clock, from `fromZone` to
 * `toZone`: 09:00 a day on is 09:00, also across a clock change.
 */
export function moveOnClock(
  ms: number,
  delta: number,
  fromZone: string,
  toZone: string
) {
  // Unmoved stays the same instant, also in an hour that happens twice.
  if (delta === 0 && fromZone === toZone) return ms;

  return zonedToUtc(
    fromWallClockMs(wallClockMs(wallClock(ms, fromZone)) + delta),
    toZone
  );
}

/** The ISO date ("2026-12-24") of a `wallClockMs` number. */
export function isoDate(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** A "YYYY-MM-DD" date as a `wallClockMs` midnight, or null if it isn't one. */
export function parseIsoDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);

  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));

  return isoDate(ms) === value ? ms : null;
}

/**
 * The instant an ISO 8601 date-time names, on the clock in `timeZone` when
 * it has no offset of its own ("2026-12-08T14:00", "2026-12-08"); null for
 * anything else.
 */
export function parseInstant(value: string, timeZone: string) {
  const text = value.trim();
  const timed = /\d{2}:\d{2}/u.test(text);

  if (/\d{2}:\d{2}.*(?:z|[+-]\d{2}(?::?\d{2})?)$/iu.test(text)) {
    const instant = Date.parse(text);

    return Number.isNaN(instant) ? null : instant;
  }

  const clock = Date.parse(timed ? `${text}Z` : text);

  return Number.isNaN(clock)
    ? null
    : zonedToUtc(fromWallClockMs(clock), timeZone);
}

export const DAY_MS = 86_400_000;
