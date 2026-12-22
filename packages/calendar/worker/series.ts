import {
  formatRule,
  lastStart,
  parseRule,
  shiftRule,
  startsBetween,
} from "../shared/recurrence.ts";
import { clockDelta, DAY_MS, moveOnClock, wallClock } from "../shared/time.ts";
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

/** What a series is checked and expanded with: the start's zone, or UTC for all-day. */
export function recurring(
  event: Pick<EventRow, "startAt" | "timeZone" | "allDay">,
  rrule: string
) {
  const parsed = parseRule(rrule);

  if ("error" in parsed) return null;

  return {
    start: event.startAt,
    timeZone: event.allDay ? "UTC" : event.timeZone,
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
export type Shown = { readonly start: number; readonly end: number };

/** The zone an event's clock runs in: UTC for a whole day. */
export const clockZone = (event: Pick<EventRow, "allDay" | "timeZone">) =>
  event.allDay ? "UTC" : event.timeZone;

/**
 * A change made on `shown`, carried to the series: it moves by as much as
 * the occurrence did on the clock (they may be on two sides of a clock
 * change), and lasts as much longer or shorter.
 */
export function seriesTimes(
  master: Pick<EventRow, "startAt" | "endAt" | "allDay" | "timeZone">,
  shown: Shown,
  change: Shown & Pick<EventRow, "allDay" | "timeZone">,
  from: number = master.startAt
) {
  const before = clockZone(master);
  const after = clockZone(change);

  const start = moveOnClock(
    from,
    clockDelta(shown.start, before, change.start, after),
    before,
    after
  );

  const length =
    master.endAt -
    master.startAt +
    (change.end - change.start) -
    (shown.end - shown.start);

  return { start, end: start + length };
}

/** A series' rule ended just before `occurrence`: the "this and following" split. */
export function endedBefore(rrule: string, occurrence: number) {
  const parsed = parseRule(rrule);

  if ("error" in parsed) return rrule;

  return formatRule({ ...parsed.rule, count: null, until: occurrence - 1000 });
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
  const before = clockZone(row);
  const after = clockZone(to);
  const same = wanted === row.rrule;

  const moved =
    !same ||
    to.startAt !== from ||
    to.allDay !== row.allDay ||
    // On another zone's clock it's elsewhere after the next clock change.
    before !== after;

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
  const after = clockZone(to);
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
      ? [{ ...row, rrule: endedBefore(row.rrule, occurrence) }]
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
 * changed occurrences that no longer match go, and the others follow.
 */
export function changedWhole(rows: Rows, to: Asked) {
  const master = masterOf(rows);

  if (!master) return rows;
  const { rrule, exdates, moved } = carried(master, to, to.rrule);
  const now = { ...master, ...to, rrule, exdates };

  return moved
    ? [now]
    : rows.map((row) => (row === master ? now : following(row, master, now)));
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

/** Whether a row's change is one guests see as another event: its time, what it's called, where it is, whether it's on. */
const significant = (was: EventRow, now: EventRow) =>
  was.startAt !== now.startAt ||
  was.endAt !== now.endAt ||
  was.allDay !== now.allDay ||
  was.rrule !== now.rrule ||
  // On another zone's clock a series is elsewhere after the next clock change.
  (now.rrule !== null && was.timeZone !== now.timeZone) ||
  was.title !== now.title ||
  was.location !== now.location ||
  was.status !== now.status ||
  // One it leaves out is cancelled alone: raised for it, the series would be
  // ahead of what its guests have, and their answers taken for old ones.
  was.exdates.some((start) => !now.exdates.includes(start));

/** The guests on `was` who aren't on `now`. */
const lost = (was: EventRow, now: EventRow) =>
  was.attendees.filter(
    ({ address }) => !now.attendees.some((guest) => guest.address === address)
  );

/** Whether guests have something to hear of a row's change: also a new SEQUENCE alone, or their answers would be taken for old ones. */
export const seen = (was: EventRow, now: EventRow) =>
  significant(was, now) ||
  was.sequence !== now.sequence ||
  was.description !== now.description ||
  was.organizer?.address !== now.organizer?.address ||
  was.organizer?.mailboxId !== now.organizer?.mailboxId ||
  lost(was, now).length > 0 ||
  lost(now, was).length > 0;

/** The SEQUENCE a cancellation has: past every row's, as a changed occurrence may be ahead of its series. */
export const cancelling = (rows: Rows) =>
  Math.max(-1, ...rows.map((row) => row.sequence)) + 1;

/**
 * A change by the event's organizer, with the SEQUENCE of its rows: a row
 * guests see as another goes up, and an occurrence's first own row starts
 * past its series, or their calendars would take it for an old one. A row
 * a guest is taken off is level with their cancellation, and so is one a
 * guest taken off the series stays on: asked again, they'd have a newer
 * version than the one they were taken off.
 */
export function revised({ before, after }: Change) {
  const master = masterOf(before);
  const now = masterOf(after);
  const off = master && now ? lost(master, now) : [];

  return {
    before,
    after: after.map((row) => {
      const was = before.find((item) => item.id === row.id);
      const from = was ?? (row.recurrenceId === 0 ? undefined : master);

      if (!from) return row;

      const cancelled =
        lost(from, row).length > 0 ||
        off.some((guest) =>
          row.attendees.some(({ address }) => address === guest.address)
        );

      // One guests see no change of keeps its own, whatever a CalDAV app counts.
      if (was && !cancelled && !significant(was, row)) {
        return { ...row, sequence: was.sequence };
      }

      return {
        ...row,
        sequence: Math.max(
          row.sequence,
          from.sequence + 1,
          cancelled ? cancelling(before) : 0
        ),
      };
    }),
  };
}

/** A row with one guest's answer. */
export const answeredBy = (
  row: EventRow,
  address: string | null,
  status: EventRow["attendees"][number]["status"]
) => ({
  ...row,
  attendees: row.attendees.map((guest) =>
    guest.address === address ? { ...guest, status } : guest
  ),
});
