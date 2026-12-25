import {
  DAY_MS,
  fromWallClockMs,
  wallClock,
  wallClockMs,
  zonedToUtc,
} from "./time.ts";
import type { WallClock } from "./time.ts";

/**
 * The RFC 5545 recurrence rules the calendar keeps: FREQ (daily, weekly,
 * monthly, yearly), INTERVAL, BYDAY (with an ordinal in monthly and yearly
 * rules: "2TU", "-1FR"), BYMONTHDAY, BYMONTH, BYSETPOS (the last weekday of
 * the month), COUNT and UNTIL. That covers what calendars make from their
 * menus; an import with more (BYWEEKNO, hourly rules) is reported, never
 * repeated wrongly.
 */

export const frequencies = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const;

export type Frequency = (typeof frequencies)[number];

export const weekdays = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export type Weekday = (typeof weekdays)[number];

/** A weekday's place in `weekdays` (Monday 0), or -1 for anything else. */
const weekdayIndex = new Map<string, number>(
  weekdays.map((day, index) => [day, index])
);

export const indexOfWeekday = (value: string | undefined) =>
  weekdayIndex.get(value ?? "") ?? -1;

export type RecurrenceRule = {
  readonly freq: Frequency;
  readonly interval: number;
  /** "MO", or with an ordinal in a monthly or yearly rule: "2TU", "-1FR". */
  readonly byDay: readonly string[];
  readonly byMonthDay: readonly number[];
  readonly byMonth: readonly number[];
  /** Which of a period's days it keeps: 1 the first, -1 the last; empty for all. */
  readonly bySetPos: readonly number[];
  readonly count: number | null;
  /** The last instant an occurrence may start, as ms. */
  readonly until: number | null;
  /** The day weeks start on, Monday 0 (WKST): which weeks "every other week" are; 0 where it doesn't matter. */
  readonly weekStart: number;
};

const BY_DAY = /^([+-]?(?:[1-9]|[1-4]\d|5[0-3]))?(MO|TU|WE|TH|FR|SA|SU)$/u;

/** The largest COUNT a rule may have. */
export const MAX_OCCURRENCES = 5000;

function integers(raw: string, max: number, negative: boolean) {
  const values = raw.split(",").map(Number);

  return values.every(
    (value) =>
      Number.isInteger(value) &&
      value !== 0 &&
      Math.abs(value) <= max &&
      (negative || value > 0)
  )
    ? values
    : null;
}

/** "20261224T090000Z", "20261224T090000" (read as UTC) or "20261224" (its end of day), as ms. */
function parseUntil(raw: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/u.exec(
    raw
  );

  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;

  if (h === undefined) {
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), 23, 59, 59);
  }

  return Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s)
  );
}

/**
 * The rule an RRULE value spells ("FREQ=WEEKLY;BYDAY=MO,WE"), or why it
 * isn't one the calendar keeps.
 */
export function parseRule(
  value: string
  // oxlint-disable-next-line landmines/no-explicit-return-types -- a discriminated result: inferred, its two shapes merge and `"error" in` no longer tells them apart
): { readonly rule: RecurrenceRule } | { readonly error: string } {
  const parts = new Map<string, string>();

  for (const part of value
    .trim()
    .replace(/^RRULE:/iu, "")
    .split(";")) {
    if (part === "") continue;
    const at = part.indexOf("=");

    if (at <= 0) return { error: `“${part}” isn't a rule part` };
    parts.set(
      part.slice(0, at).toUpperCase(),
      part.slice(at + 1).toUpperCase()
    );
  }

  const freqText = parts.get("FREQ") ?? "";
  const freq = frequencies.find((item) => item === freqText);

  if (freq === undefined) {
    return {
      error:
        freqText === ""
          ? "The rule has no FREQ"
          : `FREQ=${freqText} isn't supported`,
    };
  }

  let interval = 1;
  let byDay: string[] = [];
  let byMonthDay: number[] = [];
  let byMonth: number[] = [];
  let bySetPos: number[] = [];
  let count: number | null = null;
  let until: number | null = null;
  let weekStart = 0;

  for (const [key, raw] of parts) {
    switch (key) {
      case "FREQ": {
        break;
      }

      case "WKST": {
        weekStart = indexOfWeekday(raw);

        if (weekStart === -1) return { error: "WKST isn't a weekday" };

        break;
      }

      case "INTERVAL": {
        interval = Number(raw);

        if (!Number.isInteger(interval) || interval < 1 || interval > 999) {
          return { error: "INTERVAL must be from 1 to 999" };
        }

        break;
      }

      case "COUNT": {
        count = Number(raw);

        if (!Number.isInteger(count) || count < 1 || count > MAX_OCCURRENCES) {
          return { error: `COUNT must be from 1 to ${MAX_OCCURRENCES}` };
        }

        break;
      }

      case "UNTIL": {
        until = parseUntil(raw);

        if (until === null) return { error: "UNTIL isn't a date" };

        break;
      }

      case "BYDAY": {
        byDay = raw.split(",");

        if (!byDay.every((day) => BY_DAY.test(day))) {
          return { error: "BYDAY isn't a list of weekdays" };
        }

        if (
          (freq === "DAILY" || freq === "WEEKLY") &&
          byDay.some((day) => !weekdayIndex.has(day))
        ) {
          return {
            error: "A weekday with a number needs a monthly or yearly rule",
          };
        }

        break;
      }

      case "BYMONTHDAY": {
        const days = integers(raw, 31, true);

        if (!days) return { error: "BYMONTHDAY isn't a list of days" };
        byMonthDay = days;

        break;
      }

      case "BYMONTH": {
        const months = integers(raw, 12, false);

        if (!months) return { error: "BYMONTH isn't a list of months" };
        byMonth = months;

        break;
      }

      case "BYSETPOS": {
        const places = integers(raw, 366, true);

        if (!places) return { error: "BYSETPOS isn't a list of places" };
        bySetPos = places;

        break;
      }

      default: {
        return { error: `${key} isn't supported` };
      }
    }
  }

  if (count !== null && until !== null) {
    return { error: "A rule can't have both COUNT and UNTIL" };
  }

  return {
    rule: {
      freq,
      interval,
      byDay,
      byMonthDay,
      byMonth,
      bySetPos,
      count,
      until,
      // Kept only where it changes the dates, so one rule has one spelling.
      weekStart:
        freq === "WEEKLY" && interval > 1 && byDay.length > 1 ? weekStart : 0,
    },
  };
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** "20261224T090000Z": an instant as iCalendar writes it in UTC. */
export function icsUtc(ms: number) {
  const date = fromWallClockMs(ms);

  return `${pad(date.year, 4)}${pad(date.month)}${pad(date.day)}T${pad(date.hour)}${pad(date.minute)}${pad(date.second)}Z`;
}

/** The rule as an RRULE value, its parts in the order calendars write them. */
export function formatRule(rule: RecurrenceRule) {
  return [
    `FREQ=${rule.freq}`,
    rule.interval > 1 ? `INTERVAL=${rule.interval}` : null,
    rule.byDay.length > 0 ? `BYDAY=${rule.byDay.join(",")}` : null,
    rule.byMonthDay.length > 0
      ? `BYMONTHDAY=${rule.byMonthDay.join(",")}`
      : null,
    rule.byMonth.length > 0 ? `BYMONTH=${rule.byMonth.join(",")}` : null,
    rule.bySetPos.length > 0 ? `BYSETPOS=${rule.bySetPos.join(",")}` : null,
    rule.count === null ? null : `COUNT=${rule.count}`,
    rule.until === null ? null : `UNTIL=${icsUtc(rule.until)}`,
    rule.weekStart === 0 ? null : `WKST=${weekdays[rule.weekStart]}`,
  ]
    .filter((part) => part !== null)
    .join(";");
}

/** Monday 0 … Sunday 6, of a `wallClockMs` day. */
export const weekdayOf = (dayMs: number) =>
  (new Date(dayMs).getUTCDay() + 6) % 7;

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The days of a month a BYDAY entry names: "MO" every Monday, "2TU" the second Tuesday, "-1FR" the last Friday. */
export function monthDaysOf(year: number, month: number, entry: string) {
  const match = BY_DAY.exec(entry);

  if (!match) return [];
  const weekday = indexOfWeekday(match[2]);
  const length = daysInMonth(year, month);
  const days: number[] = [];

  for (let day = 1; day <= length; day += 1) {
    if (weekdayOf(Date.UTC(year, month - 1, day)) === weekday) days.push(day);
  }

  if (match[1] === undefined) return days;
  const nth = Number(match[1]);
  const picked = nth > 0 ? days[nth - 1] : days[days.length + nth];

  return picked === undefined ? [] : [picked];
}

/** The days of a year a BYDAY entry names in a yearly rule without BYMONTH: "20MO" the twentieth Monday of the year. */
function yearDaysOf(year: number, entry: string) {
  const match = BY_DAY.exec(entry);

  if (!match) return [];
  const weekday = indexOfWeekday(match[2]);
  const days: number[] = [];

  for (
    let ms = Date.UTC(year, 0, 1);
    ms < Date.UTC(year + 1, 0, 1);
    ms += DAY_MS
  ) {
    if (weekdayOf(ms) === weekday) days.push(ms);
  }

  if (match[1] === undefined) return days;
  const nth = Number(match[1]);
  const picked = nth > 0 ? days[nth - 1] : days[days.length + nth];

  return picked === undefined ? [] : [picked];
}

/** BYMONTHDAY's days in a month: 31 only in months that have it, -1 the last day. */
function monthDays(year: number, month: number, byMonthDay: readonly number[]) {
  const length = daysInMonth(year, month);

  return byMonthDay.flatMap((day) => {
    const date = day > 0 ? day : length + day + 1;

    return date >= 1 && date <= length ? [date] : [];
  });
}

/** The entry of a month's day in place of `entry`: the 2nd Wednesday for the 2nd Tuesday, counted from the end if it was. */
function nthDayLike(entry: string, to: WallClock) {
  const day = weekdays[weekdayOf(Date.UTC(to.year, to.month - 1, to.day))];
  const fromEnd = daysInMonth(to.year, to.month) - to.day;
  const nth = Math.ceil(to.day / 7);

  return entry.startsWith("-") || nth === 5
    ? `-${Math.floor(fromEnd / 7) + 1}${day}`
    : `${nth}${day}`;
}

/**
 * The rule of a series whose start moves from one day to another: the one
 * day it names, when it's the start's, moves along (every Tuesday is every
 * Wednesday, the 15th the 16th). A rule of several days, as Monday to
 * Friday, stays as it is.
 */
export function shiftRule(
  rule: RecurrenceRule,
  from: WallClock,
  to: WallClock
) {
  if (from.year === to.year && from.month === to.month && from.day === to.day) {
    return rule;
  }

  const oldDay =
    weekdays[weekdayOf(Date.UTC(from.year, from.month - 1, from.day))];

  const newDay = weekdays[weekdayOf(Date.UTC(to.year, to.month - 1, to.day))];
  const [entry, ...others] = rule.byDay;
  const [monthDay, ...otherDays] = rule.byMonthDay;
  const [month, ...otherMonths] = rule.byMonth;
  let { byDay, byMonthDay, byMonth } = rule;

  if (entry !== undefined && others.length === 0) {
    if (entry === oldDay) {
      byDay = [newDay ?? entry];
    } else if (
      // "20MO" counts in the year without a month: left as it is.
      (rule.freq === "MONTHLY" || rule.byMonth.length > 0) &&
      monthDaysOf(from.year, from.month, entry).includes(from.day)
    ) {
      byDay = [nthDayLike(entry, to)];
    }
  }

  if (monthDay !== undefined && otherDays.length === 0) {
    const [named] = monthDays(from.year, from.month, [monthDay]);

    if (named === from.day) {
      byMonthDay = [
        monthDay > 0 ? to.day : to.day - daysInMonth(to.year, to.month) - 1,
      ];
    }
  }

  if (month === from.month && otherMonths.length === 0) byMonth = [to.month];

  return { ...rule, byDay, byMonthDay, byMonth };
}

/** The days (as `wallClockMs` midnights) one period of the rule holds, sorted. */
function periodDays(
  rule: RecurrenceRule,
  start: WallClock,
  periodStart: number
) {
  const days = everyDay(rule, start, periodStart);

  if (rule.bySetPos.length === 0) return days;

  const kept = new Set(
    rule.bySetPos.map((place) => days.at(place > 0 ? place - 1 : place))
  );

  return days.filter((day) => kept.has(day));
}

/** `periodDays` before BYSETPOS picks of them. */
function everyDay(rule: RecurrenceRule, start: WallClock, periodStart: number) {
  const first = fromWallClockMs(periodStart);

  switch (rule.freq) {
    case "DAILY": {
      const okMonth =
        rule.byMonth.length === 0 || rule.byMonth.includes(first.month);

      const okDay =
        rule.byDay.length === 0 ||
        rule.byDay.includes(weekdays[weekdayOf(periodStart)] ?? "");

      const okMonthDay =
        rule.byMonthDay.length === 0 ||
        monthDays(first.year, first.month, rule.byMonthDay).includes(first.day);

      return okMonth && okDay && okMonthDay ? [periodStart] : [];
    }

    case "WEEKLY": {
      const days =
        rule.byDay.length === 0
          ? [
              weekdays[
                weekdayOf(
                  wallClockMs({ ...start, hour: 0, minute: 0, second: 0 })
                )
              ] ?? "MO",
            ]
          : rule.byDay;

      return days
        .flatMap((day) => {
          const ms =
            periodStart +
            ((indexOfWeekday(day) - rule.weekStart + 7) % 7) * DAY_MS;

          return rule.byMonth.length === 0 ||
            rule.byMonth.includes(fromWallClockMs(ms).month)
            ? [ms]
            : [];
        })
        .sort((a, b) => a - b);
    }

    case "MONTHLY": {
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(first.month)) {
        return [];
      }

      return monthPeriod(rule, start, first.year, first.month);
    }

    case "YEARLY": {
      const months =
        rule.byMonth.length > 0
          ? rule.byMonth
          : rule.byDay.length > 0 && rule.byMonthDay.length === 0
            ? []
            : [start.month];

      if (months.length === 0) {
        // Weekdays of the whole year ("20MO", every "MO").
        return [
          ...new Set(
            rule.byDay.flatMap((entry) => yearDaysOf(first.year, entry))
          ),
        ].sort((a, b) => a - b);
      }

      return months
        .flatMap((month) => monthPeriod(rule, start, first.year, month))
        .sort((a, b) => a - b);
    }

    default: {
      return unknownFrequency(rule.freq);
    }
  }
}

/** A frequency the switch above doesn't know: none, as `Frequency` is checked. */
const unknownFrequency = (freq: never) => {
  throw new Error(`Unknown frequency ${String(freq)}`);
};

function monthPeriod(
  rule: RecurrenceRule,
  start: WallClock,
  year: number,
  month: number
) {
  let days: number[];

  if (rule.byMonthDay.length > 0) {
    days = monthDays(year, month, rule.byMonthDay);

    if (rule.byDay.length > 0) {
      const allowed = new Set(
        rule.byDay.flatMap((entry) => monthDaysOf(year, month, entry))
      );

      days = days.filter((day) => allowed.has(day));
    }
  } else if (rule.byDay.length > 0) {
    days = rule.byDay.flatMap((entry) => monthDaysOf(year, month, entry));
  } else {
    // The start's day; a month without it (the 31st) has no occurrence.
    days = start.day <= daysInMonth(year, month) ? [start.day] : [];
  }

  return [...new Set(days)]
    .sort((a, b) => a - b)
    .map((day) => Date.UTC(year, month - 1, day));
}

/** Where period `n` of the rule starts, as a `wallClockMs` midnight. */
function periodStartOf(rule: RecurrenceRule, start: WallClock, n: number) {
  const step = n * rule.interval;

  switch (rule.freq) {
    case "DAILY": {
      return Date.UTC(start.year, start.month - 1, start.day + step);
    }

    case "WEEKLY": {
      const day = Date.UTC(start.year, start.month - 1, start.day);

      const into = (weekdayOf(day) - rule.weekStart + 7) % 7;

      return day - into * DAY_MS + step * 7 * DAY_MS;
    }

    case "MONTHLY": {
      return Date.UTC(start.year, start.month - 1 + step, 1);
    }

    case "YEARLY": {
      return Date.UTC(start.year + step, 0, 1);
    }

    default: {
      return unknownFrequency(rule.freq);
    }
  }
}

export type Recurring = {
  /** The first occurrence's start, as ms. */
  readonly start: number;
  /** The zone whose wall clock it repeats in; "UTC" for all-day events. */
  readonly timeZone: string;
  readonly rule: RecurrenceRule;
};

/**
 * The starts of a recurring event's occurrences before `to`, in order, from
 * its first start (DTSTART counts as the first occurrence, as calendars
 * treat it, even if the rule wouldn't make it). Each is the start's wall
 * clock time on its day, in the event's zone.
 *
 * @yields {number} Each occurrence's start, as ms.
 */
export function* occurrenceStarts(
  event: Recurring,
  to: number,
  from = Number.NEGATIVE_INFINITY
) {
  if (event.start >= to) return;

  const { rule, timeZone } = event;
  const start = wallClock(event.start, timeZone);
  const time = { hour: start.hour, minute: start.minute, second: start.second };
  const startDay = Date.UTC(start.year, start.month - 1, start.day);

  // COUNT caps a rule; one without it runs until UNTIL or `to`.
  const limit = rule.count ?? Number.POSITIVE_INFINITY;
  let made = 0;
  let emptyPeriods = 0;

  if (rule.count !== null || rule.until === null || event.start <= rule.until) {
    made += 1;
    yield event.start;
  }

  // Without COUNT, nothing before `from` matters: start a period or so
  // before it, not at DTSTART years back.
  const first =
    rule.count === null && from > event.start
      ? firstPeriodNear(rule, start, wallClock(from, timeZone))
      : 0;

  for (let n = first; made < limit; n += 1) {
    const days = periodDays(rule, start, periodStartOf(rule, start, n)).filter(
      (day) => day > startDay
    );

    // A rule that can't match (BYMONTHDAY=31;BYMONTH=2) stops after a while.
    emptyPeriods = days.length === 0 ? emptyPeriods + 1 : 0;

    if (emptyPeriods > 1000) return;

    for (const day of days) {
      const at = zonedToUtc({ ...fromWallClockMs(day), ...time }, timeZone);

      if (rule.until !== null && at > rule.until) return;

      if (at >= to) return;
      made += 1;
      yield at;

      if (made >= limit) return;
    }
  }
}

/** The period (as `periodStartOf` counts them) a little before the wall clock `near`. */
function firstPeriodNear(
  rule: RecurrenceRule,
  start: WallClock,
  near: WallClock
) {
  const startDay = Date.UTC(start.year, start.month - 1, start.day);
  const nearDay = Date.UTC(near.year, near.month - 1, near.day);
  const days = (nearDay - startDay) / DAY_MS;
  const months = (near.year - start.year) * 12 + near.month - start.month;

  const periods =
    rule.freq === "DAILY"
      ? days
      : rule.freq === "WEEKLY"
        ? days / 7
        : rule.freq === "MONTHLY"
          ? months
          : near.year - start.year;

  // Two periods early: a period's days reach before its start (a week's from its Monday).
  return Math.max(0, Math.floor(periods / rule.interval) - 2);
}

/** The starts of the occurrences with `from <= start < to`. */
export function startsBetween(event: Recurring, from: number, to: number) {
  const found: number[] = [];

  for (const start of occurrenceStarts(event, to, from)) {
    if (start >= from) found.push(start);
  }

  return found;
}

/** The last instant the rule makes an occurrence, or null when it never ends. */
export function lastStart(event: Recurring) {
  const { count, until } = event.rule;

  if (count === null && until === null) return null;

  // COUNT is capped; UNTIL may be thousands of years off, so it's looked
  // for from there back, further each time, not from the start on.
  let reach = 40 * DAY_MS;
  let from = until === null ? event.start : until - reach;

  while (from > event.start) {
    const last = startsBetween(event, from, Number.MAX_SAFE_INTEGER).at(-1);

    if (last !== undefined) return last;
    reach *= 10;
    from = (until ?? event.start) - reach;
  }

  return (
    startsBetween(event, event.start, Number.MAX_SAFE_INTEGER).at(-1) ??
    event.start
  );
}
