import { cancelling, seen } from "./scheduling.ts";
import type { EventRow, StoredAttendee } from "./schema.ts";
import { holds, masterOf, occurrenceOf } from "./series.ts";
import type { Change, Rows } from "./series.ts";

/**
 * Whom a change of an event is news to, and what they get: worked out for
 * each guest from what they were on before it and what they are on after
 * it, so it's the same whichever way the change was made.
 *
 * A guest of the whole event has its series and changed occurrences; one
 * asked to single occurrences only has those, and never sees the series.
 */
export type Notice = {
  readonly method: "REQUEST" | "CANCEL";
  /** The rows the message names, as this guest has them. */
  readonly rows: Rows;
  readonly guests: readonly StoredAttendee[];
  /** Whether they had the event before. */
  readonly updated: boolean;
};

type News = Omit<Notice, "guests">;

const lists = (row: EventRow | undefined, address: string) =>
  row?.attendees.some((guest) => guest.address === address) ?? false;

const at = (rows: Rows, occurrence: number) =>
  rows.find((row) => row.recurrenceId === occurrence);

/** The whole event for a guest of it: an occurrence they were taken off alone is one their series leaves out. */
function wholeFor(rows: Rows, address: string) {
  const off = rows.filter(
    (row) => row.recurrenceId !== 0 && !lists(row, address)
  );

  return rows.flatMap((row) => {
    if (off.includes(row)) return [];

    return row.recurrenceId === 0 && off.length > 0
      ? [
          {
            ...row,
            exdates: [
              ...new Set([
                ...row.exdates,
                ...off.map((item) => item.recurrenceId),
              ]),
            ],
          },
        ]
      : [row];
  });
}

/**
 * The rows as messages name them: a series with its changed occurrences in
 * one, occurrences without it one by one, as calendars read a single event
 * out of a message.
 */
const perMessage = (rows: Rows) =>
  masterOf(rows) ? [rows] : rows.map((row) => [row]);

function newsFor(change: Change, address: string) {
  const { before, after } = change;
  const was = masterOf(before);
  const now = masterOf(after);
  const wasOn = before.filter((row) => lists(row, address));
  const isOn = after.filter((row) => lists(row, address));

  const cancelled = (row: EventRow) => ({
    ...row,
    status: "cancelled" as const,
    sequence: Math.max(cancelling(before), now?.sequence ?? 0),
  });

  const cancel = (rows: Rows) =>
    perMessage(rows).map(
      (named) =>
        ({
          method: "CANCEL",
          rows: named.map(cancelled),
          updated: true,
        }) satisfies News
    );

  const request = (rows: Rows, updated: boolean) =>
    perMessage(rows).map(
      (named) => ({ method: "REQUEST", rows: named, updated }) satisfies News
    );

  // Cancelling the event cancels its occurrences: only the event is named.
  if (isOn.length === 0) {
    return cancel(was && lists(was, address) ? [was] : wasOn);
  }

  const changed = isOn.filter((row) => {
    const old = at(before, row.recurrenceId);

    return !lists(old, address) || !old || seen(old, row);
  });

  if (!now || !lists(now, address)) {
    // Taken off the series: with it go the occurrences they stay on, asked to again.
    if (was && lists(was, address)) {
      return [...cancel([was]), ...request(isOn, true)];
    }

    // On single occurrences: each as it is, or was.
    return [
      ...cancel(
        wasOn.filter((row) => !lists(at(after, row.recurrenceId), address))
      ),
      ...request(changed, wasOn.length > 0),
    ];
  }

  // Occurrences the series took off, and changed ones it has as its own again.
  const dropped = now.exdates.filter((start) => !was?.exdates.includes(start));

  const back = before.some(
    (row) =>
      row.recurrenceId !== 0 &&
      !at(after, row.recurrenceId) &&
      !now.exdates.includes(row.recurrenceId)
  );

  if (!was || !lists(was, address) || back || seen(was, now)) {
    return request(wholeFor(after, address), wasOn.length > 0);
  }

  // The series is as it was: only its changed occurrences are news.
  const off = [
    ...dropped.flatMap((start) => {
      const old = at(before, start);

      if (old) return lists(old, address) ? [old] : [];

      // An app may leave out a day the series was never on.
      return holds(was, start) ? [occurrenceOf(was, start)] : [];
    }),
    ...after.filter(
      (row) =>
        row.recurrenceId !== 0 &&
        !lists(row, address) &&
        lists(at(before, row.recurrenceId) ?? was, address)
    ),
  ];

  return [
    ...cancel(off),
    ...request(
      changed.filter((row) => row !== now),
      true
    ),
  ];
}

/** What to send for a change, one notice for all the guests who get the same. */
export function noticesOf(change: Change) {
  const everyone = new Map(
    [...change.before, ...change.after]
      .flatMap((row) => row.attendees)
      .map((guest) => [guest.address, guest])
  );

  const notices = new Map<string, Notice>();

  for (const guest of everyone.values()) {
    for (const news of newsFor(change, guest.address)) {
      const key = JSON.stringify([
        news.method,
        news.updated,
        news.rows.map((row) => [row.recurrenceId, row.exdates]),
      ]);

      const notice = notices.get(key) ?? { ...news, guests: [] };

      notices.set(key, { ...notice, guests: [...notice.guests, guest] });
    }
  }

  // Cancellations first: a guest of the series left on one occurrence keeps it.
  return [...notices.values()].sort(
    (a, b) => Number(a.method === "REQUEST") - Number(b.method === "REQUEST")
  );
}
