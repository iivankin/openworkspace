import { createDb, createId } from "@open-workspace/core/module";
import type { ModuleEvent } from "@open-workspace/core/module";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import PostalMime from "postal-mime";

import { attendeeStatusOf } from "../shared/module.ts";
import { mainAndOverrides, MAX_ICS_BYTES, readCalendar } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import { mailEventData, readReceivedMessage } from "./mail.ts";
import { events, invitations } from "./schema.ts";
import type { EventRow, StoredAttendee } from "./schema.ts";
import {
  added,
  answeredBy,
  clockZone,
  holds,
  masterOf,
  occurrenceOf,
  withRow,
} from "./series.ts";
import type { Change, Rows } from "./series.ts";
import { clippedText } from "./store.ts";
import { commit, fresh } from "./write.ts";

/**
 * Invitations mail brings (`email.received`). A REQUEST is kept for the
 * message's card, where whoever opens it answers. A REPLY updates the
 * guest's answer on the event the mailbox organizes; a CANCEL cancels the
 * event the mailbox accepted, and a newer REQUEST updates it. Replies,
 * cancellations and updates change nothing unless the sender's domain
 * passed DMARC and the sender is who the event names, so a forged From
 * can't cancel a meeting or move it.
 */

const isCalendarPart = (part: { contentType: string; filename: string }) =>
  part.contentType.toLowerCase().startsWith("text/calendar") ||
  part.filename.toLowerCase().endsWith(".ics");

/** The calendar text a received message carries, if any. */
async function calendarText(env: Env, mailboxId: string, messageId: string) {
  const raw = await readReceivedMessage(env, { mailboxId, messageId });

  if (!raw) return null;

  const parsed = await PostalMime.parse(raw, {
    attachmentEncoding: "arraybuffer",
  });

  const part = parsed.attachments.find((attachment) =>
    isCalendarPart({
      contentType: attachment.mimeType,
      filename: attachment.filename ?? "",
    })
  );

  if (!part) return null;

  const content =
    part.content instanceof ArrayBuffer || ArrayBuffer.isView(part.content)
      ? new TextDecoder().decode(part.content)
      : part.content;

  return content.length > MAX_ICS_BYTES ? null : content;
}

export async function receivedMail(env: Env, event: ModuleEvent) {
  const { mailbox, email } = mailEventData(event);

  if (
    email.direction !== "incoming" ||
    !email.attachments.some(isCalendarPart)
  ) {
    return;
  }

  const text = await calendarText(env, mailbox.id, email.id);
  const calendar = text === null ? null : readCalendar(text);
  const method = calendar?.method;

  if (
    !calendar ||
    (method !== "REQUEST" && method !== "REPLY" && method !== "CANCEL")
  ) {
    return;
  }

  const { main, overrides } = mainAndOverrides(calendar.events);

  if (!main) return;
  const db = createDb(env.DB);
  const from = email.from?.address.toLowerCase() ?? null;
  const verified = email.authentication?.dmarc === "pass";

  const inserted = await db
    .insert(invitations)
    .values({
      id: createId("inv"),
      mailboxId: mailbox.id,
      messageId: email.id,
      method,
      uid: main.uid,
      recurrenceId: main.recurrenceId ?? 0,
      sequence: main.sequence,
      event: main,
      overrides,
      fromAddress: from,
      verified,
    })
    .onConflictDoNothing()
    .returning({ id: invitations.id });

  const ofMessage = and(
    eq(invitations.mailboxId, mailbox.id),
    eq(invitations.messageId, email.id)
  );

  // The event ran twice: done already, unless the first run failed below.
  if (inserted.length === 0) {
    const [kept] = await db
      .select({ applied: invitations.applied })
      .from(invitations)
      .where(ofMessage);

    if (kept?.applied !== false) return;
  }

  await applyMail(
    env,
    mailbox,
    { method, items: [main, ...overrides], from, verified },
    [db.update(invitations).set({ applied: true }).where(ofMessage)]
  );
}

type Db = ReturnType<typeof createDb>;

type Mail = {
  method: "REQUEST" | "REPLY" | "CANCEL";
  /** The event, then its changed occurrences. */
  items: readonly IcsEvent[];
  from: string | null;
  verified: boolean;
};

/** Saves what a mail changes, if anything; `also` with it. */
const applyMail = (
  env: Env,
  mailbox: { id: string; address: string },
  mail: Mail,
  also: readonly BatchItem<"sqlite">[] = []
) =>
  fresh(async () => {
    const changes = await changesOf(createDb(env.DB), mailbox, mail);

    if (changes.length > 0) await commit(env, { changes, also });
  });

/** What a reply, a cancellation or an update changes on the events it's for: nothing unless its sender is who DMARC says. */
function changesOf(
  db: Db,
  mailbox: { id: string; address: string },
  { method, items, from, verified }: Mail
) {
  const [main] = items;

  if (!main || !verified || from === null) return Promise.resolve([]);

  if (method === "REPLY") return replied(db, mailbox.id, main, from);

  return method === "CANCEL"
    ? cancelled(db, mailbox.id, mailbox.address, main, from)
    : invitedAgain(db, mailbox.id, items, from);
}

/**
 * The mail for an event that came while it was off the person's calendars
 * (an app moving it, removals.ts), applied again now it's back: rows that
 * weren't there when it came missed it.
 */
export async function replayMail(
  env: Env,
  rows: readonly EventRow[],
  since: number
) {
  const [master] = rows;

  if (!master) return;

  // The mailboxes the event's mail comes to, with the address each answers as.
  const mailboxes = new Map<string, string>();

  for (const row of rows) {
    if (row.replyMailboxId !== null) {
      mailboxes.set(row.replyMailboxId, row.replyAddress ?? "");
    }

    if (row.organizer?.mailboxId) {
      mailboxes.set(row.organizer.mailboxId, row.organizer.address);
    }
  }

  if (mailboxes.size === 0) return;

  const mail = await createDb(env.DB)
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.uid, master.uid),
        inArray(invitations.mailboxId, [...mailboxes.keys()]),
        gte(invitations.createdAt, since)
      )
    )
    .orderBy(asc(invitations.createdAt), asc(invitations.sequence));

  for (const item of mail) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- in the order it came: a reply to a newer time comes after it
    await applyMail(
      env,
      { id: item.mailboxId, address: mailboxes.get(item.mailboxId) ?? "" },
      {
        method: item.method,
        items: [item.event, ...item.overrides],
        from: item.fromAddress,
        verified: item.verified,
      }
    );
  }
}

/**
 * Changes of the events of a UID, on each calendar that has it, by what
 * `change` makes of the rows that are the mailbox's; null leaves them.
 */
async function changesTo(
  db: Db,
  uid: string,
  mine: (row: EventRow) => boolean,
  change: (rows: Rows) => Rows | null
) {
  const rows = await db.select().from(events).where(eq(events.uid, uid));

  return byCalendar(rows).flatMap((before) => {
    const own = before.filter(mine);
    const after = own.length === 0 ? null : change(own);

    return after === null
      ? []
      : [
          {
            before,
            after: [...before.filter((row) => !mine(row)), ...after],
          } satisfies Change,
        ];
  });
}

/** The rows a mailbox organizes. */
const organizedBy = (mailboxId: string) => (row: EventRow) =>
  row.organizer?.mailboxId === mailboxId;

/** The rows the mailbox's people accepted from it. */
const acceptedBy = (mailboxId: string) => (row: EventRow) =>
  row.replyMailboxId === mailboxId;

/**
 * A guest's answer, from the guest, on the organizer's event: to the whole
 * of it, or (with RECURRENCE-ID) to one occurrence, which gets a row of its
 * own if it had none. An answer to an older version (lower SEQUENCE) than
 * the event's changes nothing.
 */
function replied(db: Db, mailboxId: string, main: IcsEvent, from: string) {
  const answer = main.attendees.find((attendee) => attendee.address === from);

  if (!answer) return [];
  const status = attendeeStatusOf(answer.status);
  const rid = main.recurrenceId;

  const invited = (row: EventRow) =>
    row.attendees.some((attendee) => attendee.address === from) &&
    main.sequence >= row.sequence;

  return changesTo(db, main.uid, organizedBy(mailboxId), (rows) => {
    if (rid === null) {
      return rows.some(invited)
        ? rows.map((row) =>
            invited(row) ? answeredBy(row, from, status) : row
          )
        : null;
    }

    const own = rows.find((row) => row.recurrenceId === rid);
    const asked = own ?? masterOf(rows);

    // Only an occurrence the series has: a reply can't make one up.
    if (!asked || !invited(asked) || (!own && !holds(asked, rid))) return null;

    // One without a row of its own is as the series has it, with this guest's answer.
    return withRow(
      rows,
      answeredBy(own ?? occurrenceOf(asked, rid), from, status)
    );
  });
}

/** Rows by the calendar they're on: each person's copy of an event. */
function byCalendar(rows: readonly EventRow[]) {
  const groups = new Map<string, EventRow[]>();

  for (const row of rows) {
    groups.set(row.calendarId, [...(groups.get(row.calendarId) ?? []), row]);
  }

  return [...groups.values()];
}

/**
 * Whether the mailbox was asked to the event without being named, as
 * through a group or an alias: no invitation it got lists its address.
 */
async function askedUnnamed(
  db: Db,
  mailboxId: string,
  address: string,
  uid: string
) {
  const asked = await db
    .select({ event: invitations.event })
    .from(invitations)
    .where(
      and(
        eq(invitations.mailboxId, mailboxId),
        eq(invitations.uid, uid),
        eq(invitations.method, "REQUEST")
      )
    );

  return (
    asked.length > 0 &&
    asked.every(({ event }) => !lists(event.attendees, address))
  );
}

const lists = (
  attendees: readonly { readonly address: string }[],
  address: string
) => attendees.some((attendee) => attendee.address === address.toLowerCase());

/**
 * The organizer's cancellation. One that lists guests uninvites only them
 * (RFC 5546 §3.2.5), so it applies only if it names this mailbox's
 * address, or the group it was asked through; an older one (lower SEQUENCE)
 * than the event changes nothing. The whole event's cancels each of its
 * occurrences, also one whose own SEQUENCE ran ahead of the series'.
 */
async function cancelled(
  db: Db,
  mailboxId: string,
  address: string,
  main: IcsEvent,
  from: string
) {
  if (
    main.attendees.length > 0 &&
    !lists(main.attendees, address) &&
    !(await askedUnnamed(db, mailboxId, address, main.uid))
  ) {
    return [];
  }

  const rid = main.recurrenceId;

  return changesTo(db, main.uid, acceptedBy(mailboxId), (rows) => {
    const master = masterOf(rows);
    const own = rows.find((row) => row.recurrenceId === rid);
    // What the cancellation is measured against.
    const against = rid === null ? (master ?? rows[0]) : (own ?? master);

    if (
      !against ||
      against.organizer?.address !== from ||
      main.sequence < against.sequence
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
            sequence: Math.max(row.sequence, main.sequence),
          };
    });
  });
}

/** An event's fields as an organizer's file has them. */
export const invitedFields = (item: IcsEvent) => ({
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

/**
 * A newer REQUEST from the organizer, for an event already accepted: its
 * time and details follow, and an occurrence it changes for the first
 * time gets a row of its own on each calendar that has the event. What the person took off their calendar stays off.
 */
async function invitedAgain(
  db: Db,
  mailboxId: string,
  items: readonly IcsEvent[],
  from: string
) {
  const uids = [...new Set(items.map((item) => item.uid))];

  const changes = await Promise.all(
    uids.map((uid) =>
      changesTo(db, uid, acceptedBy(mailboxId), (rows) =>
        updated(
          rows,
          items.filter((item) => item.uid === uid),
          from
        )
      )
    )
  );

  return changes.flat();
}

/** An accepted event's rows after a newer REQUEST; null when nothing in it is newer. */
export function updated(
  before: Rows,
  items: readonly IcsEvent[],
  from: string
) {
  const master = masterOf(before);
  let after = before;
  let applied = false;

  for (const item of items) {
    const rid = item.recurrenceId ?? 0;
    const row = before.find((candidate) => candidate.recurrenceId === rid);
    const base = row ?? (rid === 0 ? undefined : master);

    if (
      !base ||
      base.organizer?.address !== from ||
      item.sequence < base.sequence ||
      (!row && base.removed.includes(rid))
    ) {
      continue;
    }

    const values = invitedFields(item);
    // What the person answered to: the row, or the occurrence as the series had it.
    const was = row ?? occurrenceOf(base, rid);

    const moved =
      was.startAt !== values.startAt ||
      was.endAt !== values.endAt ||
      was.rrule !== values.rrule ||
      // A series on another zone's clock is elsewhere after the next clock change.
      (values.rrule !== null &&
        clockZone(base) !== clockZone({ ...base, ...values }));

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
