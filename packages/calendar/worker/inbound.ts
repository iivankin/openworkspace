import { createDb, createId } from "@open-workspace/core/module";
import type { ModuleEvent } from "@open-workspace/core/module";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { IcsEvent } from "./ics.ts";
import { calendarFile, isCalendarPart, itipMethod } from "./mail-file.ts";
import { mailEventData } from "./mail.ts";
import { cancelled, replied, updated } from "./scheduling.ts";
import { events, invitations } from "./schema.ts";
import type { EventRow } from "./schema.ts";
import type { Change, Rows } from "./series.ts";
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

export async function receivedMail(env: Env, event: ModuleEvent) {
  const { mailbox, email } = mailEventData(event);

  if (
    email.direction !== "incoming" ||
    !email.attachments.some(isCalendarPart)
  ) {
    return;
  }

  const file = await calendarFile(env, {
    mailboxId: mailbox.id,
    messageId: email.id,
  });

  const method = itipMethod(file?.method ?? null);

  if (!file?.main || method === null) return;
  const { main, overrides } = file;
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

  if (method === "REPLY") {
    return changesTo(db, main.uid, organizedBy(mailbox.id), (rows) =>
      replied(rows, main, from)
    );
  }

  return method === "CANCEL"
    ? calledOff(db, mailbox, main, from)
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
 * address, or the group it was asked through.
 */
async function calledOff(
  db: Db,
  mailbox: { id: string; address: string },
  main: IcsEvent,
  from: string
) {
  const named =
    main.attendees.length === 0 ||
    lists(main.attendees, mailbox.address) ||
    (await askedUnnamed(db, mailbox.id, mailbox.address, main.uid));

  return named
    ? changesTo(db, main.uid, acceptedBy(mailbox.id), (rows) =>
        cancelled(rows, main, from)
      )
    : [];
}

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
