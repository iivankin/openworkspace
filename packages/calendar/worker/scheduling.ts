import type { InvitationAnswer } from "../shared/module.ts";
import {
  attendeeStatusOf,
  defaultReminders,
  keptReminders,
} from "../shared/module.ts";
import { clippedText } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import type { EventRow, StoredAttendee, StoredOrganizer } from "./schema.ts";
import {
  added,
  holds,
  masterOf,
  NEW,
  occurrenceOf,
  otherDays,
  withRow,
} from "./series.ts";
import type { Change, Rows } from "./series.ts";

/**
 * What an organizer and their guests agree on: which version of an event
 * each has (SEQUENCE), whose answer counts, and when one is asked for
 * again (iTIP, RFC 5546). Both sides are here and only here, each step a
 * function from an event's rows to its rows after, or null when it changes
 * nothing. The mail between them is itip.ts's, and who gets it notices.ts's.
 */

// Either side.

/**
 * Whether an event is at another time than it was, or on again after it was
 * called off, so an answer to it isn't one any more: guests are asked
 * again, on the organizer's calendar and on their own. A series that only
 * ends sooner or later stays.
 */
export const rescheduled = (was: EventRow, now: EventRow) =>
  was.startAt !== now.startAt ||
  was.endAt !== now.endAt ||
  was.allDay !== now.allDay ||
  (was.status === "cancelled" && now.status !== "cancelled") ||
  otherDays(was, now);

/** A row with one guest's answer. */
const answeredBy = (
  row: EventRow,
  address: string | null,
  status: StoredAttendee["status"]
) => ({
  ...row,
  attendees: row.attendees.map((guest) =>
    guest.address === address ? { ...guest, status } : guest
  ),
});

const lists = (row: EventRow, address: string) =>
  row.attendees.some((guest) => guest.address === address);

// The organizer's side.

/** Whether a row's change is one guests see as another event: its time, what it's called, where it is, whether it's on. */
const significant = (was: EventRow, now: EventRow) =>
  was.startAt !== now.startAt ||
  was.endAt !== now.endAt ||
  was.allDay !== now.allDay ||
  was.rrule !== now.rrule ||
  otherDays(was, now) ||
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
 * version than the one they were taken off. Guests of a row at another time
 * are asked again, but not the one who picked it (`agreed`).
 */
export function revised({ before, after }: Change, agreed?: string) {
  const master = masterOf(before);
  const now = masterOf(after);
  const off = master && now ? lost(master, now) : [];

  return {
    before,
    after: after.map((changed) => {
      const was = before.find((item) => item.id === changed.id);
      const from = was ?? (changed.recurrenceId === 0 ? undefined : master);

      if (!from) return changed;

      const row = rescheduled(
        was ?? occurrenceOf(from, changed.recurrenceId),
        changed
      )
        ? {
            ...changed,
            attendees: changed.attendees.map((guest) =>
              guest.address === agreed
                ? guest
                : { ...guest, status: "NEEDS-ACTION" as const }
            ),
          }
        : changed;

      const someOff =
        lost(from, row).length > 0 ||
        off.some((guest) =>
          row.attendees.some(({ address }) => address === guest.address)
        );

      // One guests see no change of keeps its own, whatever a CalDAV app counts.
      if (was && !someOff && !significant(was, row)) {
        return { ...row, sequence: was.sequence };
      }

      return {
        ...row,
        sequence: Math.max(
          row.sequence,
          from.sequence + 1,
          someOff ? cancelling(before) : 0
        ),
      };
    }),
  };
}

/**
 * A guest's reply, from the guest, on the organizer's event: to the whole
 * of it, or (with RECURRENCE-ID) to one occurrence, which gets a row of its
 * own if it had none. An answer to an older version (lower SEQUENCE) than
 * the event's changes nothing; one to the series as it is counts for its
 * changed occurrences too, whose own SEQUENCE is ahead of the series'.
 */
export function replied(
  rows: Rows,
  reply: Pick<IcsEvent, "attendees" | "recurrenceId" | "sequence">,
  from: string
) {
  const answer = reply.attendees.find((guest) => guest.address === from);

  if (!answer) return null;
  const status = attendeeStatusOf(answer.status);
  const rid = reply.recurrenceId;
  const master = masterOf(rows);

  const current = (row: EventRow) =>
    lists(row, from) && reply.sequence >= row.sequence;

  if (rid === null) {
    const whole = master !== undefined && current(master);

    const counts = (row: EventRow) => (whole ? lists(row, from) : current(row));

    return rows.some(counts)
      ? rows.map((row) => (counts(row) ? answeredBy(row, from, status) : row))
      : null;
  }

  const own = rows.find((row) => row.recurrenceId === rid);
  const asked = own ?? master;

  // Only an occurrence the series has: a reply can't make one up.
  if (!asked || !current(asked) || (!own && !holds(asked, rid))) return null;

  // One without a row of its own is as the series has it, with this guest's answer.
  return withRow(
    rows,
    answeredBy(own ?? occurrenceOf(asked, rid), from, status)
  );
}

// The guest's side.

/**
 * The person's answer to an event on their calendar: to all of it
 * (`occurrence` 0), which is each occurrence's too, or to one, which gets
 * a row of its own if it had none.
 */
export function answered(
  rows: Rows,
  occurrence: number,
  answer: InvitationAnswer
) {
  if (occurrence === 0) {
    return rows.map((row) => answeredBy(row, row.replyAddress, answer));
  }

  const master = masterOf(rows);

  const row =
    rows.find((item) => item.recurrenceId === occurrence) ??
    (master && occurrenceOf(master, occurrence));

  return row ? withRow(rows, answeredBy(row, row.replyAddress, answer)) : rows;
}

/** Who answers an invitation, as whom, and where it goes. */
export type Invited = {
  readonly organizer: StoredOrganizer;
  readonly address: string;
  readonly name: string;
  readonly mailboxId: string;
  readonly calendarId: string;
};

/**
 * The person's answer to an invitation, given on its message: `items` are
 * the event and the occurrences its file changes, `rows` what their
 * calendar has of it. The rows after, and the one that was answered (kept
 * or not: a decline keeps an event off).
 */
export function accepted(
  rows: Rows,
  items: readonly [IcsEvent, ...IcsEvent[]],
  { organizer, address, name, mailboxId, calendarId }: Invited,
  answer: InvitationAnswer
) {
  const [event] = items;
  const rid = event.recurrenceId ?? 0;
  const own = rows.find((row) => row.recurrenceId === rid);

  if (own) {
    // A newer version than the calendar has, which its sender's domain
    // didn't vouch for when it came: the person answers it, so it's theirs
    // to take.
    const newest =
      event.sequence > own.sequence
        ? (updated(rows, items, organizer.address) ?? rows)
        : rows;

    const after = answered(newest, rid, answer);

    return { after, row: after.find((row) => row.recurrenceId === rid) ?? own };
  }

  // Asked to one occurrence of a series that's there: it goes beside it.
  const series = rid === 0 ? undefined : masterOf(rows);
  const now = Date.now();

  const rowOf = (item: IcsEvent) =>
    ({
      ...invitedFields(item),
      id: NEW,
      calendarId,
      davName: series?.davName ?? null,
      uid: item.uid,
      recurrenceId: item.recurrenceId ?? 0,
      removed: [],
      lastEndAt: null,
      busy: series?.busy ?? item.busy,
      reminders:
        series?.reminders ??
        (event.reminders.length > 0
          ? [...event.reminders]
          : defaultReminders(event.allDay)),
      organizer,
      attendees: [
        ...item.attendees.map((guest) => ({
          address: guest.address,
          name: guest.name,
          status:
            guest.address === address ? answer : attendeeStatusOf(guest.status),
        })),
        // Asked through a group or an alias, the person isn't on the list.
        ...(item.attendees.some((guest) => guest.address === address)
          ? []
          : [{ address, name, status: answer }]),
      ],
      replyMailboxId: mailboxId,
      replyAddress: address,
      createdAt: now,
      updatedAt: now,
    }) satisfies EventRow;

  const row = rowOf(event);

  // Kept off the calendar when declined: but a series there would go on
  // showing the occurrence as it was, accepted (unless the person took it off).
  if (
    answer === "DECLINED" &&
    (series === undefined || series.removed.includes(rid))
  ) {
    return { after: rows, row };
  }

  if (rid !== 0) return { after: [...rows, row], row };

  // Asked to the whole event, after single occurrences of it: those it
  // doesn't change are the series' now.
  const staying = rows.filter((other) =>
    items.some((item) => item.recurrenceId === other.recurrenceId)
  );

  const made = items.flatMap((item) =>
    staying.some((other) => other.recurrenceId === item.recurrenceId)
      ? []
      : [rowOf(item)]
  );

  return { after: answered([...staying, ...made], 0, answer), row };
}

/**
 * The organizer's cancellation, of all of the event or (with RECURRENCE-ID)
 * one occurrence; an older one (lower SEQUENCE) than the event changes
 * nothing. The whole event's cancels each of its occurrences, also one
 * whose own SEQUENCE ran ahead of the series'.
 */
export function cancelled(
  rows: Rows,
  cancellation: Pick<IcsEvent, "recurrenceId" | "sequence">,
  from: string
) {
  const { recurrenceId: rid, sequence } = cancellation;
  const master = masterOf(rows);
  const own = rows.find((row) => row.recurrenceId === rid);
  // What the cancellation is measured against.
  const against = rid === null ? (master ?? rows[0]) : (own ?? master);

  if (
    !against ||
    against.organizer?.address !== from ||
    sequence < against.sequence
  ) {
    return null;
  }

  return rows.map((row) => {
    if (rid !== null && row !== against) return row;

    return rid !== null && !own
      ? { ...row, exdates: added(row.exdates, rid) }
      : {
          ...row,
          status: "cancelled" as const,
          sequence: Math.max(row.sequence, sequence),
        };
  });
}

/** Whether an event on the calendar is at the time an invitation gives it: only then is the answer to the one an answer to the other. */
export const atItsTime = (row: EventRow, item: IcsEvent) =>
  !rescheduled(row, { ...row, ...invitedFields(item) });

/** An event's fields as an organizer's file has them. */
const invitedFields = (item: IcsEvent) => ({
  ...clippedText(item),
  startAt: item.start,
  endAt: item.end,
  allDay: item.allDay,
  timeZone: item.timeZone,
  rrule: item.recurrenceId === null ? item.rrule : null,
  exdates: item.recurrenceId === null ? [...item.exdates] : [],
  status: item.status,
  sequence: item.sequence,
});

/**
 * An event's guests as the organizer lists them in `item`, with the
 * person's own answer from `row` (asked again when not `kept`). They stay
 * on it when the list has only the alias or group they were invited by.
 */
function guestsAfter(item: IcsEvent, row: EventRow, kept: boolean) {
  const own = row.attendees.find(
    (attendee) => attendee.address === row.replyAddress
  );

  const guests: StoredAttendee[] = item.attendees.map((attendee) => ({
    address: attendee.address,
    name: attendee.name,
    status:
      attendee.address === row.replyAddress && kept
        ? (own?.status ?? "NEEDS-ACTION")
        : attendeeStatusOf(attendee.status),
  }));

  if (own && !guests.some((guest) => guest.address === own.address)) {
    guests.push(kept ? own : { ...own, status: "NEEDS-ACTION" });
  }

  return guests;
}

/** Whether an occurrence's row is as its series has it: only an answer made it. */
const asSeries = (row: EventRow, master: EventRow) =>
  row.startAt === row.recurrenceId &&
  row.endAt - row.startAt === master.endAt - master.startAt &&
  row.allDay === master.allDay &&
  row.title === master.title &&
  row.description === master.description &&
  row.location === master.location &&
  row.status === master.status;

/** An accepted event's rows after a newer REQUEST; null when nothing in it is newer. */
export function updated(
  before: Rows,
  items: readonly IcsEvent[],
  from: string
) {
  const master = masterOf(before);
  let after = before;
  let applied = false;

  // Taken with the series in the same file, a day it changes isn't an old
  // one, though its SEQUENCE is behind: they may have been off both before.
  const whole = items.some(
    (item) =>
      item.recurrenceId === null &&
      master !== undefined &&
      item.sequence >= master.sequence
  );

  for (const item of items) {
    const rid = item.recurrenceId ?? 0;
    const row = before.find((candidate) => candidate.recurrenceId === rid);
    const base = row ?? (rid === 0 ? undefined : master);

    if (
      !base ||
      base.organizer?.address !== from ||
      (item.sequence < base.sequence && (row !== undefined || !whole)) ||
      (!row && base.removed.includes(rid))
    ) {
      continue;
    }

    const values = invitedFields(item);
    // What the person answered to: the row, or the occurrence as the series had it.
    const was = row ?? occurrenceOf(base, rid);

    const moved = rescheduled(was, { ...was, ...values });

    // What the person took off the series, of the starts it still has.
    const removed =
      rid === 0
        ? base.removed.filter((start) =>
            holds({ ...base, ...values, exdates: [] }, start)
          )
        : [];

    applied = true;
    after = withRow(after, {
      ...was,
      ...values,
      reminders: [...keptReminders(values.allDay, was)],
      exdates: [...new Set([...values.exdates, ...removed])],
      removed,
      // Their own answer stays unless the time moved.
      attendees: guestsAfter(item, base, !moved),
    });

    if (rid !== 0) continue;

    // The whole event, as the organizer has it now: an occurrence it no
    // longer changes is the series' again (RFC 5546 §2.1.5). But the
    // person's answer to one is theirs, not a change of the organizer's:
    // while the series stays where it was, so does the answer.
    const listed = new Set(items.map((other) => other.recurrenceId ?? 0));

    after = after.flatMap((other) => {
      if (listed.has(other.recurrenceId)) return [other];

      const answeredAlone =
        !moved &&
        asSeries(other, base) &&
        holds({ ...base, ...values }, other.recurrenceId);

      return answeredAlone
        ? [
            {
              ...other,
              title: values.title,
              description: values.description,
              location: values.location,
              status: values.status,
              attendees: guestsAfter(item, other, true),
              sequence: values.sequence,
            },
          ]
        : [];
    });
  }

  return applied ? after : null;
}
