import type { EventRow } from "./schema.ts";
import { lastEnd, masterOf } from "./series.ts";
import type { Rows } from "./series.ts";

/**
 * Who hears that an event is taken off the calendar. The one place it's
 * said: the mail that goes out, what a delete over CalDAV waits with, and
 * what the app promises before a delete (`Occurrence.removal`) all ask
 * here. When it's no news any more is `lastEnd`'s and `isOver`'s to say.
 */

/** The person's own answer, on an event someone else invited them to. */
export const answerOf = (row: Pick<EventRow, "attendees" | "replyAddress">) =>
  row.attendees.find((guest) => guest.address === row.replyAddress)?.status ??
  null;

/** Whether the person has it in their day: it isn't called off, nor declined. */
export const attends = (
  row: Pick<EventRow, "attendees" | "replyAddress" | "status">
) => row.status !== "cancelled" && answerOf(row) !== "DECLINED";

/** Whether taking an invitation off is an answer its organizer doesn't have yet, and can be sent. */
const declines = (row: EventRow) =>
  row.organizer !== null &&
  row.replyMailboxId !== null &&
  answerOf(row) !== null &&
  attends(row);

/** The invitations among an event's rows that taking all of it off declines: the event's own, or each lone occurrence's. */
export function toDecline(rows: Rows) {
  const master = masterOf(rows);

  return (master ? [master] : rows).filter(declines);
}

/** Who hears when these rows of an event are taken off; null when no one does. */
export function whoHears(rows: Rows) {
  if (toDecline(rows).length > 0) return "organizer" as const;

  // Someone else's guests aren't the person's to tell: only its own events have a mailbox to invite from.
  return rows.some(
    (row) => Boolean(row.organizer?.mailboxId) && row.attendees.length > 0
  )
    ? ("guests" as const)
    : null;
}

/**
 * Who hears when an occurrence that ends at `end` is taken off, or all of
 * its series, and until when that's news. `series` is that of a changed
 * occurrence's row.
 */
export const removalNews = (row: EventRow, end: number, series?: EventRow) => ({
  this: { hears: whoHears([row]), until: end },
  all: {
    hears: whoHears(series ? [series, row] : [row]),
    until: lastEnd(series ?? row),
  },
});
