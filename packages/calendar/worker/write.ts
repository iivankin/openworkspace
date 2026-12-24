import { createDb, createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import { fittingReminders } from "../shared/module.ts";
import type { ItipMail } from "./itip.ts";
import { sendMails } from "./mail.ts";
import { bookings, events } from "./schema.ts";
import type { EventRow } from "./schema.ts";
import { lastEnd, NEW, same } from "./series.ts";
import type { Change } from "./series.ts";
import { CalendarError } from "./store.ts";

/**
 * The one way an event is written: `commit` saves changes (series.ts) in
 * one transaction, only if each event is still as it was read, and then
 * sends the mail about them. So nothing is saved over what someone else
 * saved. `fresh` runs an operation again, from its reads on, when the
 * event changed meanwhile.
 */

/** Something read changed before the write: nothing was saved. */
class StaleError extends CalendarError {
  constructor() {
    super(
      "CONFLICT",
      "This was changed somewhere else at the same moment. Try again."
    );
    this.name = "StaleError";
  }
}

const ATTEMPTS = 5;

/** Runs an operation that reads and commits, again when what it read changed meanwhile. */
export async function fresh<Result>(
  operation: (attempt: number) => Promise<Result>,
  attempt = 0
) {
  try {
    return await operation(attempt);
  } catch (error) {
    if (!(error instanceof StaleError) || attempt + 1 >= ATTEMPTS) throw error;
  }

  return fresh(operation, attempt + 1);
}

/** A statement that fails its transaction, as stale, unless `condition` holds. */
export const ensured = (db: Database, condition: SQL) =>
  db
    // `json` refuses anything but JSON: SQLite has no other error to raise outside a trigger.
    .select({
      ok: sql`json(CASE WHEN ${condition} THEN '1' ELSE 'stale' END)`.as("ok"),
    })
    .from(sql`(SELECT 1)`);

function stale(cause: unknown) {
  for (let error = cause; error instanceof Error; error = error.cause) {
    if (
      error.message.includes("malformed JSON") ||
      error.message.includes("UNIQUE constraint failed")
    ) {
      return true;
    }
  }

  return false;
}

/** That an event's rows are the ones read, unchanged: none for one that's made. */
function unchanged(db: Database, { before, after }: Change) {
  const [row] = before.length > 0 ? before : after;

  if (!row) return [];

  // As one value: D1 binds at most 100 a statement.
  const read = JSON.stringify(
    before.map((item) => `${item.id}:${item.updatedAt}`)
  );

  const stored = and(
    eq(events.calendarId, row.calendarId),
    eq(events.uid, row.uid)
  );

  return [
    ensured(
      db,
      sql`(SELECT count(*) FROM ${events} WHERE ${stored}) = ${before.length}
        AND NOT EXISTS (
          SELECT 1 FROM ${events} WHERE ${stored}
          AND ${events.id} || ':' || ${events.updatedAt} NOT IN (SELECT value FROM json_each(${read}))
        )`
    ),
  ];
}

// SAFETY: Drizzle keys a table's columns as its rows are.
const COLUMNS = Object.keys(getTableColumns(events)) as (keyof EventRow)[];

const differing = (was: EventRow, now: EventRow) =>
  // SAFETY: each entry is a column of `now` with that column's value.
  Object.fromEntries(
    COLUMNS.flatMap((column) =>
      same(was[column], now[column]) ? [] : [[column, now[column]]]
    )
  ) as Partial<EventRow>;

/** A change with its rows as they'll be stored: what follows from a row is worked out here and nowhere else. */
function prepared({ before, after }: Change, now: number) {
  return {
    before,
    after: after.map((item) => {
      const row = {
        ...item,
        lastEndAt: lastEnd(item),
        // Whoever made an all-day event timed: its organizer, or an app.
        reminders: fittingReminders(item.allDay, item.reminders),
      };

      const was = before.find((other) => other.id === row.id);

      if (!was) {
        return {
          ...row,
          id: row.id === NEW ? createId("evt") : row.id,
          createdAt: now,
          updatedAt: now,
        };
      }

      return Object.keys(differing(was, row)).length === 0
        ? was
        : // Always another than it was: `unchanged` tells versions apart by it.
          { ...row, updatedAt: Math.max(now, was.updatedAt + 1) };
    }),
  } satisfies Change;
}

function statementsOf(db: Database, { before, after }: Change) {
  const kept = new Set(after.map((row) => row.id));
  const gone = before.flatMap((row) => (kept.has(row.id) ? [] : [row.id]));
  const statements: BatchItem<"sqlite">[] = [];

  // First, as one may give its place to a new row. In parts: D1 binds at
  // most 100 values a statement.
  for (let index = 0; index < gone.length; index += 90) {
    statements.push(
      db.delete(events).where(inArray(events.id, gone.slice(index, index + 90)))
    );
  }

  for (const row of after) {
    const was = before.find((other) => other.id === row.id);

    if (row === was) continue;

    if (!was) {
      statements.push(db.insert(events).values(row));
      continue;
    }

    statements.push(
      db.update(events).set(differing(was, row)).where(eq(events.id, row.id))
    );

    // A booked event's booking is when the event is.
    if (
      row.replyAddress === null &&
      (was.startAt !== row.startAt || was.endAt !== row.endAt)
    ) {
      statements.push(
        db
          .update(bookings)
          .set({ startAt: row.startAt, endAt: row.endAt })
          .where(
            and(eq(bookings.eventId, row.id), eq(bookings.status, "confirmed"))
          )
      );
    }
  }

  return statements;
}

type Commit = {
  readonly changes?: readonly Change[];
  /** The mail about the changes, from them as they're saved. */
  readonly mails?: (saved: readonly Change[]) => readonly ItipMail[];
  /** What else belongs to the same transaction. */
  readonly also?: readonly BatchItem<"sqlite">[];
};

/**
 * Saves changes, then sends the mail about them. The changes as saved, and
 * why mail was refused, if any was. Fails as stale, with nothing saved or
 * sent, when an event isn't as `before` has it any more.
 */
export async function commit(
  env: Env,
  { changes = [], mails = () => [], also = [] }: Commit
) {
  const db = createDb(env.DB);
  const now = Date.now();
  const saved = changes.map((change) => prepared(change, now));

  const [first, ...rest] = [
    ...saved.flatMap((change) => unchanged(db, change)),
    ...saved.flatMap((change) => statementsOf(db, change)),
    ...also,
  ];

  if (first) {
    try {
      await db.batch([first, ...rest]);
    } catch (error) {
      if (stale(error)) throw new StaleError();
      throw error;
    }
  }

  return { saved, refused: await sendMails(env, mails(saved)) };
}
