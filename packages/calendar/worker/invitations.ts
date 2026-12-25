import { createDb } from "@open-workspace/core/module";
import { and, eq, inArray } from "drizzle-orm";

import type { Invitation } from "../shared/api.ts";
import { attendeeStatusOf } from "../shared/module.ts";
import type { InvitationAnswer } from "../shared/module.ts";
import { startsBetween } from "../shared/recurrence.ts";
import { DAY_MS } from "../shared/time.ts";
import type { Actor } from "./events.ts";
import { answerOf } from "./hearing.ts";
import type { IcsEvent } from "./ics.ts";
import { replyMails } from "./itip.ts";
import { calendarFile, itipMethod } from "./mail-file.ts";
import { mailboxAccessOf } from "./mail.ts";
import { accepted, atItsTime } from "./scheduling.ts";
import { calendars, events, invitations } from "./schema.ts";
import type { EventRow } from "./schema.ts";
import { lastEnd, masterOf, recurring } from "./series.ts";
import { standingOf } from "./standing.ts";
import type { Message } from "./standing.ts";
import {
  CalendarError,
  conflicts,
  dayStart,
  seriesRows,
  setUp,
} from "./store.ts";
import { commit, fresh } from "./write.ts";

/**
 * The card above a message that carries an invitation: what it is, whether
 * it clashes with the person's day, and their answer, which puts the event
 * on their calendar and tells the organizer.
 */

type Stored = Omit<Message, "method"> & {
  /** COUNTER: a guest proposes another time, which only its card says. */
  method: Message["method"] | "COUNTER";
  event: IcsEvent;
  /** The changed occurrences the file carries with it. */
  overrides: readonly IcsEvent[];
  answer: string | null;
  /** It came just now, and its event hasn't run yet. */
  arriving: boolean;
};

/** How long a message's event has to run before the card says what it can without it. */
const ARRIVING_MS = 60_000;

/** Whether a message came so lately that its event may still have to run. */
export const justArrived = (receivedAt: number) =>
  Math.abs(Date.now() - receivedAt) < ARRIVING_MS;

/** The invitation a message carries: as stored when it arrived, or read now if its event hasn't run (or never will: imported mail). */
async function load(env: Env, mailboxId: string, messageId: string) {
  const db = createDb(env.DB);

  const [row] = await db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, mailboxId),
        eq(invitations.messageId, messageId)
      )
    );

  if (row) {
    return { ...row, arriving: false } satisfies Stored;
  }

  const file = await calendarFile(env, { mailboxId, messageId });

  const method =
    file?.method === "COUNTER" ? file.method : itipMethod(file?.method ?? null);

  if (!file || method === null) return null;

  if (file.unreadable) {
    throw new CalendarError("BAD_REQUEST", "This invitation can't be read");
  }

  if (!file.main) return null;
  const { main, overrides, from, receivedAt } = file;

  return {
    method,
    event: main,
    overrides,
    fromAddress: from,
    verified: false,
    applied: false,
    answer: null,
    recurrenceId: main.recurrenceId ?? 0,
    sequence: main.sequence,
    createdAt: Date.now(),
    arriving: method !== "COUNTER" && justArrived(receivedAt),
  } satisfies Stored;
}

/** The person's event for an invitation that came to a mailbox. */
async function acceptedEvent(
  env: Env,
  userId: string,
  mailboxId: string,
  event: IcsEvent
) {
  const db = createDb(env.DB);

  const own = await db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerUserId, userId));

  if (own.length === 0) return null;

  const [row] = await db
    .select()
    .from(events)
    .where(
      and(
        inArray(
          events.calendarId,
          own.map((calendar) => calendar.id)
        ),
        eq(events.uid, event.uid),
        eq(events.recurrenceId, event.recurrenceId ?? 0)
      )
    );

  return row ?? null;
}

/** Where a message stands among what its mailbox got for the event (standing.ts). */
async function stateOf(
  db: ReturnType<typeof createDb>,
  mailboxId: string,
  stored: Message & { readonly event: IcsEvent },
  mine: EventRow | null
) {
  const others = await db
    .select({
      method: invitations.method,
      recurrenceId: invitations.recurrenceId,
      sequence: invitations.sequence,
      fromAddress: invitations.fromAddress,
      verified: invitations.verified,
      applied: invitations.applied,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, mailboxId),
        eq(invitations.uid, stored.event.uid)
      )
    );

  return standingOf(stored, stored.event, others, mine);
}

/** How many of a series' coming occurrences the card checks for clashes. */
const CHECKED_OCCURRENCES = 5;

/**
 * What the person has on at the invitation's time: for a series, at its
 * next few occurrences, as the first may be long past.
 */
async function clashesOf(
  db: ReturnType<typeof createDb>,
  userId: string,
  event: IcsEvent,
  now: number
) {
  const series = event.rrule
    ? recurring(
        {
          startAt: event.start,
          timeZone: event.timeZone,
          allDay: event.allDay,
        },
        event.rrule
      )
    : null;

  const duration = event.end - event.start;
  const { timeZone } = await setUp(db, userId);

  const instant = (ms: number) => (event.allDay ? dayStart(ms, timeZone) : ms);

  const starts = series
    ? startsBetween(
        series,
        now - duration,
        Math.max(now, event.start) + 366 * DAY_MS
      )
        .filter((start) => !event.exdates.includes(start))
        .slice(0, CHECKED_OCCURRENCES)
    : [event.start];

  const found = await Promise.all(
    starts.map((start) =>
      conflicts(db, userId, instant(start), instant(start + duration), {
        uid: event.uid,
      })
    )
  );

  return found.flat();
}

/** Whether an event (all of a series) has ended: an all-day one at midnight where the person is. */
async function ended(
  db: ReturnType<typeof createDb>,
  userId: string,
  event: IcsEvent,
  now: number
) {
  const last = lastEnd({ ...event, startAt: event.start, endAt: event.end });

  if (last === null || !event.allDay) return last !== null && last <= now;
  const { timeZone } = await setUp(db, userId);

  return dayStart(last, timeZone) <= now;
}

export async function invitationCard(
  env: Env,
  actor: Actor,
  mailboxId: string,
  messageId: string
) {
  const access = await mailboxAccessOf(env, { userId: actor.id, mailboxId });

  if (!access) throw new CalendarError("NOT_FOUND", "Message not found");
  const stored = await load(env, mailboxId, messageId);

  if (!stored) return null;
  const db = createDb(env.DB);
  const { event, method } = stored;
  const mine = await acceptedEvent(env, actor.id, mailboxId, event);

  const state = stored.arriving
    ? "arriving"
    : method === "COUNTER"
      ? "open"
      : await stateOf(db, mailboxId, { ...stored, method }, mine);

  const now = Date.now();
  const over = await ended(db, actor.id, event, now);
  const address = access.address.toLowerCase();

  const replied =
    stored.method === "REPLY"
      ? (event.attendees.find(
          (attendee) => attendee.address === stored.fromAddress
        )?.status ?? null)
      : ((mine && atItsTime(mine, event) ? answerOf(mine) : null) ??
        stored.answer);

  const clashes =
    (method === "REQUEST" || method === "COUNTER") && state === "open" && !over
      ? await clashesOf(db, actor.id, event, now)
      : [];

  return {
    method,
    title: event.title,
    location: event.location,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timeZone: event.timeZone,
    rrule: event.rrule,
    organizer: event.organizer,
    // Who proposes another time, first.
    attendees: (method === "COUNTER"
      ? event.attendees.toSorted(
          (a, b) =>
            Number(b.address === stored.fromAddress) -
            Number(a.address === stored.fromAddress)
        )
      : event.attendees
    ).map((attendee) => ({
      address: attendee.address,
      name: attendee.name,
      status:
        attendee.address === address && replied && stored.method === "REQUEST"
          ? attendeeStatusOf(replied)
          : attendeeStatusOf(attendee.status),
    })),
    answer: replied === null ? null : attendeeStatusOf(replied),
    eventId: mine?.id ?? null,
    conflicts: clashes.slice(0, 5).map((item) => ({
      title: item.row.title,
      start: item.start,
      end: item.end,
      allDay: item.row.allDay,
    })),
    state,
    over,
    canAnswer:
      stored.method === "REQUEST" &&
      state === "open" &&
      !over &&
      access.canSend &&
      event.organizer !== null,
  } satisfies Invitation;
}

/**
 * Answers an invitation from the mailbox it came to: the event goes on the
 * person's default calendar (a decline keeps it off, or marks the one
 * there), and a REPLY goes to the organizer.
 */
export const answerInvitation = (env: Env, actor: Actor, input: AnswerInput) =>
  fresh(() => answerOnce(env, actor, input));

type AnswerInput = {
  mailboxId: string;
  messageId: string;
  answer: InvitationAnswer;
};

async function answerOnce(env: Env, actor: Actor, input: AnswerInput) {
  const access = await mailboxAccessOf(env, {
    userId: actor.id,
    mailboxId: input.mailboxId,
  });

  if (!access) throw new CalendarError("NOT_FOUND", "Message not found");

  if (!access.canSend) {
    throw new CalendarError("FORBIDDEN", "You can't answer from this address");
  }

  const stored = await load(env, input.mailboxId, input.messageId);

  const invited = stored?.method === "REQUEST" ? stored.event.organizer : null;

  if (!stored || !invited) {
    throw new CalendarError(
      "BAD_REQUEST",
      "This message has no invitation to answer"
    );
  }

  const db = createDb(env.DB);
  const { event } = stored;

  const row = await acceptedEvent(env, actor.id, input.mailboxId, event);

  const state = await stateOf(
    db,
    input.mailboxId,
    { ...stored, method: "REQUEST" },
    row
  );

  if (state === "cancelled") {
    throw new CalendarError("CONFLICT", "The organizer cancelled this event.");
  }

  // An answer goes to the latest version: an older one's time may be gone.
  if (state !== "open") {
    throw new CalendarError(
      "CONFLICT",
      "A newer invitation came for this event. Answer that one."
    );
  }

  const organizer = {
    address: invited.address,
    name: invited.name,
    mailboxId: null,
  };

  const address = access.address.toLowerCase();
  const prefs = await setUp(db, actor.id);

  // Asked to one occurrence that has no row yet, of a series that's there.
  const series =
    row === null && event.recurrenceId !== null
      ? await acceptedEvent(env, actor.id, input.mailboxId, {
          ...event,
          recurrenceId: null,
        })
      : null;

  const there = row ?? series;

  if (there && there.replyMailboxId === null) {
    throw new CalendarError(
      "CONFLICT",
      "This invitation is for an event you organize"
    );
  }

  if (there && there.organizer?.address !== organizer.address) {
    // Someone else's invitation can't take over an event on the calendar.
    throw new CalendarError(
      "CONFLICT",
      "An event with this invitation's id is already on your calendar"
    );
  }

  const calendarId = there?.calendarId ?? prefs.defaultCalendarId ?? "";
  const before = await seriesRows(db, calendarId, event.uid);

  // The event, with the occurrences the invitation changed.
  const { after, row: answer } = accepted(
    before,
    event.recurrenceId === null ? [event, ...stored.overrides] : [event],
    {
      organizer,
      address,
      name: access.personal ? actor.name : access.name,
      mailboxId: input.mailboxId,
      calendarId,
    },
    input.answer
  );

  const { saved, refused } = await commit(env, {
    changes: [{ before, after }],
    // A decline without an event on the calendar still tells the organizer.
    mails: () => replyMails(actor, answer, input.answer, masterOf(before)),
    also: [
      db
        .update(invitations)
        .set({ answer: input.answer })
        .where(
          and(
            eq(invitations.mailboxId, input.mailboxId),
            eq(invitations.messageId, input.messageId)
          )
        ),
    ],
  });

  if (refused[0]) throw new CalendarError("FORBIDDEN", refused[0]);

  return (
    saved[0]?.after.find((item) => item.recurrenceId === answer.recurrenceId)
      ?.id ?? null
  );
}
