import type { InvitationAnswer } from "../shared/module.ts";
import { describeRule } from "../shared/rule-text.ts";
import { toDecline } from "./hearing.ts";
import { escape, linkedHtml } from "./html.ts";
import { writeCalendar } from "./ics.ts";
import type { WritableEvent } from "./ics.ts";
import { noticesOf } from "./notices.ts";
import type { EventRow } from "./schema.ts";
import { isOver, masterOf } from "./series.ts";
import type { Change, Rows } from "./series.ts";

/**
 * Invitations over mail (iTIP, RFC 5546): a REQUEST to guests when an event
 * is made or changed, a CANCEL when it's deleted or they're taken off, and
 * a REPLY to the organizer when the person answers one. Each goes out as an
 * ordinary message from a mailbox, so it's in its Sent, with the event as
 * `invite.ics`, which Gmail, Outlook and Apple Mail show as an invitation.
 */

export type ItipMethod = "REQUEST" | "CANCEL" | "REPLY";

/** A row as the files write it. */
export function writable(row: EventRow, change: Partial<WritableEvent> = {}) {
  return {
    uid: row.uid,
    title: row.title,
    description: row.description,
    location: row.location,
    start: row.startAt,
    end: row.endAt,
    allDay: row.allDay,
    timeZone: row.timeZone,
    rrule: row.rrule,
    exdates: row.exdates,
    recurrenceId: row.recurrenceId === 0 ? null : row.recurrenceId,
    status: row.status,
    busy: row.busy,
    sequence: row.sequence,
    updatedAt: row.updatedAt,
    organizer: row.organizer
      ? { address: row.organizer.address, name: row.organizer.name }
      : null,
    attendees: row.attendees.map((attendee) => ({
      ...attendee,
      role: "REQ-PARTICIPANT",
    })),
    reminders: [],
    ...change,
  };
}

/** `when` of a stored event. */
export const whenOf = (
  row: Pick<EventRow, "startAt" | "endAt" | "allDay" | "timeZone">
) =>
  when({
    start: row.startAt,
    end: row.endAt,
    allDay: row.allDay,
    timeZone: row.timeZone,
  });

/** "Tue, Dec 8, 14:00 – 15:00 CET" or "Fri, Dec 24, 2027 (all day)": with the year when it isn't this one. */
export function when(
  event: Pick<WritableEvent, "start" | "end" | "allDay" | "timeZone">,
  now = Date.now()
) {
  // The year goes without saying only when it's this one, start to end.
  const thisYear = new Date(now).getUTCFullYear();

  const year = [event.start, event.end - 1].every(
    (at) => new Date(at).getUTCFullYear() === thisYear
  )
    ? {}
    : ({ year: "numeric" } as const);

  if (event.allDay) {
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
      ...year,
    });

    const lastDay = event.end - 86_400_000;

    return lastDay > event.start
      ? `${day.format(event.start)} – ${day.format(lastDay)} (all day)`
      : `${day.format(event.start)} (all day)`;
  }

  const start = new Intl.DateTimeFormat("en-US", {
    timeZone: event.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    ...year,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: event.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });

  const sameDay =
    new Intl.DateTimeFormat("en-CA", { timeZone: event.timeZone }).format(
      event.start
    ) ===
    new Intl.DateTimeFormat("en-CA", { timeZone: event.timeZone }).format(
      event.end
    );

  return sameDay
    ? `${start.format(event.start)} – ${time.format(event.end)}`
    : `${start.format(event.start)} – ${start.format(event.end)} ${time.format(event.end).split(" ").at(-1) ?? ""}`;
}

export type ItipMail = {
  readonly method: ItipMethod;
  /** Who sends it, from which of their mailboxes. */
  readonly userId: string;
  readonly mailboxId: string;
  readonly to: readonly string[];
  readonly events: readonly WritableEvent[];
  /** The zone its words give the times in, when it isn't the event's: a booking's guest's. */
  readonly timeZone?: string;
  /** The first line of the message: "Sam Brooks invited you to Standup." */
  readonly lead: string;
  readonly subject: string;
};

/** The message an iTIP mail is: its words, and the event as `invite.ics`; null with nothing to name. */
export function messageOf(mail: ItipMail) {
  const [main] = mail.events;

  if (!main) return null;

  const facts = [
    `When: ${when({ ...main, timeZone: mail.timeZone ?? main.timeZone })}`,
    main.rrule === null
      ? null
      : `Repeats: ${describeRule({ ...main, rrule: main.rrule }, "en-US").replace(/^E/u, "e")}`,
    main.location === "" ? null : `Where: ${main.location}`,
    main.organizer
      ? `Organizer: ${main.organizer.name ?? main.organizer.address}`
      : null,
  ].filter((line) => line !== null);

  const description = mail.method === "REPLY" ? "" : main.description;

  const text = [
    mail.lead,
    "",
    ...facts,
    ...(description === "" ? [] : ["", description]),
  ].join("\n");

  const html = [
    `<p>${escape(mail.lead)}</p>`,
    `<p>${facts.map(linkedHtml).join("<br>")}</p>`,
    description === ""
      ? ""
      : `<p>${linkedHtml(description).replaceAll("\n", "<br>")}</p>`,
  ].join("");

  return {
    mailboxId: mail.mailboxId,
    userId: mail.userId,
    to: [...mail.to],
    subject: mail.subject,
    text,
    html,
    attachments: [
      {
        filename: "invite.ics",
        contentType: `text/calendar; charset=UTF-8; method=${mail.method}`,
        content: new TextEncoder().encode(
          writeCalendar(mail.events, { method: mail.method })
        ),
      },
    ],
  };
}

/** The answer as a verb: "accepted". */
const answered = (status: string) =>
  status === "ACCEPTED"
    ? "accepted"
    : status === "TENTATIVE"
      ? "tentatively accepted"
      : "declined";

/**
 * What the guests of an event the person organizes hear of a change (made,
 * changed or deleted): each what's news to them (notices.ts), from the
 * mailbox it goes out from; one without a mailbox tells no one. `quiet`
 * are guests told another way: by the person's app (CalDAV's
 * SCHEDULE-AGENT=CLIENT), or as a booking's guest.
 */
export function guestMails(
  userId: string,
  change: Change,
  quiet: ReadonlySet<string> = new Set()
) {
  const { before, after } = change;
  const current = after.length > 0 ? after : before;
  const was = masterOf(before);
  const now = masterOf(after);
  const organizer = (masterOf(current) ?? current[0])?.organizer;

  return noticesOf(change).flatMap(({ method, rows, guests, updated }) => {
    const [row] = rows;
    const to = guests.filter((guest) => !quiet.has(guest.address));
    // An occurrence its series has no organizer for may have its own.
    const sender = row?.organizer?.mailboxId ? row.organizer : organizer;

    if (!row || !sender?.mailboxId || to.length === 0) return [];

    if (method === "CANCEL" && rows.every(isOver)) return [];

    const from = sender.name ?? sender.address;
    const off = method === "CANCEL" && after.some((r) => r.id === row.id);

    const { lead, subject } =
      method === "REQUEST"
        ? updated
          ? {
              lead: `${from} changed ${row.title}.`,
              subject: `Updated invitation: ${row.title}`,
            }
          : {
              lead: `${from} invited you to ${row.title}.`,
              subject: `Invitation: ${row.title}`,
            }
        : {
            lead: off
              ? `${from} took you off ${row.title}.`
              : `${from} cancelled ${row.title}.`,
            subject: `Cancelled: ${row.title}`,
          };

    return [
      {
        method,
        userId,
        mailboxId: sender.mailboxId,
        to: to.map((guest) => guest.address),
        events: rows.map((item) =>
          writable(item, {
            organizer: { address: sender.address, name: sender.name },
            // What's cancelled is named as the guests have it.
            series: clockOf(method === "CANCEL" ? (was ?? now) : (now ?? was)),
            ...(method === "CANCEL" && {
              updatedAt: Date.now(),
              attendees: to.map((guest) => ({
                ...guest,
                role: "REQ-PARTICIPANT" as const,
              })),
            }),
          })
        ),
        lead,
        subject,
      } satisfies ItipMail,
    ];
  });
}

const clockOf = (series: EventRow | undefined) =>
  series && { allDay: series.allDay, timeZone: series.timeZone };

/**
 * A REPLY to the organizer of an invitation, from the mailbox it came to;
 * none for one that came to no mailbox. `series` is that of an occurrence
 * answered alone.
 */
export function replyMails(
  actor: { readonly id: string; readonly name: string },
  row: EventRow,
  answer: InvitationAnswer,
  series?: EventRow
) {
  if (!row.organizer || !row.replyMailboxId || !row.replyAddress) return [];

  const me = row.attendees.find(
    (attendee) => attendee.address === row.replyAddress
  );

  const name = me?.name ?? actor.name;

  return [
    {
      method: "REPLY",
      userId: actor.id,
      mailboxId: row.replyMailboxId,
      to: [row.organizer.address],
      events: [
        writable(row, {
          series: clockOf(series),
          attendees: [
            {
              address: row.replyAddress,
              name,
              status: answer,
              role: "REQ-PARTICIPANT",
            },
          ],
          description: "",
        }),
      ],
      lead: `${name} ${answered(answer)} ${row.title}.`,
      subject: `${answer === "ACCEPTED" ? "Accepted" : answer === "TENTATIVE" ? "Tentative" : "Declined"}: ${row.title}`,
    } satisfies ItipMail,
  ];
}

/**
 * The declines that taking invitations off the calendar sends: each to an
 * organizer who doesn't have that answer yet, of what isn't over.
 * `series` is that of an occurrence taken off alone.
 */
export const declineMails = (
  actor: { readonly id: string; readonly name: string },
  rows: Rows,
  series?: EventRow
) =>
  toDecline(rows).flatMap((row) =>
    isOver(row) ? [] : replyMails(actor, row, "DECLINED", series)
  );
