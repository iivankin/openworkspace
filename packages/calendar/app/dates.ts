/**
 * The calendar screen's dates. It lays everything out on "wall" numbers:
 * what a clock in the person's zone shows, read as if it were UTC
 * (`wallClockMs`), so a day is always 24 hours long on screen and day sums
 * are plain arithmetic. An all-day event's times are such numbers already
 * (midnights UTC of its days); a timed one's are turned into them.
 */
import type { Occurrence } from "../shared/api";
import {
  DAY_MS,
  fromWallClockMs,
  isoDate,
  parseIsoDate,
  wallClock,
  wallClockMs,
  zonedToUtc,
} from "../shared/time";

export const views = ["day", "week", "month", "agenda"] as const;

export type CalendarView = (typeof views)[number];

export type WeekStart = "monday" | "sunday";

/** How many days Agenda lists from its date. */
export const AGENDA_DAYS = 30;

export const HOUR_PX = 56;

/** The wall number of an instant in `timeZone`. */
export const toWall = (ms: number, timeZone: string) =>
  wallClockMs(wallClock(ms, timeZone));

/** The instant a wall number stands for in `timeZone`. */
export const fromWall = (wall: number, timeZone: string) =>
  zonedToUtc(fromWallClockMs(wall), timeZone);

export const dayOf = (wall: number) => Math.floor(wall / DAY_MS) * DAY_MS;

/** Today's midnight, as a wall number. */
export const todayWall = (now: number, timeZone: string) =>
  dayOf(toWall(now, timeZone));

/** Monday 0 … Sunday 6. */
export const weekdayOf = (day: number) => (new Date(day).getUTCDay() + 6) % 7;

export function startOfWeek(day: number, weekStart: WeekStart) {
  const offset =
    weekStart === "monday" ? weekdayOf(day) : new Date(day).getUTCDay();

  return day - offset * DAY_MS;
}

/** The URL's `?date=`, else today. */
export const dayFromSearch = (value: string | null, today: number) =>
  (value === null ? null : parseIsoDate(value)) ?? today;

export const isoDay = isoDate;

export function addMonths(day: number, months: number) {
  const date = new Date(day);

  const target = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)
  );

  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();

  return Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    Math.min(date.getUTCDate(), last)
  );
}

/** The days a view shows for `day`: one, a week, the month's weeks, or Agenda's. */
export function daysOf(view: CalendarView, day: number, weekStart: WeekStart) {
  const count = (start: number, length: number) =>
    Array.from({ length }, (_, index) => start + index * DAY_MS);

  switch (view) {
    case "day": {
      return count(day, 1);
    }

    case "week": {
      return count(startOfWeek(day, weekStart), 7);
    }

    case "month": {
      const date = new Date(day);
      const first = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
      const start = startOfWeek(first, weekStart);
      const next = addMonths(first, 1);
      const weeks = Math.ceil((next - start) / (7 * DAY_MS));

      return count(start, weeks * 7);
    }

    case "agenda": {
      return count(day, AGENDA_DAYS);
    }

    default: {
      return view satisfies never;
    }
  }
}

/** Where Previous and Next go from `day`. */
export function step(view: CalendarView, day: number, by: 1 | -1) {
  switch (view) {
    case "day": {
      return day + by * DAY_MS;
    }

    case "week": {
      return day + by * 7 * DAY_MS;
    }

    case "month": {
      return addMonths(day, by);
    }

    case "agenda": {
      return day + by * AGENDA_DAYS * DAY_MS;
    }

    default: {
      return view satisfies never;
    }
  }
}

/** An occurrence's start and end as wall numbers. */
export function wallOf(occurrence: Occurrence, timeZone: string) {
  return occurrence.allDay
    ? { start: occurrence.start, end: occurrence.end }
    : {
        start: toWall(occurrence.start, timeZone),
        end: toWall(occurrence.end, timeZone),
      };
}

/** The instants to read for a run of days, a day wider each side for zones far from UTC. */
export function rangeOf(days: readonly number[], timeZone: string) {
  const first = days[0] ?? 0;
  const last = (days.at(-1) ?? first) + DAY_MS;

  return {
    from: Math.max(0, fromWall(first, timeZone) - DAY_MS),
    to: fromWall(last, timeZone) + DAY_MS,
  };
}

/** Whether an occurrence (wall numbers) shows on `day`. */
export const onDay = (wall: { start: number; end: number }, day: number) =>
  wall.start < day + DAY_MS && (wall.end > day || wall.start === day);

/** For an event in a list of `day` that doesn't start on it, or takes all of it: "All day", or until when; else null. */
export function carriedText(
  { allDay }: Pick<Occurrence, "allDay">,
  wall: { start: number; end: number },
  day: number
) {
  if (allDay || (wall.start < day && wall.end >= day + DAY_MS)) {
    return "All day";
  }

  return wall.start < day ? `Until ${formatTime(wall.end)}` : null;
}

/** An event's time in a list of `day`: "3:00 – 4:00 PM", and for one that goes on for days, "From 3:00 PM". */
export const timesOn = (
  occurrence: Pick<Occurrence, "allDay">,
  wall: { start: number; end: number },
  day: number
) =>
  carriedText(occurrence, wall, day) ??
  (wall.end - wall.start >= DAY_MS
    ? `From ${formatTime(wall.start)}`
    : formatTimes(wall));

/** Whether it goes in a day's all-day row: all-day, or across midnight. */
export const inAllDayRow = (
  occurrence: Occurrence,
  wall: { start: number; end: number }
) => occurrence.allDay || dayOf(wall.start) !== dayOf(wall.end - 1);

/**
 * What's on now, or else what starts next: the events the screen fills in.
 * Only ones the person goes to, by the clock.
 */
export function upNext(
  occurrences: readonly Occurrence[],
  now: number,
  timeZone: string
) {
  const coming = occurrences.filter(
    (occurrence) =>
      occurrence.end > now &&
      occurrence.status !== "cancelled" &&
      (occurrence.answer === null || occurrence.answer === "ACCEPTED") &&
      !inAllDayRow(occurrence, wallOf(occurrence, timeZone))
  );

  const first = Math.max(now, Math.min(...coming.map(({ start }) => start)));

  return new Set(
    coming.flatMap(({ start, key }) => (start <= first ? [key] : []))
  );
}

export type Placed<T> = {
  readonly item: T;
  readonly top: number;
  readonly height: number;
  /** Its column among the events it overlaps, and how many there are. */
  readonly column: number;
  readonly columns: number;
};

/**
 * A day's timed events side by side where they overlap: each takes the
 * first free column of its cluster, and the cluster shares the width.
 */
export function placeDay<T>(
  items: readonly {
    readonly item: T;
    readonly start: number;
    readonly end: number;
  }[],
  day: number
) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const placed: Placed<T>[] = [];
  let cluster: { item: T; start: number; end: number; column: number }[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    const columns = Math.max(1, ...cluster.map((entry) => entry.column + 1));

    for (const entry of cluster) {
      const start = Math.max(entry.start, day);

      // At least 20 minutes tall, so a short event stays readable.
      const end = Math.max(
        Math.min(entry.end, day + DAY_MS),
        start + 20 * 60_000
      );

      placed.push({
        item: entry.item,
        top: ((start - day) / 3_600_000) * HOUR_PX,
        height: ((end - start) / 3_600_000) * HOUR_PX,
        column: entry.column,
        columns,
      });
    }

    cluster = [];
  };

  for (const entry of sorted) {
    const visibleEnd = Math.max(entry.end, entry.start + 20 * 60_000);

    if (entry.start >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }

    const taken = new Set(
      cluster
        .filter(
          (other) =>
            Math.max(other.end, other.start + 20 * 60_000) > entry.start
        )
        .map((other) => other.column)
    );

    let column = 0;

    while (taken.has(column)) column += 1;
    cluster.push({ ...entry, column });
    clusterEnd = Math.max(clusterEnd, visibleEnd);
  }

  flush();

  return placed;
}

/** "2026-12-24T09:00", as the date and time field spells a wall number. */
export const localValue = (wall: number) =>
  new Date(wall).toISOString().slice(0, 16);

/** A date and time field's value as a wall number, or null for none. */
export function parseLocal(value: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/u.exec(value);

  if (!match) return null;
  const day = parseIsoDate(match[1] ?? "");

  return day === null
    ? null
    : day + Number(match[2]) * 3_600_000 + Number(match[3]) * 60_000;
}

// Wall numbers are UTC readings: every format below is in UTC.
const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined, { timeZone: "UTC", ...options });

const timeFormat = format({ hour: "numeric", minute: "2-digit" });
const hourFormat = format({ hour: "numeric" });
const weekdayFormat = format({ weekday: "short" });
const longWeekdayFormat = format({ weekday: "long" });
const monthDayFormat = format({ month: "long", day: "numeric" });

const longDayFormat = format({
  weekday: "long",
  month: "long",
  day: "numeric",
});

const shortDayFormat = format({
  weekday: "short",
  month: "short",
  day: "numeric",
});

const monthFormat = format({ month: "long", year: "numeric" });

const daysFormat = format({ month: "short", day: "numeric", year: "numeric" });

export const formatTime = (wall: number) => timeFormat.format(wall);

const twelveHours = timeFormat.resolvedOptions().hour12 === true;

/** A start where there's little room: "11 AM", "2:30 PM"; "11:00" where the day has 24 hours. */
export const formatStart = (wall: number) =>
  twelveHours && wall % 3_600_000 === 0
    ? hourFormat.format(wall)
    : timeFormat.format(wall);

/** The clock beside the hours, which say AM and PM: "11:24". */
export const formatClock = (wall: number) =>
  timeFormat
    .formatToParts(wall)
    .map(({ type, value }) => (type === "dayPeriod" ? "" : value))
    .join("")
    .trim();

/** "3:00 – 4:00 PM"; past midnight too, where a range would add both dates. */
export const formatTimes = (wall: { start: number; end: number }) =>
  dayOf(wall.start) === dayOf(wall.end)
    ? timeFormat.formatRange(wall.start, wall.end)
    : `${formatTime(wall.start)} – ${formatTime(wall.end)}`;

export const formatHour = (hour: number) => hourFormat.format(hour * 3_600_000);
export const formatWeekday = (day: number) => weekdayFormat.format(day);
export const formatLongDay = (day: number) => longDayFormat.format(day);
export const formatShortDay = (day: number) => shortDayFormat.format(day);

/** Agenda's day: "Today" and "Wed, Dec 23", else "Friday" and "December 25". */
export function dayNames(day: number, today: number) {
  if (day === today || day === today + DAY_MS) {
    return {
      name: day === today ? "Today" : "Tomorrow",
      date: shortDayFormat.format(day),
    };
  }

  return {
    name: longWeekdayFormat.format(day),
    date: monthDayFormat.format(day),
  };
}

/** The header's title: "December 2026", "Dec 7 – 13, 2026", "Thursday, December 24". */
export function titleOf(
  view: CalendarView,
  days: readonly number[],
  day: number
) {
  const first = days[0] ?? day;
  const last = days.at(-1) ?? first;

  switch (view) {
    case "day": {
      return longDayFormat.format(day);
    }

    case "month": {
      return monthFormat.format(day);
    }

    case "week":
    case "agenda": {
      return daysFormat.formatRange(first, last);
    }

    default: {
      return view satisfies never;
    }
  }
}

/** "9:00 – 9:30", "All day", or with the days for something longer. */
export function whenText(
  wall: { start: number; end: number },
  allDay: boolean
) {
  if (allDay) {
    const days = Math.round((wall.end - wall.start) / DAY_MS);

    return days <= 1
      ? `${longDayFormat.format(wall.start)}, all day`
      : `${shortDayFormat.format(wall.start)} – ${shortDayFormat.format(wall.end - DAY_MS)}`;
  }

  if (dayOf(wall.start) === dayOf(wall.end - 1)) {
    return `${longDayFormat.format(wall.start)}, ${formatTime(wall.start)} – ${formatTime(wall.end)}`;
  }

  return `${shortDayFormat.format(wall.start)} ${formatTime(wall.start)} – ${shortDayFormat.format(wall.end)} ${formatTime(wall.end)}`;
}

/** "15 min", "1 h", "1 h 30 min". */
export function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  if (hours === 0) return `${rest} min`;

  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "10 minutes before", "1 day before", for a reminder; "On the day at 9:00 AM" for one after an all-day event's midnight. */
export function reminderText(minutes: number) {
  if (minutes < 0) return `On the day at ${formatTime(-minutes * 60_000)}`;

  if (minutes === 0) return "At the start";

  if (minutes % 1440 === 0) {
    const days = minutes / 1440;

    return days === 1 ? "1 day before" : `${days} days before`;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;

    return hours === 1 ? "1 hour before" : `${hours} hours before`;
  }

  return `${minutes} minutes before`;
}
