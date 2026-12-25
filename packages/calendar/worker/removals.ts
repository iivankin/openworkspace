import { createDb, createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { and, asc, eq, lt, lte, sql } from "drizzle-orm";

import { tellRemoval } from "./events.ts";
import { removals } from "./schema.ts";
import type { EventRow } from "./schema.ts";
import type { Rows } from "./series.ts";
import { commit, ensured } from "./write.ts";

/**
 * Deletes from CalDAV apps whose notices wait a little (calendar_removals,
 * schema.ts): apps move an event to another calendar as a DELETE and a
 * PUT, in either order, and a move isn't news to anyone.
 */

/** How long a deleted event's notices wait for the PUT of a move. */
export const REMOVAL_GRACE = 2 * 60 * 1000;

/** How many deletes' notices one minute's run sends. */
const PER_RUN = 20;

/** Notices that kept failing for this long are given up on. */
const GIVE_UP = 24 * 60 * 60 * 1000;

/** The most an event's rows take, as JSON, to be kept (D1 keeps up to 2 MB a row). */
const MAX_KEPT = 1_000_000;

/** Whether an event's rows fit in a removal; one that doesn't tells others at once. */
export const removalFits = (rows: readonly EventRow[]) =>
  JSON.stringify(rows).length <= MAX_KEPT;

/** A removal to insert: an event's rows, told of at `dueAt`. */
export const removalOf = (
  db: Database,
  userId: string,
  rows: readonly EventRow[],
  dueAt: number
) =>
  db.insert(removals).values({
    id: createId("rmv"),
    userId,
    uid: rows[0]?.uid ?? "",
    rows: [...rows],
    dueAt,
  });

/** Deletes an event now and keeps its rows, to tell others of it once the grace is over. */
export const deferRemoval = (env: Env, userId: string, rows: Rows) =>
  commit(env, {
    changes: [{ before: rows, after: [] }],
    also: [
      removalOf(createDb(env.DB), userId, rows, Date.now() + REMOVAL_GRACE),
    ],
  });

/** The event the person deleted moments ago, still to be told of; null when there's none. */
export async function removalFor(db: Database, userId: string, uid: string) {
  const [found] = await db
    .select({ id: removals.id, rows: removals.rows })
    .from(removals)
    .where(and(eq(removals.userId, userId), eq(removals.uid, uid)))
    .orderBy(asc(removals.dueAt))
    .limit(1);

  return found ?? null;
}

/**
 * A deleted event's rows taken back, with when it was deleted: the PUT of
 * a move. Null when others were told already.
 */
export async function takeRemoval(db: Database, id: string) {
  const [taken] = await db
    .delete(removals)
    .where(eq(removals.id, id))
    .returning();

  return taken ? { rows: taken.rows, removedAt: taken.createdAt } : null;
}

/**
 * Tells others of the deletes whose grace is over: the minute job. Either
 * a PUT takes a removal back or others are told, once.
 */
export async function sendDueRemovals(env: Env, now = Date.now()) {
  const db = createDb(env.DB);

  // Kept failing for a day: given up on, as the event is long gone.
  await db.delete(removals).where(lt(removals.dueAt, now - GIVE_UP));

  const due = await db
    .select({ removal: removals, name: users.name, email: users.email })
    .from(removals)
    .innerJoin(users, eq(users.id, removals.userId))
    .where(lte(removals.dueAt, now))
    .orderBy(asc(removals.dueAt))
    // A few a minute: each is several queries and a message, and one run
    // may make only so many (the rest wait a minute).
    .limit(PER_RUN);

  for (const { removal, name, email } of due) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each may email; one after another
      await tellRemoval(
        env,
        { id: removal.userId, name, email },
        removal.rows,
        {
          also: [
            ensured(
              db,
              sql`EXISTS (SELECT 1 FROM ${removals} WHERE ${removals.id} = ${removal.id})`
            ),
            db.delete(removals).where(eq(removals.id, removal.id)),
          ],
        }
      );
    } catch (error) {
      console.error(
        "A deleted event's notices failed; trying again later",
        error
      );
    }
  }
}
