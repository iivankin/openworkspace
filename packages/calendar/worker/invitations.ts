import { createDb } from "@open-workspace/core/module";
import { and, desc, eq, gt, gte, inArray } from "drizzle-orm";
import PostalMime from "postal-mime";

import type { Invitation } from "../shared/api.ts";
import { attendeeStatusOf } from "../shared/module.ts";
import type { InvitationAnswer } from "../shared/module.ts";
import { startsBetween } from "../shared/recurrence.ts";
import { DAY_MS } from "../shared/time.ts";
import type { Actor } from "./events.ts";
import { mainAndOverrides, MAX_ICS_BYTES, readCalendar } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import { invitedFields, updated } from "./inbound.ts";
import { replyMails } from "./itip.ts";
import { mailboxAccessOf, readReceivedMessage } from "./mail.ts";
import { calendars, events, invitations } from "./schema.ts";
import type { EventRow } from "./schema.ts";
import { answeredBy, NEW, recurring } from "./series.ts";
import type { Rows } from "./series.ts";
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

type Stored = {
  method: "REQUEST" | "REPLY" | "CANCEL";
  event: IcsEvent;
  /** The changed occurrences the file carries with it. */
  overrides: readonly IcsEvent[];
  fromAddress: string | null;
  verified: boolean;
  applied: boolean;
  answer: string | null;
  sequence: number;
};

/** The invitation a message carries: as stored when it arrived, or read now if its event hasn't run yet. */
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
    return {
      method: row.method,
      event: row.event,
      overrides: row.overrides,
      fromAddress: row.fromAddress,
      verified: row.verified,
      applied: row.applied,
      answer: row.answer,
      sequence: row.sequence,
    } satisfies Stored;
  }

  const raw = await readReceivedMessage(env, { mailboxId, messageId });

  if (!raw) return null;

  const parsed = await PostalMime.parse(raw, {
    attachmentEncoding: "arraybuffer",
  });

  const part = parsed.attachments.find(
    (attachment) =>
      attachment.mimeType.toLowerCase().startsWith("text/calendar") ||
      (attachment.filename ?? "").toLowerCase().endsWith(".ics")
  );

  if (!part) return null;

  const text =
    part.content instanceof ArrayBuffer || ArrayBuffer.isView(part.content)
      ? new TextDecoder().decode(part.content)
      : part.content;

  const calendar = text.length > MAX_ICS_BYTES ? null : readCalendar(text);
  const method = calendar?.method;
  const { main, overrides } = mainAndOverrides(calendar?.events ?? []);

  if (
    !main ||
    (method !== "REQUEST" && method !== "REPLY" && method !== "CANCEL")
  ) {
    return null;
  }

  return {
    method,
    event: main,
    overrides,
    fromAddress: parsed.from?.address?.toLowerCase() ?? null,
    verified: false,
    applied: false,
    answer: null,
    sequence: main.sequence,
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

/**
 * The organizer's cancellation of an invitation (of the whole event or the
 * same occurrence, not older than it), from the organizer as DMARC vouches,
 * whether or not the event was on a calendar. One occurrence called off,
 * or an event cancelled and then asked to again, leaves it standing.
 */
async function cancellationOf(
  db: ReturnType<typeof createDb>,
  mailboxId: string,
  event: IcsEvent,
  sequence: number
) {
  const [found] = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, mailboxId),
        eq(invitations.uid, event.uid),
        eq(invitations.method, "CANCEL"),
        eq(invitations.verified, true),
        eq(invitations.fromAddress, event.organizer?.address ?? ""),
        inArray(invitations.recurrenceId, [0, event.recurrenceId ?? 0]),
        gte(invitations.sequence, sequence)
      )
    )
    .limit(1);

  return found;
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
    ? startsBetween(series, now - duration, now + 366 * DAY_MS)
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
  const { event } = stored;
  const mine = await acceptedEvent(env, actor.id, mailboxId, event);

  const [newer] = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, mailboxId),
        eq(invitations.uid, event.uid),
        eq(invitations.recurrenceId, event.recurrenceId ?? 0),
        gt(invitations.sequence, stored.sequence)
      )
    )
    .orderBy(desc(invitations.sequence))
    .limit(1);

  const cancelled = await cancellationOf(db, mailboxId, event, stored.sequence);

  const address = access.address.toLowerCase();

  const answerOf = (row: EventRow | null) =>
    row?.attendees.find((attendee) => attendee.address === row.replyAddress)
      ?.status ?? null;

  const replied =
    stored.method === "REPLY"
      ? (event.attendees.find(
          (attendee) => attendee.address === stored.fromAddress
        )?.status ?? null)
      : (answerOf(mine) ?? stored.answer);

  const isCancelled =
    stored.method === "CANCEL" ||
    event.status === "cancelled" ||
    cancelled !== undefined ||
    mine?.status === "cancelled";

  const clashes =
    stored.method === "REQUEST" && !isCancelled
      ? await clashesOf(db, actor.id, event, Date.now())
      : [];

  return {
    method: stored.method,
    title: event.title,
    location: event.location,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timeZone: event.timeZone,
    rrule: event.rrule,
    organizer: event.organizer,
    attendees: event.attendees.map((attendee) => ({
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
    })),
    outdated: newer !== undefined,
    cancelled: isCancelled,
    canAnswer:
      stored.method === "REQUEST" &&
      access.canSend &&
      event.organizer !== null &&
      !isCancelled &&
      newer === undefined,
    unverified: stored.method !== "REQUEST" && !stored.applied,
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

  // An answer goes to the latest version: an older one's time may be gone.
  const [newer] = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, input.mailboxId),
        eq(invitations.uid, event.uid),
        eq(invitations.recurrenceId, event.recurrenceId ?? 0),
        gt(invitations.sequence, stored.sequence)
      )
    )
    .limit(1);

  if (newer) {
    throw new CalendarError(
      "CONFLICT",
      "A newer invitation came for this event. Answer that one."
    );
  }

  if (await cancellationOf(db, input.mailboxId, event, stored.sequence)) {
    throw new CalendarError("CONFLICT", "The organizer cancelled this event.");
  }

  const organizer = {
    address: invited.address,
    name: invited.name,
    mailboxId: null,
  };

  const address = access.address.toLowerCase();
  const prefs = await setUp(db, actor.id);
  const row = await acceptedEvent(env, actor.id, input.mailboxId, event);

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

  const attendees = event.attendees.map((attendee) => ({
    address: attendee.address,
    name: attendee.name,
    status:
      attendee.address === address
        ? input.answer
        : attendeeStatusOf(attendee.status),
  }));

  if (!attendees.some((attendee) => attendee.address === address)) {
    attendees.push({
      address,
      name: access.personal ? actor.name : access.name,
      status: input.answer,
    });
  }

  const now = Date.now();
  const calendarId = there?.calendarId ?? prefs.defaultCalendarId ?? "";

  // The event, and the occurrences the invitation changed, each a row.
  const items =
    event.recurrenceId === null ? [event, ...stored.overrides] : [event];

  /** The invitation, or an occurrence it changed, as a row. */
  const rowOf = (item: IcsEvent) =>
    ({
      ...invitedFields(item),
      id: NEW,
      // Beside its series, wherever the person keeps it.
      calendarId,
      davName: series?.davName ?? null,
      uid: item.uid,
      recurrenceId: item.recurrenceId ?? 0,
      removed: [],
      lastEndAt: null,
      busy: series?.busy ?? item.busy,
      reminders:
        series?.reminders ??
        (event.reminders.length > 0 ? [...event.reminders] : [10]),
      organizer,
      attendees:
        item === event
          ? attendees
          : item.attendees.map((attendee) => ({
              address: attendee.address,
              name: attendee.name,
              status:
                attendee.address === address
                  ? input.answer
                  : attendeeStatusOf(attendee.status),
            })),
      replyMailboxId: input.mailboxId,
      replyAddress: address,
      createdAt: now,
      updatedAt: now,
    }) satisfies EventRow;

  const before = await seriesRows(db, calendarId, event.uid);
  const rid = event.recurrenceId ?? 0;

  const answeredRows = (rows: Rows) =>
    rows.map((item) => {
      // An answer to the whole event is each occurrence's too.
      if (rid !== 0 && item.recurrenceId !== rid) return item;

      return item.recurrenceId === rid &&
        !item.attendees.some((guest) => guest.address === address)
        ? { ...item, attendees }
        : answeredBy(item, address, input.answer);
    });

  // A newer version than the calendar has, which its sender's domain didn't
  // vouch for when it came: the person answers it, so it's theirs to take.
  const newest =
    row !== null && event.sequence > row.sequence
      ? (updated(before, items, organizer.address) ?? before)
      : before;

  // Kept off the calendar when declined: but a series there would go on
  // showing the occurrence as it was, accepted (unless the person took it off).
  const keeps =
    input.answer !== "DECLINED" ||
    (series !== null && !series.removed.includes(rid));

  const made = keeps
    ? items.flatMap((item) =>
        before.some((other) => other.recurrenceId === (item.recurrenceId ?? 0))
          ? []
          : [rowOf(item)]
      )
    : [];

  const { saved, refused } = await commit(env, {
    changes: [
      {
        before,
        after: row === null ? [...before, ...made] : answeredRows(newest),
      },
    ],
    // A decline without an event on the calendar still tells the organizer.
    mails: ([change]) =>
      replyMails(
        actor,
        change?.after.find((item) => item.recurrenceId === rid) ?? rowOf(event),
        input.answer,
        series ?? undefined
      ),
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

  return saved[0]?.after.find((item) => item.recurrenceId === rid)?.id ?? null;
}
