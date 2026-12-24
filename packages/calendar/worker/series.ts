import {
  formatRule,
  lastStart,
  parseRule,
  shiftRule,
  startsBetween,
} from "../shared/recurrence.ts";
import {
  clockDelta,
  DAY_MS,
  fromWallClockMs,
  moveOnClock,
  wallClock,
  wallClockMs,
  zonedToUtc,
} from "../shared/time.ts";
import type { EventRow } from "./schema.ts";

/**
 * An event as the calendar keeps it: all its rows, the event's own (a
 * series' master, with recurrenceId 0) and one for each occurrence that
 * differs from it. Every change of an event is a function here, from its
 * rows to its rows after, with nothing left for whoever calls it to
 * remember: write.ts saves what differs and notices.ts says whom it
 * concerns, both from the two sets of rows alone.
 */
export type Rows = readonly EventRow[];

/** An event before and after a change: no rows before one that's made, none after one that's deleted. */
export type Change = { readonly before: Rows; readonly after: Rows };

export const masterOf = (rows: Rows) =>
  rows.find((row) => row.recurrenceId === 0);

/** What a series is checked and expanded with. */
export function recurring(
  event: Pick<EventRow, "startAt" | "timeZone" | "allDay">,
  rrule: string
) {
  const parsed = parseRule(rrule);

  if ("error" in parsed) return null;

  return {
    start: event.startAt,
    timeZone: event.timeZone,
    rule: parsed.rule,
  };
}

/** When a series' last occurrence ends; null when it never does. */
export function lastEnd(
  event: Pick<EventRow, "startAt" | "endAt" | "timeZone" | "allDay" | "rrule">
) {
  if (!event.rrule) return event.endAt;
  const series = recurring(event, event.rrule);

  if (!series) return event.endAt;
  const last = lastStart(series);

  return last === null ? null : last + (event.endAt - event.startAt);
}

/** Whether an event (all of a series) is over: that it's off is news to no one. */
export function isOver(event: Parameters<typeof lastEnd>[0]) {
  const end = lastEnd(event);

  return end !== null && end <= Date.now();
}

/** Whether `occurrence` is one of the series' starts, as the calendar shows them. */
export function holds(master: EventRow, occurrence: number) {
  if (master.exdates.includes(occurrence) || master.rrule === null) {
    return false;
  }

  const series = recurring(master, master.rrule);

  return (
    series !== null &&
    startsBetween(series, occurrence, occurrence + 1).includes(occurrence)
  );
}

/** Where an occurrence is on the calendar: its own row's time once changed. */
export type Shown = {
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  readonly timeZone: string;
};

/** The day a time falls on, on its event's clock, as that clock's midnight. */
const clockDay = (clockMs: number) => Math.floor(clockMs / DAY_MS) * DAY_MS;

/**
 * A change made on `shown`, carried to the series: it moves by as much as
 * the occurrence did on the clock (they may be on two sides of a clock
 * change). Made all-day or timed, it's at the time it was given, and only
 * its day moves along. It lasts as long as it was given, or, when that
 * wasn't changed, as long as it did.
 */
export function seriesTimes(
  master: Pick<EventRow, "startAt" | "endAt" | "allDay" | "timeZone">,
  shown: Shown,
  change: Shown,
  from: number = master.startAt
) {
  const before = master.timeZone;
  const after = change.timeZone;

  const alike =
    shown.allDay === master.allDay && change.allDay === master.allDay;

  const clock = (ms: number, zone: string) => wallClockMs(wallClock(ms, zone));

  const start = alike
    ? moveOnClock(
        from,
        clockDelta(shown.start, before, change.start, after),
        before,
        after
      )
    : zonedToUtc(
        fromWallClockMs(
          clockDay(clock(from, before)) -
            clockDay(clock(shown.start, shown.timeZone)) +
            clock(change.start, after)
        ),
        after
      );

  const length = change.end - change.start;

  return {
    start,
    end:
      start +
      (alike && length === shown.end - shown.start
        ? master.endAt - master.startAt
        : length),
  };
}

/** A series' rule ended with the occurrence before `occurrence`: the "this and following" split. */
export function endedBefore(
  row: Pick<EventRow, "startAt" | "timeZone" | "allDay">,
  rrule: string,
  occurrence: number
) {
  const series = recurring(row, rrule);

  if (!series) return rrule;
  const last = startsBetween(series, row.startAt, occurrence).at(-1);

  return formatRule({
    ...series.rule,
    count: null,
    until: last ?? occurrence - 1000,
  });
}

/**
 * A series' rule for its occurrences from `occurrence` on: with COUNT,
 * what's left of it, so splitting "this and following" off keeps the
 * number of meetings; without, the rule as it is.
 */
export function restOfRule(
  row: Pick<EventRow, "startAt" | "timeZone" | "allDay">,
  rrule: string,
  occurrence: number
) {
  const series = recurring(row, rrule);

  if (series?.rule.count == null) return rrule;
  const before = startsBetween(series, row.startAt, occurrence).length;

  return formatRule({
    ...series.rule,
    count: Math.max(1, series.rule.count - before),
  });
}

/** A rule's days, whenever it ends. */
function daysOf(rrule: string | null) {
  const parsed = rrule === null ? null : parseRule(rrule);

  return parsed === null || "error" in parsed
    ? rrule
    : formatRule({ ...parsed.rule, count: null, until: null });
}

/**
 * Whether a series that starts when it did is on other days, or on another
 * zone's clock, where it's elsewhere after the next clock change. One that
 * only ends sooner or later is on the same.
 */
export const otherDays = (
  was: Pick<EventRow, "rrule" | "timeZone">,
  now: Pick<EventRow, "rrule" | "timeZone">
) =>
  daysOf(was.rrule) !== daysOf(now.rrule) ||
  (now.rrule !== null && was.timeZone !== now.timeZone);

/**
 * A series' rule and exceptions once it starts at `to` instead of `from`
 * (its first start, or the occurrence it goes on from). `wanted` is the rule
 * asked for: the one it has moves along (the day it names, its UNTIL); a
 * new one is taken as it is. `rest` is what's left of the rule from `from`
 * on, when that differs. What it leaves out stays left out, and `moved`
 * says whether its changed occurrences no longer match.
 */
function carried(
  row: EventRow,
  to: Pick<EventRow, "startAt" | "allDay" | "timeZone">,
  wanted: string | null,
  from: number = row.startAt,
  rest: string | null = wanted
) {
  const before = row.timeZone;
  const after = to.timeZone;
  const same = wanted === row.rrule;

  const moved =
    to.startAt !== from ||
    to.allDay !== row.allDay ||
    otherDays(row, { rrule: wanted, timeZone: after });

  const asked = same ? rest : wanted;
  const left = row.exdates.filter((exdate) => exdate >= from);

  if (asked === null || row.rrule === null) {
    return { rrule: asked, exdates: [], moved };
  }

  if (!moved) return { rrule: asked, exdates: left, moved };

  const delta = clockDelta(from, before, to.startAt, after);
  const parsed = parseRule(asked);
  const old = parseRule(row.rrule);

  if ("error" in parsed || "error" in old) {
    return { rrule: asked, exdates: left, moved };
  }

  const { until } = parsed.rule;

  const rule = {
    ...(same
      ? shiftRule(
          parsed.rule,
          wallClock(from, before),
          wallClock(to.startAt, after)
        )
      : parsed.rule),
    until:
      until !== null && until === old.rule.until
        ? moveOnClock(until, delta, before, after)
        : until,
  };

  const rrule = formatRule(rule);

  return {
    rrule,
    exdates: movedExdates(left, { ...to, rrule }, delta, before),
    moved,
  };
}

/** Exceptions where the moved series has them: moved as it was, or by the time of day alone when its days stayed (Monday to Friday). */
function movedExdates(
  exdates: readonly number[],
  to: Pick<EventRow, "startAt" | "allDay" | "timeZone"> & { rrule: string },
  delta: number,
  before: string
) {
  if (exdates.length === 0) return [];
  const after = to.timeZone;
  const series = recurring(to, to.rrule);
  const sameDay = delta - Math.round(delta / DAY_MS) * DAY_MS;

  const pairs = exdates.map((exdate) => ({
    along: moveOnClock(exdate, delta, before, after),
    there: moveOnClock(exdate, sameDay, before, after),
  }));

  const all = pairs.flatMap(({ along, there }) => [along, there]);
  const first = Math.min(...all);
  const last = Math.max(...all);

  const starts = new Set(
    series === null ? [] : startsBetween(series, first, last + 1)
  );

  return [
    ...new Set(
      pairs.map(({ along, there }) =>
        !starts.has(along) && starts.has(there) ? there : along
      )
    ),
  ];
}

/** What a person changes of an event: all but its place in a series and its bookkeeping. */
export type Asked = Pick<
  EventRow,
  | "calendarId"
  | "title"
  | "description"
  | "location"
  | "startAt"
  | "endAt"
  | "allDay"
  | "timeZone"
  | "rrule"
  | "status"
  | "busy"
  | "reminders"
  | "organizer"
  | "attendees"
>;

/** The id of a row not saved yet: write.ts gives it one. */
export const NEW = "";

/** One occurrence of a series, as the row of its own it would start from. */
export const occurrenceOf = (master: EventRow, occurrence: number) =>
  ({
    ...master,
    id: NEW,
    recurrenceId: occurrence,
    rrule: null,
    exdates: [],
    removed: [],
    startAt: occurrence,
    endAt: occurrence + (master.endAt - master.startAt),
  }) satisfies EventRow;

/** The rows with `row` in place of the one for the same occurrence, or beside them. */
export const withRow = (rows: Rows, row: EventRow) =>
  rows.some((item) => item.recurrenceId === row.recurrenceId)
    ? rows.map((item) => (item.recurrenceId === row.recurrenceId ? row : item))
    : [...rows, row];

/** One occurrence changed: its own row takes the change. It never repeats. */
export function changedOccurrence(rows: Rows, occurrence: number, to: Asked) {
  const own = rows.find((row) => row.recurrenceId === occurrence);
  const master = masterOf(rows);
  const from = own ?? (master && occurrenceOf(master, occurrence));

  return from ? withRow(rows, { ...from, ...to, rrule: null }) : rows;
}

/** One occurrence taken off: the series leaves it out, and its own row goes. */
export const withoutOccurrence = (rows: Rows, occurrence: number) =>
  rows.flatMap((row) => {
    if (row.recurrenceId === occurrence) return [];

    if (row.recurrenceId !== 0) return [row];

    return [
      {
        ...row,
        exdates: added(row.exdates, occurrence),
        // An invitation's: the organizer's updates don't bring it back.
        removed:
          row.replyAddress === null
            ? row.removed
            : added(row.removed, occurrence),
      },
    ];
  });

export const added = (starts: readonly number[], start: number) => [
  ...new Set([...starts, start]),
];

/** The series ended before `occurrence`: those from there on go, changed ones too. */
export const endedAt = (rows: Rows, occurrence: number) =>
  rows.flatMap((row) => {
    if (row.recurrenceId >= occurrence) return [];

    return row.recurrenceId === 0 && row.rrule !== null
      ? [{ ...row, rrule: endedBefore(row, row.rrule, occurrence) }]
      : [row];
  });

/** What an occurrence shares with its series until it's given its own. */
const SHARED = [
  "title",
  "description",
  "location",
  "status",
  "busy",
  "reminders",
] as const;

/** Whether two values of a row's column are the same. */
export const same = (
  a: EventRow[keyof EventRow],
  b: EventRow[keyof EventRow]
) => JSON.stringify(a) === JSON.stringify(b);

/**
 * An occurrence's row after its series changed from `was` to `now`: what
 * it shared with it follows, guests asked to or taken off the whole event
 * are asked to or taken off it too, and what's its own stays.
 */
function following(row: EventRow, was: EventRow, now: EventRow) {
  // SAFETY: each entry is a column of the row with that column's value.
  const shared = Object.fromEntries(
    SHARED.flatMap((field) =>
      same(row[field], was[field]) ? [[field, now[field]]] : []
    )
  ) as Partial<EventRow>;

  const had = new Set(was.attendees.map((guest) => guest.address));
  const has = new Set(now.attendees.map((guest) => guest.address));
  const own = new Set(row.attendees.map((guest) => guest.address));

  return {
    ...row,
    ...shared,
    calendarId: now.calendarId,
    // A series without guests has none; an occurrence with its own keeps who invited them.
    organizer: now.organizer ?? row.organizer,
    attendees: [
      ...row.attendees.filter(
        ({ address }) => !had.has(address) || has.has(address)
      ),
      ...now.attendees.filter(
        ({ address }) => !had.has(address) && !own.has(address)
      ),
    ],
  };
}

/**
 * The whole event changed: what its start takes along moves (`carried`),
 * changed occurrences that no longer match go, as do those past an end
 * that's sooner now, and the others follow.
 */
export function changedWhole(rows: Rows, to: Asked) {
  const master = masterOf(rows);

  if (!master) return rows;
  const { rrule, exdates, moved } = carried(master, to, to.rrule);
  const now = { ...master, ...to, rrule, exdates };

  if (moved) return [now];

  return rows.flatMap((row) => {
    if (row === master) return [now];

    return rrule === master.rrule || holds(now, row.recurrenceId)
      ? [following(row, master, now)]
      : [];
  });
}

/**
 * A series changed from `occurrence` on: it ends there, and another goes
 * on with the change, under a UID of its own. The same rule goes on where
 * the series stopped, so a COUNT counts what's left, and what the series
 * left out stays out.
 */
export function split(rows: Rows, occurrence: number, to: Asked, uid: string) {
  const master = masterOf(rows);

  if (!master) return [];

  const { rrule, exdates } = carried(
    master,
    to,
    to.rrule,
    occurrence,
    to.rrule === null ? null : restOfRule(master, to.rrule, occurrence)
  );

  return [
    { before: rows, after: endedAt(rows, occurrence) },
    {
      before: [],
      after: [
        {
          ...master,
          ...to,
          id: NEW,
          uid,
          // Asked anew: their answers were to the times it had.
          attendees: to.attendees.map((guest) => ({
            ...guest,
            status: "NEEDS-ACTION" as const,
          })),
          davName: null,
          sequence: 0,
          rrule,
          exdates,
        },
      ],
    },
  ];
}

export type Expanded = {
  readonly row: EventRow;
  readonly start: number;
  readonly end: number;
  /** The series start it stands for; null for a one-off. */
  readonly occurrence: number | null;
  /**
   * The occurrence's key: the series' id and the start, the same once the
   * occurrence is changed (its own row); the event's id for a one-off.
   */
  readonly key?: string;
  /** For a changed occurrence, its series: what "every event" is about. */
  readonly series?: EventRow | undefined;
};

/**
 * The occurrences of `rows` that overlap `[from, to)`: one-off events as
 * they are, a series' starts less its exceptions and the occurrences an
 * override replaces, and the overrides themselves.
 */
export function expand(rows: readonly EventRow[], from: number, to: number) {
  const overridden = new Map<string, Set<number>>();
  const masters = new Map<string, EventRow>();

  for (const row of rows) {
    if (row.recurrenceId === 0) {
      masters.set(`${row.calendarId}\0${row.uid}`, row);
      continue;
    }

    const key = `${row.calendarId}\0${row.uid}`;
    const set = overridden.get(key) ?? new Set<number>();
    set.add(row.recurrenceId);
    overridden.set(key, set);
  }

  const overlaps = (start: number, end: number) =>
    start < to && Math.max(end, start + 1) > from;

  const found: Expanded[] = [];

  for (const row of rows) {
    const duration = row.endAt - row.startAt;

    if (row.recurrenceId !== 0 || !row.rrule) {
      if (overlaps(row.startAt, row.endAt)) {
        const master = masters.get(`${row.calendarId}\0${row.uid}`);

        found.push({
          row,
          start: row.startAt,
          end: row.endAt,
          occurrence: row.recurrenceId === 0 ? null : row.recurrenceId,
          key:
            row.recurrenceId === 0
              ? row.id
              : `${master?.id ?? row.id}:${row.recurrenceId}`,
          series: row.recurrenceId === 0 ? undefined : master,
        });
      }

      continue;
    }

    const series = recurring(row, row.rrule);

    if (!series) continue;

    const skipped = new Set([
      ...row.exdates,
      ...(overridden.get(`${row.calendarId}\0${row.uid}`) ?? []),
    ]);

    for (const start of startsBetween(series, from - duration, to)) {
      if (skipped.has(start) || !overlaps(start, start + duration)) continue;
      found.push({
        row,
        start,
        end: start + duration,
        occurrence: start,
        key: `${row.id}:${start}`,
      });
    }
  }

  return found.sort(
    (a, b) => a.start - b.start || a.row.title.localeCompare(b.row.title)
  );
}
