import { createDb } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { and, eq, gt, inArray, lte, max, sql } from "drizzle-orm";

import { calendars, changes, syncFloor } from "./schema.ts";

/**
 * CalDAV's view of calendar_changes (schema.ts), which triggers fill: a
 * calendar's version is its latest change, and a sync token names a change
 * to list what came after (RFC 6578).
 */

/** How long changes are kept: a client that syncs less often starts over. */
const KEPT = 30 * 24 * 60 * 60 * 1000;

/** A sync token, as a URI (RFC 6578 §3.2). */
export const syncToken = (changeId: number) =>
  `urn:openworkspace:calendar-sync:${changeId}`;

/** The change a sync token names; null for one this server didn't give. */
export function changeOfToken(token: string) {
  const match = /^urn:openworkspace:calendar-sync:(\d{1,15})$/u.exec(
    token.trim()
  );

  return match?.[1] === undefined ? null : Number(match[1]);
}

/** The latest change anywhere, 0 before the first. */
export async function latestChange(db: Database) {
  const [row] = await db.select({ id: max(changes.id) }).from(changes);

  return row?.id ?? 0;
}

/** Each calendar's latest change (0 for none): its getctag and sync token. */
export async function calendarVersions(
  db: Database,
  calendarIds: readonly string[]
) {
  const versions = new Map(calendarIds.map((id) => [id, 0]));

  if (calendarIds.length === 0) return versions;

  const rows = await db
    .select({ calendarId: changes.calendarId, id: max(changes.id) })
    .from(changes)
    .where(inArray(changes.calendarId, [...calendarIds]))
    .groupBy(changes.calendarId);

  for (const row of rows) versions.set(row.calendarId, row.id ?? 0);

  return versions;
}

/** Whether a calendar's changes after `changeId` are all still kept. */
export async function tokenStillValid(
  db: Database,
  calendarId: string,
  changeId: number
) {
  const [floor] = await db
    .select({ changeId: syncFloor.changeId })
    .from(syncFloor)
    .where(eq(syncFloor.id, calendarId));

  return changeId >= (floor?.changeId ?? 0);
}

/**
 * The events (by UID, with the name a client last stored them under) that
 * changed in a calendar after one change, up to another.
 */
export async function changedSince(
  db: Database,
  calendarId: string,
  after: number,
  upTo: number
) {
  const rows = await db
    .select({
      uid: changes.uid,
      davName: changes.davName,
    })
    .from(changes)
    .where(
      and(
        eq(changes.calendarId, calendarId),
        gt(changes.id, after),
        lte(changes.id, upTo)
      )
    )
    .orderBy(changes.id);

  const byUid = new Map<string, string | null>();

  for (const row of rows) {
    byUid.set(row.uid, row.davName ?? byUid.get(row.uid) ?? null);
  }

  return [...byUid].map(([uid, davName]) => ({ uid, davName }));
}

/**
 * Drops changes older than `KEPT`, but each calendar's latest, which is
 * its version; a calendar's tokens before what was dropped of it are
 * refused from then on, other calendars' still work. Changes and floors of
 * deleted calendars go.
 */
export async function pruneChanges(env: Env, now = Date.now()) {
  const db = createDb(env.DB);
  const cutoff = now - KEPT;

  const old = sql`${changes.at} < ${cutoff} AND ${changes.id} NOT IN (SELECT max(${changes.id}) FROM ${changes} GROUP BY ${changes.calendarId})`;

  await db.batch([
    db
      .insert(syncFloor)
      .select(
        db
          .select({
            id: changes.calendarId,
            changeId: sql<number>`max(${changes.id})`.as("change_id"),
          })
          .from(changes)
          .where(old)
          .groupBy(changes.calendarId)
      )
      .onConflictDoUpdate({
        target: syncFloor.id,
        set: {
          changeId: sql`max(${syncFloor.changeId}, excluded.change_id)`,
        },
      }),
    db.delete(changes).where(old),
    db
      .delete(changes)
      .where(
        sql`${changes.calendarId} NOT IN (SELECT ${calendars.id} FROM ${calendars})`
      ),
    db
      .delete(syncFloor)
      .where(
        sql`${syncFloor.id} NOT IN (SELECT ${calendars.id} FROM ${calendars})`
      ),
  ]);
}
