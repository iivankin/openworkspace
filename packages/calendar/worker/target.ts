import type { Database } from "@open-workspace/core/module";

import type { EditScope } from "../shared/module.ts";
import type { EventRow } from "./schema.ts";
import { holds } from "./series.ts";
import type { Rows, Shown } from "./series.ts";
import { CalendarError, seriesRows } from "./store.ts";

/**
 * What a change, a deletion or an answer is for, worked out once from the
 * row a request names, the scope picked and the occurrence it was picked
 * on. A changed occurrence's own row stands for its series when more than
 * itself is picked; an occurrence that the series doesn't have is refused.
 * Without a scope, a named occurrence (its start, or its own row) is that
 * occurrence alone, and anything else the whole event: for changes,
 * deletions and answers alike. "This" or "following" of a series needs the
 * occurrence: the whole series is never taken for one of its events.
 * `rows` are all the event's; `row` is the one whose event it is: the
 * series', or the event's own.
 */
export type Target = { readonly rows: Rows; readonly row: EventRow } &
  /** An event that doesn't repeat, or a lone changed occurrence. */
  (
    | { readonly kind: "event" }
    /** One occurrence of a series; `override` is its own row once changed. */
    | {
        readonly kind: "occurrence";
        readonly occurrence: number;
        readonly override: EventRow | null;
        readonly shown: Shown;
      }
    /** A series from an occurrence after its first on. */
    | {
        readonly kind: "following";
        readonly occurrence: number;
        readonly shown: Shown;
      }
    /**
     * The whole series. `shown` is the occurrence it was picked on, which
     * the change is measured from; null when none was.
     */
    | {
        readonly kind: "series";
        readonly shown: Shown | null;
      }
  );

export async function resolveTarget(
  db: Database,
  named: EventRow,
  asked: {
    readonly scope?: EditScope | undefined;
    readonly occurrence?: number | null | undefined;
  }
) {
  const rows = await seriesRows(db, named.calendarId, named.uid);

  const master = rows.find(
    (row) => row.recurrenceId === 0 && row.rrule !== null
  );

  if (!master) {
    return {
      kind: "event",
      rows,
      row: rows.find((row) => row.id === named.id) ?? named,
    } satisfies Target;
  }

  // A changed occurrence is the occurrence it replaces, whatever was sent.
  const occurrence =
    named.recurrenceId === 0 ? (asked.occurrence ?? null) : named.recurrenceId;

  if (occurrence === null) {
    if (asked.scope === "this" || asked.scope === "following") {
      throw new CalendarError(
        "BAD_REQUEST",
        "Say which of the series' events it is, by its occurrence"
      );
    }

    return { kind: "series", rows, row: master, shown: null } satisfies Target;
  }

  const override = rows.find((row) => row.recurrenceId === occurrence) ?? null;

  if (!override && !holds(master, occurrence)) {
    throw new CalendarError("NOT_FOUND", "The series has no event then");
  }

  // What the request was made on: the changed row when it names it, else
  // the occurrence where the series has it.
  const shown =
    named.recurrenceId === 0
      ? {
          start: occurrence,
          end: occurrence + (master.endAt - master.startAt),
          allDay: master.allDay,
          timeZone: master.timeZone,
        }
      : {
          start: named.startAt,
          end: named.endAt,
          allDay: named.allDay,
          timeZone: named.timeZone,
        };

  const scope = asked.scope ?? "this";

  if (scope === "this") {
    return {
      kind: "occurrence",
      rows,
      row: master,
      occurrence,
      override,
      shown,
    } satisfies Target;
  }

  // From the first on is all of it.
  if (scope === "following" && occurrence > master.startAt) {
    return {
      kind: "following",
      rows,
      row: master,
      occurrence,
      shown,
    } satisfies Target;
  }

  return { kind: "series", rows, row: master, shown } satisfies Target;
}
