import { createDb, createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { EditScope, InvitationAnswer } from "../shared/module.ts";
import { cancelBooking } from "./booking.ts";
import { guestMails, replyMails } from "./itip.ts";
import { mailboxAccessOf, mailInstalled } from "./mail.ts";
import { removalFits, removalOf } from "./removals.ts";
import { bookings, bookingTypes, calendars, events } from "./schema.ts";
import type { EventRow, StoredAttendee, StoredOrganizer } from "./schema.ts";
import {
  answeredBy,
  changedOccurrence,
  changedWhole,
  endedAt,
  masterOf,
  NEW,
  occurrenceOf,
  revised,
  seriesTimes,
  split,
  withoutOccurrence,
  withRow,
} from "./series.ts";
import type { Asked, Change, Rows, Shown } from "./series.ts";
import {
  CalendarError,
  checkFields,
  mergeGuests,
  ownCalendar,
  ownEvent,
  rowValues,
  seriesRows,
  setUp,
} from "./store.ts";
import type { EventFields } from "./store.ts";
import { resolveTarget } from "./target.ts";
import type { Target } from "./target.ts";
import { commit, fresh } from "./write.ts";

/**
 * Making, changing and deleting events, and answering invitations: who may,
 * and which change of series.ts it is.
 */

export type Actor = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
};

export type GuestInput = {
  readonly address: string;
  readonly name?: string | null | undefined;
};

export type EventInputFields = Partial<EventFields> &
  Pick<EventFields, "title" | "start" | "end" | "allDay" | "timeZone"> & {
    readonly calendarId: string;
    readonly guests?: readonly GuestInput[] | undefined;
    readonly mailboxId?: string | null | undefined;
    /** For an event made from something with its own identity, as a message; else a new one. */
    readonly uid?: string | undefined;
  };

const NEW_EVENT = { status: "confirmed", busy: true } as const;

/** What an event is made or changed to; a change that doesn't say keeps its status, and whether it's busy. */
const fieldsOf = (
  input: EventInputFields,
  current: Pick<EventFields, "status" | "busy"> = NEW_EVENT
) => ({
  title: input.title,
  description: input.description ?? "",
  location: input.location ?? "",
  start: input.start,
  end: input.end,
  allDay: input.allDay,
  timeZone: input.timeZone,
  rrule: input.rrule ?? null,
  status: input.status ?? current.status,
  busy: input.busy ?? current.busy,
  reminders: input.reminders ?? [],
});

/** The UID other calendars know the event by. */
export function newUid(env: Env) {
  const host = new URL(env.IDENTITY_PROVIDER_ORIGIN).hostname;

  return `${createId("evt").slice(4)}@${host}`;
}

/** Who sends the invitations: a mailbox the person may send from. */
async function organizerFor(
  env: Env,
  actor: Actor,
  mailboxId: string | null | undefined,
  guests: readonly StoredAttendee[],
  current: StoredOrganizer | null,
  /** The guests it had: with no one new to invite, it needs no address (a booking whose page emails no one). */
  had: readonly StoredAttendee[] = []
) {
  // Without guests it keeps who it was (to tell the ones taken off).
  if (guests.length === 0) return current;
  const id = mailboxId ?? current?.mailboxId ?? null;

  if (id === null) {
    const known = new Set(had.map((guest) => guest.address));

    if (guests.every((guest) => known.has(guest.address))) return current;

    throw new CalendarError(
      "BAD_REQUEST",
      "Pick the address invitations go out from"
    );
  }

  if (current?.mailboxId === id) return current;

  const access = await mailboxAccessOf(env, {
    userId: actor.id,
    mailboxId: id,
  });

  if (!access?.canSend) {
    throw new CalendarError(
      "FORBIDDEN",
      "You can't send invitations from this address"
    );
  }

  return {
    address: access.address.toLowerCase(),
    name: access.personal ? actor.name : access.name,
    mailboxId: id,
  };
}

/**
 * Saves changes of events the person organizes and tells the guests.
 * Refused, with nothing saved, when guests would hear of it from a mailbox
 * the person can't send from any more: they'd never know.
 */
async function commitOwn(
  env: Env,
  actor: Actor,
  asked: readonly Change[],
  notify: boolean
) {
  const changes = asked.map(revised);

  const mails = (done: readonly Change[]) =>
    notify && mailInstalled()
      ? done.flatMap((change) => guestMails(actor.id, change))
      : [];

  const senders = new Map(
    mails(changes).map((mail) => [mail.mailboxId, mail.events[0]?.organizer])
  );

  await Promise.all(
    [...senders].map(async ([mailboxId, sender]) => {
      const access = await mailboxAccessOf(env, {
        userId: actor.id,
        mailboxId,
      });

      if (!access?.canSend) {
        throw new CalendarError(
          "FORBIDDEN",
          `You can't send from ${sender?.address ?? "this address"} any more, so the guests wouldn't hear of this. Pick another address, or don't email the guests.`
        );
      }
    })
  );

  return (await commit(env, { changes, mails })).saved;
}

export async function createEvent(
  env: Env,
  actor: Actor,
  input: EventInputFields,
  notify = true
) {
  const db = createDb(env.DB);
  await setUp(db, actor.id);
  await ownCalendar(db, actor.id, input.calendarId);
  const values = rowValues(fieldsOf(input));

  const attendees = mergeGuests([], input.guests ?? []).filter(
    (attendee) => attendee.address !== actor.email.toLowerCase()
  );

  const now = Date.now();

  const made: EventRow = {
    ...values,
    id: NEW,
    calendarId: input.calendarId,
    uid: input.uid ?? newUid(env),
    recurrenceId: 0,
    exdates: [],
    removed: [],
    sequence: 0,
    organizer: await organizerFor(env, actor, input.mailboxId, attendees, null),
    attendees,
    replyMailboxId: null,
    replyAddress: null,
    davName: null,
    createdAt: now,
    updatedAt: now,
  };

  const saved = await commitOwn(
    env,
    actor,
    [{ before: [], after: [made] }],
    notify
  );

  const row = saved[0]?.after[0];

  if (!row) throw new Error("The event made has its row");

  return row;
}

export type EventChangeInput = EventInputFields & {
  readonly scope?: EditScope | undefined;
  readonly occurrence?: number | null | undefined;
};

/**
 * Refuses a move to a calendar that has an event of the same UID already,
 * as the same file imported (or put over CalDAV) into two calendars has.
 */
async function uidFree(db: Database, calendarId: string, uid: string) {
  const [there] = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.calendarId, calendarId), eq(events.uid, uid)))
    .limit(1);

  if (there) {
    throw new CalendarError("CONFLICT", "That calendar already has this event");
  }
}

/** An invitation the person got: only their own reminders, busy time and calendar change, on all of it. */
async function changeInvitation(
  env: Env,
  db: Database,
  { rows, row }: Target,
  actor: Actor,
  change: EventChangeInput
) {
  if (change.calendarId !== row.calendarId) {
    await ownCalendar(db, actor.id, change.calendarId);
    await uidFree(db, change.calendarId, row.uid);
  }

  const reminders = [...new Set(change.reminders ?? row.reminders)].sort(
    (a, b) => a - b
  );

  const after = rows.map((item) => ({
    ...item,
    calendarId: change.calendarId,
    reminders,
    busy: change.busy ?? row.busy,
  }));

  await commit(env, { changes: [{ before: rows, after }] });

  return row.id;
}

/** What a change makes of the event it's for, and of another when a series is split. */
function planned(env: Env, target: Target, asked: Asked) {
  const { rows, row } = target;

  const at = (shown: Shown, from?: number) => {
    const times = seriesTimes(
      row,
      shown,
      { ...asked, start: asked.startAt, end: asked.endAt },
      from
    );

    return { ...asked, startAt: times.start, endAt: times.end };
  };

  switch (target.kind) {
    case "event": {
      return [
        {
          before: rows,
          after:
            row.recurrenceId === 0
              ? changedWhole(rows, asked)
              : changedOccurrence(rows, row.recurrenceId, asked),
        },
      ] satisfies Change[];
    }

    case "occurrence": {
      return [
        {
          before: rows,
          after: changedOccurrence(rows, target.occurrence, asked),
        },
      ] satisfies Change[];
    }

    case "following": {
      return split(
        rows,
        target.occurrence,
        at(target.shown, target.occurrence),
        newUid(env)
      );
    }

    // Picked on an occurrence, it moves by as much as that occurrence did.
    default: {
      return [
        {
          before: rows,
          after: changedWhole(
            rows,
            target.shown === null ? asked : at(target.shown)
          ),
        },
      ] satisfies Change[];
    }
  }
}

/**
 * Changes an event. For a series, `scope` says which occurrences: "this"
 * one (an override of `occurrence`), "following" (the series is split
 * there) or "all" (the series moves by as much as the occurrence did).
 * What it's for is worked out once, by `resolveTarget`.
 */
export const changeEvent = (
  env: Env,
  actor: Actor,
  eventId: string,
  change: EventChangeInput,
  notify = true
) => fresh(() => changeOnce(env, actor, eventId, change, notify));

async function changeOnce(
  env: Env,
  actor: Actor,
  eventId: string,
  change: EventChangeInput,
  notify: boolean
) {
  const db = createDb(env.DB);
  const { event: named } = await ownEvent(db, actor.id, eventId);
  const target = await resolveTarget(db, named, change);
  const { row } = target;

  if (row.replyAddress !== null) {
    return changeInvitation(env, db, target, actor, change);
  }

  // What's changed, as it is: the occurrence's own row, once it has one.
  const before = target.kind === "occurrence" ? (target.override ?? row) : row;
  const fields = fieldsOf(change, before);

  // Refused before anything is worked out from it, or written.
  checkFields(fields);

  // Cancelling a booked event cancels its booking, which tells the guest
  // (not one repeat of it, if the host made it repeat).
  if (
    (target.kind === "event" || target.kind === "series") &&
    change.status === "cancelled" &&
    row.status !== "cancelled" &&
    (await cancelBookingOf(env, db, [row]))
  ) {
    return row.id;
  }

  if (change.calendarId !== row.calendarId) {
    if (target.kind === "occurrence") {
      throw new CalendarError(
        "BAD_REQUEST",
        "One event of a series can't move to another calendar: move the whole series"
      );
    }

    await ownCalendar(db, actor.id, change.calendarId);

    // From an occurrence on is a new event, with its own UID.
    if (target.kind !== "following") {
      await uidFree(db, change.calendarId, row.uid);
    }
  }

  const attendees = mergeGuests(
    before.attendees,
    change.guests ?? before.attendees
  ).filter((attendee) => attendee.address !== actor.email.toLowerCase());

  const organizer = await organizerFor(
    env,
    actor,
    change.mailboxId,
    attendees,
    before.organizer ?? null,
    before.attendees
  );

  const changes = planned(env, target, {
    ...rowValues(fields),
    calendarId: change.calendarId,
    organizer,
    attendees,
  });

  const saved = await commitOwn(env, actor, changes, notify);

  // The new series' from an occurrence on, or the occurrence's own row.
  if (target.kind === "following") return saved.at(-1)?.after[0]?.id ?? row.id;

  return target.kind === "occurrence"
    ? (saved[0]?.after.find((item) => item.recurrenceId === target.occurrence)
        ?.id ?? row.id)
    : row.id;
}

export type RemoveOptions = {
  readonly scope?: EditScope | undefined;
  readonly occurrence?: number | null | undefined;
  readonly notify?: boolean | undefined;
};

/** The event's rows once what a target names is deleted. */
function remaining(target: Target) {
  const { rows, row } = target;

  if (target.kind === "occurrence") {
    return withoutOccurrence(rows, target.occurrence);
  }

  if (target.kind === "following") return endedAt(rows, target.occurrence);

  // A lone occurrence goes alone: others of its event are events of their own.
  return target.kind === "event" && row.recurrenceId !== 0
    ? rows.filter((item) => item.id !== row.id)
    : [];
}

/** Whether taking an invitation's row off the calendar is an answer its organizer doesn't have yet. */
const declines = (row: EventRow) =>
  row.status !== "cancelled" &&
  row.replyMailboxId !== null &&
  row.attendees.some(
    (guest) => guest.address === row.replyAddress && guest.status !== "DECLINED"
  );

/**
 * Deletes an event, one occurrence of a series, or a series from an
 * occurrence on. An invitation is declined with it; "from here on" of one
 * isn't the person's to decide, so it's refused.
 */
export const removeEvent = (
  env: Env,
  actor: Actor,
  eventId: string,
  options: RemoveOptions = {}
) => fresh(() => removeOnce(env, actor, eventId, options));

async function removeOnce(
  env: Env,
  actor: Actor,
  eventId: string,
  options: RemoveOptions
) {
  const db = createDb(env.DB);
  const { event: named } = await ownEvent(db, actor.id, eventId);
  const target = await resolveTarget(db, named, options);
  const { rows, row } = target;
  const notify = options.notify ?? true;

  // Booked from the person's page: deleting it cancels the booking, which
  // tells the guest (not one repeat of it, if the host made it repeat).
  if (
    (target.kind === "event" || target.kind === "series") &&
    (await cancelBookingOf(env, db, [row]))
  ) {
    return;
  }

  const change = { before: rows, after: remaining(target) };

  if (row.replyAddress === null) {
    await commitOwn(env, actor, [change], notify);

    return;
  }

  if (target.kind === "following") {
    throw new CalendarError(
      "BAD_REQUEST",
      "Remove one event or the whole series: the organizer decides when it ends"
    );
  }

  const gone =
    target.kind === "occurrence"
      ? (target.override ?? occurrenceOf(row, target.occurrence))
      : row;

  await commit(env, {
    changes: [change],
    mails: () =>
      notify && declines(gone)
        ? replyMails(actor, gone, "DECLINED", masterOf(rows))
        : [],
  });
}

/** Cancels the confirmed booking of an event, if it has one. */
export async function cancelBookingOf(
  env: Env,
  db: Database,
  rows: readonly EventRow[]
) {
  const booked = await bookingOf(db, rows);

  if (booked?.status !== "confirmed") return false;
  await cancelBooking(env, booked.id, "host");

  return true;
}

/** The booking an event is for, if any. */
async function bookingOf(db: Database, rows: readonly EventRow[]) {
  const master = rows.find((row) => row.recurrenceId === 0) ?? rows[0];

  if (!master) return null;

  const [booked] = await db
    .select({ id: bookings.id, status: bookings.status })
    .from(bookings)
    .where(eq(bookings.eventId, master.id))
    .limit(1);

  return booked ?? null;
}

/** The invitations among an event's rows whose organizers hear when it's deleted: the event's own, or each lone occurrence's. */
function toDecline(rows: Rows) {
  const master = masterOf(rows);

  return (master ? [master] : rows).filter(
    (row) => row.replyAddress !== null && declines(row)
  );
}

/**
 * Whether deleting a whole event (its rows) tells anyone: its booking's
 * guest, its guests, or the organizer of an invitation not yet declined.
 */
export async function removalTells(db: Database, rows: Rows) {
  return (
    (await bookingOf(db, rows))?.status === "confirmed" ||
    toDecline(rows).length > 0 ||
    rows.some(
      (row) => Boolean(row.organizer?.mailboxId) && row.attendees.length > 0
    )
  );
}

/** Deletes a whole event, telling what deleting it tells. */
export const removeWhole = (env: Env, actor: Actor, rows: Rows) =>
  tellRemoval(env, actor, rows, { still: true });

/**
 * Tells what deleting a whole event tells: the booking is cancelled (the
 * guest hears of it), guests get a CANCEL, an invitation's organizer a
 * decline. The rows are gone already, unless `still` there to delete.
 * `also` is done with it, or not at all.
 */
export async function tellRemoval(
  env: Env,
  actor: Actor,
  rows: Rows,
  {
    still = false,
    also = [],
  }: {
    readonly still?: boolean;
    readonly also?: readonly BatchItem<"sqlite">[];
  }
) {
  const booked = await bookingOf(createDb(env.DB), rows);

  if (booked?.status === "confirmed") {
    await cancelBooking(env, booked.id, "host", { removed: rows, also });

    return;
  }

  await commit(env, {
    changes: still ? [{ before: rows, after: [] }] : [],
    // A booking cancelled already told its guests.
    mails: () =>
      booked
        ? []
        : [
            ...toDecline(rows).flatMap((row) =>
              replyMails(actor, row, "DECLINED")
            ),
            ...guestMails(actor.id, { before: rows, after: [] }),
          ],
    also,
  });
}

/**
 * Deletes a calendar and its events. Those still to come that others know
 * of are deleted one by one first, as in the app: guests and booking
 * guests hear of it, invitations are declined. A calendar booking pages
 * put bookings on stays until they put them elsewhere.
 */
export async function deleteCalendar(
  env: Env,
  actor: Actor,
  calendarId: string
) {
  const db = createDb(env.DB);
  await ownCalendar(db, actor.id, calendarId);
  const prefs = await setUp(db, actor.id);

  if (prefs.defaultCalendarId === calendarId) {
    throw new CalendarError(
      "BAD_REQUEST",
      "Your default calendar can't be deleted. Make another one the default first."
    );
  }

  const [type] = await db
    .select({ title: bookingTypes.title })
    .from(bookingTypes)
    .where(eq(bookingTypes.calendarId, calendarId))
    .limit(1);

  if (type) {
    throw new CalendarError(
      "BAD_REQUEST",
      `Bookings of “${type.title}” go on this calendar. Pick another calendar for it first.`
    );
  }

  const now = Date.now();

  const coming = await db
    .selectDistinct({ uid: events.uid })
    .from(events)
    .where(
      and(
        eq(events.calendarId, calendarId),
        or(isNull(events.lastEndAt), gt(events.lastEndAt, now))
      )
    );

  // Each with its changed occurrences, as the notices name them.
  const all = await Promise.all(
    coming.map(({ uid }) => seriesRows(db, calendarId, uid))
  );

  const told = (
    await Promise.all(
      all.map(async (rows) => ((await removalTells(db, rows)) ? rows : null))
    )
  ).filter((rows) => rows !== null);

  // Told by the minute job (removals.ts), a few at a time: a calendar of
  // many meetings is more mail than one request may send.
  const kept = told.filter((rows) => removalFits(rows));
  const statements = kept.map((rows) => removalOf(db, actor.id, rows, now));

  for (let index = 0; index < statements.length; index += 50) {
    const [first, ...rest] = statements.slice(index, index + 50);

    // oxlint-disable-next-line eslint/no-await-in-loop -- in parts, one after another
    if (first) await db.batch([first, ...rest]);
  }

  // Too big to keep: told now.
  for (const rows of told.filter((item) => !removalFits(item))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each emails; one after another
    await removeWhole(env, actor, rows);
  }

  await db.delete(calendars).where(eq(calendars.id, calendarId));
}

/** The person's answer to an invitation on their calendar, sent to its organizer. */
export const answerEvent = (
  env: Env,
  actor: Actor,
  eventId: string,
  answer: InvitationAnswer,
  options: AnswerOptions = {}
) => fresh(() => answerOnce(env, actor, eventId, answer, options));

type AnswerOptions = {
  readonly scope?: "this" | "all" | undefined;
  readonly occurrence?: number | null | undefined;
};

async function answerOnce(
  env: Env,
  actor: Actor,
  eventId: string,
  answer: InvitationAnswer,
  options: AnswerOptions
) {
  const db = createDb(env.DB);
  const { event: named } = await ownEvent(db, actor.id, eventId);
  const target = await resolveTarget(db, named, options);
  const { rows, row } = target;

  if (row.replyAddress === null) {
    throw new CalendarError("BAD_REQUEST", "You organize this event");
  }

  // An answer to the whole event is each occurrence's too; each keeps its own guests.
  const one =
    target.kind === "occurrence"
      ? (target.override ?? occurrenceOf(row, target.occurrence))
      : target.kind === "event"
        ? row
        : null;

  const after =
    one === null
      ? rows.map((item) => answeredBy(item, item.replyAddress, answer))
      : withRow(rows, answeredBy(one, one.replyAddress, answer));

  const { refused } = await commit(env, {
    changes: [{ before: rows, after }],
    mails: () =>
      replyMails(
        actor,
        answeredBy(one ?? row, row.replyAddress, answer),
        answer,
        masterOf(rows)
      ),
  });

  if (refused[0]) throw new CalendarError("FORBIDDEN", refused[0]);
}
