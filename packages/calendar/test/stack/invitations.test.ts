import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import {
  env,
  hooks,
  poll,
  useFreshWorkspace,
} from "@open-workspace/core/testing";
import { z } from "zod";

import {
  call,
  DAY,
  defaultCalendar,
  eventually,
  HOUR,
  occurrences,
  ownMailbox,
  sentSubjects,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";
let mailbox = { mailboxId: "", address: "" };

const START = Date.UTC(2027, 2, 10, 10);

const stamp = (ms: number) =>
  new Date(ms).toISOString().replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

type Vevent = {
  uid: string;
  organizer: string;
  attendees: { address: string; status?: string }[];
  sequence?: number;
  start?: number;
  title?: string;
  rrule?: string;
  /** For one occurrence of a series: the time it had in the series. */
  recurrenceId?: number;
  cancelled?: boolean;
};

const veventLines = (input: Vevent) => {
  const start = input.start ?? START;

  return [
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `SEQUENCE:${input.sequence ?? 0}`,
    `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
    ...(input.recurrenceId === undefined
      ? []
      : [`RECURRENCE-ID:${stamp(input.recurrenceId)}`]),
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(start + HOUR)}`,
    ...(input.rrule ? [`RRULE:${input.rrule}`] : []),
    `SUMMARY:${input.title ?? "Quarterly review"}`,
    "LOCATION:Room 4",
    `ORGANIZER;CN=Carol:mailto:${input.organizer}`,
    ...input.attendees.map(
      (attendee) =>
        `ATTENDEE;PARTSTAT=${attendee.status ?? "NEEDS-ACTION"};RSVP=TRUE:mailto:${attendee.address}`
    ),
    ...(input.cancelled ? ["STATUS:CANCELLED"] : []),
    "END:VEVENT",
  ];
};

/** An iCalendar file with an event, and changed occurrences of it if any. */
function ics(
  input: Vevent & {
    method: "REQUEST" | "REPLY" | "CANCEL";
    overrides?: Omit<Vevent, "uid" | "organizer">[];
  }
) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Partner//Calendar//EN",
    `METHOD:${input.method}`,
    ...veventLines({ ...input, cancelled: input.method === "CANCEL" }),
    ...(input.overrides ?? []).flatMap((override) =>
      veventLines({ ...override, uid: input.uid, organizer: input.organizer })
    ),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

const invitationRow = z.object({
  mailbox_id: z.string(),
  message_id: z.string(),
  applied: z.number(),
});

/**
 * Mail with a calendar file, as Email Routing hands it over, from `from`
 * with its DMARC verdict.
 */
async function send(
  from: string,
  calendar: string,
  dmarc: "pass" | "fail" = "pass",
  arrived = Date.UTC(2027, 2, 1, 10),
  subject = "Invitation: Quarterly review"
) {
  const domain = required(from.split("@")[1], "an address has a domain");
  const id = `${crypto.randomUUID()}@${domain}`;

  const method = required(
    /METHOD:(\w+)/u.exec(calendar)?.[1],
    "the file has a method"
  );

  const { rejection } = await hooks.email({
    from,
    to: mailbox.address,
    raw: [
      `Received: from mail.${domain} (192.0.2.10)`,
      `        by cloudflare-email.net (cloudflare) id ${crypto.randomUUID().slice(0, 12)}`,
      `        for <${mailbox.address}>; ${new Date(arrived).toUTCString()}`,
      `Authentication-Results: mx.cloudflare.net; dmarc=${dmarc} header.from=${domain} policy.dmarc=reject; spf=${dmarc} smtp.mailfrom=${from}`,
      `From: <${from}>`,
      `To: ${mailbox.address}`,
      `Subject: ${subject}`,
      `Message-ID: <${id}>`,
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "You're invited.",
      "--b1",
      `Content-Type: text/calendar; charset=utf-8; method=${method}`,
      'Content-Disposition: attachment; filename="invite.ics"',
      "",
      calendar,
      "--b1--",
      "",
    ].join("\r\n"),
  });

  expect(rejection).toBeUndefined();
}

/** `send`, and the invitation the calendar kept from it. */
async function deliver(...[from, calendar, ...rest]: Parameters<typeof send>) {
  await send(from, calendar, ...rest);

  const uid = required(
    /UID:(.+)/u.exec(calendar)?.[1],
    "the file has a UID"
  ).trim();

  const seen = await eventually(async () => {
    const { results } = await env.DB.prepare(
      "SELECT mailbox_id, message_id, applied FROM calendar_invitations WHERE uid = ? AND from_address = ? ORDER BY created_at DESC, rowid DESC"
    )
      .bind(uid, from)
      .all();

    return z
      .array(invitationRow)
      .parse(results)
      .find((row) => !known.has(row.message_id));
  }, `no invitation from ${from} for ${uid}`);

  known.add(seen.message_id);

  // The row is kept before it's applied: wait for the handler to finish.
  const applied = await poll(
    async () =>
      z
        .object({ applied: z.number() })
        .parse(
          await env.DB.prepare(
            "SELECT applied FROM calendar_invitations WHERE message_id = ?"
          )
            .bind(seen.message_id)
            .first()
        ).applied,
    (value) => value === 1,
    { timeout: 1500, interval: 50 }
  );

  return {
    mailboxId: seen.mailbox_id,
    messageId: seen.message_id,
    applied: applied === 1,
  };
}

const known = new Set<string>();

type Card = {
  method: string;
  title: string;
  answer: string | null;
  eventId: string | null;
  canAnswer: boolean;
  state: "arriving" | "open" | "outdated" | "cancelled" | "unverified";
  over: boolean;
  conflicts: { title: string; start: number; end: number; allDay: boolean }[];
};

const card = async (message: { mailboxId: string; messageId: string }) => {
  const { status, body } = await call<{ invitation: Card | null }>(
    cookie,
    `/api/calendar/invitations?mailboxId=${message.mailboxId}&messageId=${message.messageId}`
  );

  expect(status).toBe(200);

  return required(body.invitation, "the message carries an invitation");
};

const onCalendar = async (title = "Quarterly review") =>
  (await occurrences(cookie, START - HOUR, START + 2 * HOUR)).filter(
    (occurrence) => occurrence.title === title
  );

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  mailbox = await ownMailbox(cookie);
});

describe("a message the calendar hasn't taken in", () => {
  const organizer = "dave@partner.example";

  /** A cancellation, and an invitation, as they are before their event ran. */
  const unread = async (arrived?: number) => {
    const messages = [];

    for (const method of ["CANCEL", "REQUEST"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one message after another
      const message = await deliver(
        organizer,
        ics({
          method,
          uid: `${crypto.randomUUID()}@partner.example`,
          organizer,
          attendees: [{ address: mailbox.address }],
        }),
        "pass",
        arrived
      );

      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await env.DB.prepare(
        "DELETE FROM calendar_invitations WHERE message_id = ?"
      )
        .bind(message.messageId)
        .run();

      messages.push(message);
    }

    return Promise.all(messages.map(card));
  };

  it("says so while it has only just come", async () => {
    expect(await unread(Date.now())).toMatchObject([
      { method: "CANCEL", state: "arriving", canAnswer: false },
      { method: "REQUEST", state: "arriving", canAnswer: false },
    ]);
  });

  it("can be answered when it never will, as with imported mail", async () => {
    expect(await unread()).toMatchObject([
      { method: "CANCEL", state: "unverified", canAnswer: false },
      { method: "REQUEST", state: "open", canAnswer: true },
    ]);
  });
});

describe("a file that isn't an invitation to answer", () => {
  /** The card of a message the calendar keeps no invitation from, by its subject. */
  const cardOf = async (subject: string) => {
    const messageId = await eventually(async () => {
      const { body } = await call<{
        conversations: { subject: string; id: string }[];
      }>(
        cookie,
        `/api/mail/conversations?mailboxId=${encodeURIComponent(mailbox.mailboxId)}&folder=inbox`
      );

      return body.conversations.find((item) => item.subject === subject)?.id;
    }, `no message “${subject}”`);

    const query = `mailboxId=${mailbox.mailboxId}&messageId=${messageId}`;

    return {
      invitation: await call<{ invitation: Card | null }>(
        cookie,
        `/api/calendar/invitations?${query}`
      ),
      appointment: await call<{ event: unknown }>(
        cookie,
        `/api/calendar/mail-events?${query}`
      ),
    };
  };

  const file = (method: string, ...lines: string[]) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      `METHOD:${method}`,
      "BEGIN:VEVENT",
      `UID:${crypto.randomUUID()}@partner.example`,
      ...lines,
      "SUMMARY:Contract talk",
      `ORGANIZER:mailto:${mailbox.address}`,
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");

  it("says who proposes which time, and offers nothing to add", async () => {
    await send(
      "otto@partner.example",
      file(
        "COUNTER",
        `DTSTART:${stamp(START)}`,
        `DTEND:${stamp(START + HOUR)}`,
        "ATTENDEE;PARTSTAT=ACCEPTED:mailto:ina@partner.example",
        "ATTENDEE;PARTSTAT=TENTATIVE;CN=Otto:mailto:otto@partner.example"
      ),
      "pass",
      undefined,
      "New Time Proposed: Contract talk"
    );

    const { invitation, appointment } = await cardOf(
      "New Time Proposed: Contract talk"
    );

    expect(invitation.body.invitation).toMatchObject({
      method: "COUNTER",
      start: START,
      canAnswer: false,
      attendees: [{ name: "Otto" }, { address: "ina@partner.example" }],
    });
    expect(appointment.body.event).toBeNull();
  });

  it("says when an invitation can't be read", async () => {
    await send(
      "otto@partner.example",
      file("REQUEST", "DTSTART;TZID=Mars/Olympus:20270310T100000"),
      "pass",
      undefined,
      "Invitation from Mars"
    );

    const { invitation } = await cardOf("Invitation from Mars");
    expect(invitation.status).toBe(400);
  });
});

it("an invitation to an event that is over has nothing to answer", async () => {
  const organizer = "erin@partner.example";

  const past = (fields: Partial<Vevent>) =>
    deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid: `${crypto.randomUUID()}@partner.example`,
        organizer,
        start: Date.UTC(2025, 0, 6, 10),
        attendees: [{ address: mailbox.address }],
        ...fields,
      })
    );

  expect(await card(await past({}))).toMatchObject({
    over: true,
    canAnswer: false,
  });
  // A series that began then goes on.
  expect(await card(await past({ rrule: "FREQ=WEEKLY" }))).toMatchObject({
    over: false,
    canAnswer: true,
  });
});

describe("an invitation someone sends", () => {
  const organizer = "carol@partner.example";
  const uid = "review-1@partner.example";
  let request = { mailboxId: "", messageId: "", applied: false };

  it("shows on the message, and goes on the calendar once accepted", async () => {
    request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        attendees: [{ address: mailbox.address }],
      })
    );

    expect(await card(request)).toMatchObject({
      method: "REQUEST",
      title: "Quarterly review",
      answer: null,
      eventId: null,
      canAnswer: true,
      state: "open",
    });
    expect(await onCalendar()).toEqual([]);

    const answered = await call<{ eventId: string | null }>(
      cookie,
      "/api/calendar/invitations/answer",
      {
        method: "POST",
        body: { ...request, answer: "ACCEPTED" },
      }
    );

    expect(answered.status).toBe(200);
    expect(answered.body.eventId).not.toBeNull();
    expect(await card(request)).toMatchObject({
      answer: "ACCEPTED",
      eventId: answered.body.eventId,
    });
    expect(
      (await onCalendar()).map((event) => [event.answer, event.status])
    ).toEqual([["ACCEPTED", "confirmed"]]);
    // The answer went back to the organizer.
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Accepted: Quarterly review"
    );
  });

  it("isn't moved by an update whose sender didn't pass DMARC", async () => {
    const forged = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 1,
        start: START + HOUR / 2,
        attendees: [{ address: mailbox.address }],
      }),
      "fail"
    );

    expect(forged.applied).toBe(false);
    expect((await onCalendar()).map((event) => event.start)).toEqual([START]);
    // The answer on the calendar is to the time it has there, not to this one.
    expect(await card(forged)).toMatchObject({ answer: null, state: "open" });
    expect(await card(request)).toMatchObject({ answer: "ACCEPTED" });
  });

  it("isn't cancelled by a forged cancellation, or by someone else's", async () => {
    const forged = await deliver(
      organizer,
      ics({ method: "CANCEL", uid, organizer, sequence: 1, attendees: [] }),
      "fail"
    );

    expect(await card(forged)).toMatchObject({
      method: "CANCEL",
      state: "unverified",
    });

    // Verified, but not from the organizer.
    const stranger = "mallory@partner.example";

    const other = await deliver(
      stranger,
      ics({
        method: "CANCEL",
        uid,
        organizer: stranger,
        sequence: 1,
        attendees: [],
      })
    );

    expect(other.applied).toBe(false);
    expect(await card(other)).toMatchObject({ state: "unverified" });
    expect((await onCalendar()).map((event) => event.status)).toEqual([
      "confirmed",
    ]);
  });

  it("is moved by the organizer's update, and cancelled by their cancellation", async () => {
    const update = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 2,
        start: START + HOUR / 2,
        attendees: [{ address: mailbox.address }],
      })
    );

    expect(update.applied).toBe(true);
    expect((await onCalendar()).map((event) => event.start)).toEqual([
      START + HOUR / 2,
    ]);
    // The first invitation is outdated now: no answering it.
    expect(await card(request)).toMatchObject({
      state: "outdated",
      canAnswer: false,
    });

    const cancel = await deliver(
      organizer,
      ics({ method: "CANCEL", uid, organizer, sequence: 3, attendees: [] })
    );

    expect(cancel.applied).toBe(true);
    expect((await onCalendar()).map((event) => event.status)).toEqual([
      "cancelled",
    ]);
  });
});

describe("a guest's reply", () => {
  const guest = "dave@guest.example";
  let eventId = "";

  beforeAll(async () => {
    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      {
        method: "POST",
        body: {
          calendarId,
          title: "Planning",
          start: START,
          end: START + HOUR,
          allDay: false,
          timeZone: "UTC",
          guests: [{ address: guest }],
          mailboxId: mailbox.mailboxId,
        },
      }
    );

    expect(created.status).toBe(201);
    eventId = created.body.event.eventId;
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Invitation: Planning"
    );
  });

  const uidOf = async () =>
    z
      .object({ uid: z.string() })
      .parse(
        await env.DB.prepare("SELECT uid FROM calendar_events WHERE id = ?")
          .bind(eventId)
          .first()
      ).uid;

  const guestStatus = async () =>
    (await onCalendar("Planning"))[0]?.attendees.find(
      (attendee) => attendee.address === guest
    )?.status;

  it("is ignored when its sender didn't pass DMARC", async () => {
    const reply = ics({
      method: "REPLY",
      uid: await uidOf(),
      organizer: mailbox.address,
      attendees: [{ address: guest, status: "DECLINED" }],
    });

    const forged = await deliver(guest, reply, "fail");

    expect(forged.applied).toBe(false);
    expect(await guestStatus()).toBe("NEEDS-ACTION");
  });

  it("is ignored when it answers for someone else", async () => {
    const reply = ics({
      method: "REPLY",
      uid: await uidOf(),
      organizer: mailbox.address,
      attendees: [{ address: guest, status: "DECLINED" }],
    });

    const other = await deliver("eve@guest.example", reply);

    expect(other.applied).toBe(false);
    // The card says it wasn't counted, but not that its sender is a fake.
    expect(await card(other)).toMatchObject({ state: "outdated" });
    expect(await guestStatus()).toBe("NEEDS-ACTION");
  });

  it("sets the guest's answer when it's theirs", async () => {
    const reply = ics({
      method: "REPLY",
      uid: await uidOf(),
      organizer: mailbox.address,
      attendees: [{ address: guest, status: "ACCEPTED" }],
    });

    const answered = await deliver(guest, reply);

    expect(answered.applied).toBe(true);
    expect(await card(answered)).toMatchObject({ state: "open" });
    expect(await guestStatus()).toBe("ACCEPTED");
  });

  it("stays when the event is renamed, and is asked for again once it moved", async () => {
    const change = async (title: string, start: number) => {
      const { status } = await call(cookie, `/api/calendar/events/${eventId}`, {
        method: "PUT",
        body: {
          calendarId,
          title,
          start,
          end: start + HOUR,
          allDay: false,
          timeZone: "UTC",
        },
      });

      expect(status).toBe(200);

      return (await onCalendar(title))[0]?.attendees.map(
        (attendee) => attendee.status
      );
    };

    expect(await change("Planning (rooms)", START)).toEqual(["ACCEPTED"]);
    expect(await change("Planning (rooms)", START + HOUR)).toEqual([
      "NEEDS-ACTION",
    ]);
  });

  it("to a whole series is one to its changed days too, and stays when the series ends sooner", async () => {
    const start = Date.UTC(2028, 9, 2, 9);

    const fields = {
      calendarId,
      title: "Rehearsal",
      start,
      end: start + HOUR,
      allDay: false,
      timeZone: "UTC",
      rrule: "FREQ=DAILY;COUNT=4",
      mailboxId: mailbox.mailboxId,
      guests: [{ address: guest }],
    };

    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      { method: "POST", body: fields }
    );

    const series = created.body.event.eventId;

    // The second day is an hour later: a newer version than the series'.
    await call(cookie, `/api/calendar/events/${series}`, {
      method: "PUT",
      body: {
        ...fields,
        start: start + DAY + HOUR,
        end: start + DAY + 2 * HOUR,
        scope: "this",
        occurrence: start + DAY,
      },
    });

    const { uid } = z
      .object({ uid: z.string() })
      .parse(
        await env.DB.prepare("SELECT uid FROM calendar_events WHERE id = ?")
          .bind(series)
          .first()
      );

    const declined = await deliver(
      guest,
      ics({
        method: "REPLY",
        uid,
        organizer: mailbox.address,
        attendees: [{ address: guest, status: "DECLINED" }],
      })
    );

    expect(declined.applied).toBe(true);

    const answers = async () =>
      (await occurrences(cookie, start - HOUR, start + 5 * DAY)).map(
        (item) => item.attendees[0]?.status
      );

    expect(await answers()).toEqual([
      "DECLINED",
      "DECLINED",
      "DECLINED",
      "DECLINED",
    ]);

    const removed = await call(
      cookie,
      `/api/calendar/events/${series}?scope=following&occurrence=${start + 2 * DAY}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);
    expect(await answers()).toEqual(["DECLINED", "DECLINED"]);
  });
});

describe("guests of single occurrences", () => {
  it("follow the series they were asked to one event of, and hear when it goes", async () => {
    const start = Date.UTC(2028, 8, 4, 9);
    const day = start - 9 * HOUR;

    const fields = {
      calendarId,
      title: "Sync",
      start,
      end: start + HOUR,
      allDay: false,
      timeZone: "UTC",
      rrule: "FREQ=DAILY;COUNT=3",
      mailboxId: mailbox.mailboxId,
    };

    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      { method: "POST", body: fields }
    );

    expect(created.status).toBe(201);
    const { eventId } = created.body.event;

    const change = (body: {
      title?: string;
      start?: number;
      end?: number;
      scope: "this" | "all";
      occurrence?: number;
      guests: { address: string }[];
    }) =>
      call(cookie, `/api/calendar/events/${eventId}`, {
        method: "PUT",
        body: { ...fields, ...body },
      });

    const guestsOf = async () =>
      (await occurrences(cookie, day, day + 3 * DAY)).map((item) => [
        item.title,
        ...item.attendees.map((attendee) => attendee.address).sort(),
      ]);

    // One guest on the second day only.
    await change({
      start: start + DAY,
      end: start + DAY + HOUR,
      scope: "this",
      occurrence: start + DAY,
      guests: [{ address: "ann@partner.example" }],
    });

    // Then the series gets a name and a guest of its own.
    await change({
      title: "Team sync",
      scope: "all",
      guests: [{ address: "ben@partner.example" }],
    });
    expect(await guestsOf()).toEqual([
      ["Team sync", "ben@partner.example"],
      ["Team sync", "ann@partner.example", "ben@partner.example"],
      ["Team sync", "ben@partner.example"],
    ]);

    const subjects = await eventually(async () => {
      const sent = await sentSubjects(cookie, mailbox.mailboxId);

      return sent.filter((subject) => subject.endsWith("ync")).length === 3
        ? sent.filter((subject) => subject.endsWith("ync")).sort()
        : null;
    }, "each guest hears once");

    expect(subjects).toEqual([
      "Invitation: Sync",
      "Invitation: Team sync",
      "Updated invitation: Team sync",
    ]);

    // A day taken off is cancelled alone: an answer to the series Ben has still counts.
    const removed = await call(
      cookie,
      `/api/calendar/events/${eventId}?scope=this&occurrence=${start + 2 * DAY}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);

    const { uid } = z
      .object({ uid: z.string() })
      .parse(
        await env.DB.prepare("SELECT uid FROM calendar_events WHERE id = ?")
          .bind(eventId)
          .first()
      );

    const answered = await deliver(
      "ben@partner.example",
      ics({
        method: "REPLY",
        uid,
        sequence: 1,
        organizer: mailbox.address,
        attendees: [{ address: "ben@partner.example", status: "ACCEPTED" }],
      })
    );

    expect(answered.applied).toBe(true);
  });
});

describe("a series someone invites to", () => {
  const organizer = "carol@partner.example";
  const SERIES = Date.UTC(2027, 3, 5, 9);

  const series = (title: string) =>
    occurrences(cookie, SERIES - HOUR, SERIES + 5 * DAY).then((all) =>
      all.filter((occurrence) => occurrence.title.startsWith(title))
    );

  const accept = async (message: { mailboxId: string; messageId: string }) => {
    const answered = await call(cookie, "/api/calendar/invitations/answer", {
      method: "POST",
      body: { ...message, answer: "ACCEPTED" },
    });

    expect(answered.status).toBe(200);
  };

  it("goes on the calendar with the occurrences its file changes", async () => {
    const uid = "standup-1@partner.example";

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Standup",
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
        overrides: [
          {
            recurrenceId: SERIES + DAY,
            start: SERIES + DAY + 2 * HOUR,
            title: "Standup (late)",
            // Someone asked to this one only.
            attendees: [
              { address: mailbox.address },
              { address: "zed@partner.example" },
            ],
          },
        ],
      })
    );

    await accept(request);

    expect(
      (await series("Standup")).map((item) => [
        item.title,
        item.start,
        item.answer,
      ])
    ).toEqual([
      ["Standup", SERIES, "ACCEPTED"],
      ["Standup (late)", SERIES + DAY + 2 * HOUR, "ACCEPTED"],
      ["Standup", SERIES + 2 * DAY, "ACCEPTED"],
      ["Standup", SERIES + 3 * DAY, "ACCEPTED"],
    ]);

    // Declined from the card later: every occurrence is declined.
    const declined = await call(cookie, "/api/calendar/invitations/answer", {
      method: "POST",
      body: { ...request, answer: "DECLINED" },
    });

    expect(declined.status).toBe(200);
    expect((await series("Standup")).map((item) => item.answer)).toEqual([
      "DECLINED",
      "DECLINED",
      "DECLINED",
      "DECLINED",
    ]);

    // Accepted again on the calendar: the late one keeps its own guest.
    const [first] = await series("Standup");

    const again = await call(
      cookie,
      `/api/calendar/events/${required(first, "the series").eventId}/answer`,
      { method: "POST", body: { answer: "ACCEPTED" } }
    );

    expect(again.status).toBe(200);

    const late = (await series("Standup")).find(
      (item) => item.title === "Standup (late)"
    );

    expect(late?.answer).toBe("ACCEPTED");
    expect(late?.attendees.map((attendee) => attendee.address)).toContain(
      "zed@partner.example"
    );
  });

  it("follows an update that changes one occurrence, asking again only if it moved", async () => {
    const uid = "sync-1@partner.example";

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Sync",
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    await accept(request);

    const update = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 1,
        title: "Sync",
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
        overrides: [
          // Moved: answered again.
          {
            recurrenceId: SERIES + DAY,
            sequence: 1,
            start: SERIES + DAY + HOUR,
            title: "Sync",
            attendees: [{ address: mailbox.address }],
          },
          // Renamed only: the answer stays.
          {
            recurrenceId: SERIES + 2 * DAY,
            sequence: 1,
            start: SERIES + 2 * DAY,
            title: "Sync (demo)",
            attendees: [{ address: mailbox.address }],
          },
        ],
      })
    );

    expect(update.applied).toBe(true);
    expect(
      (await series("Sync")).map((item) => [
        item.title,
        item.start,
        item.answer,
      ])
    ).toEqual([
      ["Sync", SERIES, "ACCEPTED"],
      ["Sync", SERIES + DAY + HOUR, "NEEDS-ACTION"],
      ["Sync (demo)", SERIES + 2 * DAY, "ACCEPTED"],
      ["Sync", SERIES + 3 * DAY, "ACCEPTED"],
    ]);

    // The whole series moves half an hour, with no occurrence changed any more.
    const moved = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 2,
        title: "Sync",
        start: SERIES + HOUR / 2,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    expect(moved.applied).toBe(true);
    expect(
      (await series("Sync")).map((item) => [item.title, item.start])
    ).toEqual([
      ["Sync", SERIES + HOUR / 2],
      ["Sync", SERIES + DAY + HOUR / 2],
      ["Sync", SERIES + 2 * DAY + HOUR / 2],
      ["Sync", SERIES + 3 * DAY + HOUR / 2],
    ]);
  });

  it("goes on the calendar once when accepted twice at the same moment", async () => {
    const uid = "kickoff-1@partner.example";

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Kickoff",
        start: SERIES,
        attendees: [{ address: mailbox.address }],
      })
    );

    const answers = await Promise.all(
      [1, 2].map(() =>
        call(cookie, "/api/calendar/invitations/answer", {
          method: "POST",
          body: { ...request, answer: "ACCEPTED" },
        })
      )
    );

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect((await series("Kickoff")).length).toBe(1);
  });

  it("shows what clashes with the series' coming occurrences, not only its first", async () => {
    const at = SERIES + 14 * DAY + 3 * HOUR;

    const busy = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Dentist",
        start: at,
        end: at + HOUR,
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(busy.status).toBe(201);

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid: "planning-1@partner.example",
        organizer,
        title: "Planning",
        start: SERIES + 3 * HOUR,
        rrule: "FREQ=WEEKLY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    const { conflicts } = await card(request);

    expect(conflicts).toEqual([
      expect.objectContaining({ title: "Dentist", start: at, allDay: false }),
    ]);
  });

  it("stays answerable when one occurrence is called off, or the event is asked to again", async () => {
    const uid = "weekly-1@partner.example";

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Weekly",
        start: SERIES,
        rrule: "FREQ=WEEKLY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    // One week off: the series still stands.
    await deliver(
      organizer,
      ics({
        method: "CANCEL",
        uid,
        organizer,
        sequence: 1,
        recurrenceId: SERIES + 7 * DAY,
        start: SERIES + 7 * DAY,
        attendees: [],
      })
    );

    expect(await card(request)).toMatchObject({
      state: "open",
      canAnswer: true,
    });

    // All of it off: no answering.
    const off = await deliver(
      organizer,
      ics({ method: "CANCEL", uid, organizer, sequence: 2, attendees: [] })
    );

    expect(await card(request)).toMatchObject({
      state: "cancelled",
      canAnswer: false,
    });
    // Nothing on the calendar to cancel, but it is the organizer's.
    expect(await card(off)).toMatchObject({ state: "cancelled" });

    const refused = await call(cookie, "/api/calendar/invitations/answer", {
      method: "POST",
      body: { ...request, answer: "ACCEPTED" },
    });

    expect(refused.status).toBe(409);

    // Asked to again, as a guest added back is, at the cancellation's
    // SEQUENCE: the new invitation can be answered.
    const again = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 2,
        title: "Weekly",
        start: SERIES,
        rrule: "FREQ=WEEKLY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    expect(await card(again)).toMatchObject({
      state: "open",
      canAnswer: true,
    });
  });

  it("can't be answered from an invitation a newer one replaced", async () => {
    const uid = "retro-1@partner.example";

    const first = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Retro",
        start: SERIES,
        attendees: [{ address: mailbox.address }],
      })
    );

    await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        sequence: 1,
        title: "Retro",
        start: SERIES + HOUR,
        attendees: [{ address: mailbox.address }],
      })
    );

    const answered = await call<{ message: string }>(
      cookie,
      "/api/calendar/invitations/answer",
      { method: "POST", body: { ...first, answer: "ACCEPTED" } }
    );

    expect(answered.status).toBe(409);
    expect(await series("Retro")).toEqual([]);
  });

  it("is answered and removed one occurrence at a time, or all of it", async () => {
    const uid = "crit-1@partner.example";

    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        organizer,
        title: "Critique",
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      })
    );

    await accept(request);

    const [first] = await series("Critique");
    const id = required(first, "the series").eventId;

    const answer = (
      eventId: string,
      body: {
        answer: string;
        scope: "this" | "all";
        occurrence: number;
      }
    ) =>
      call(cookie, `/api/calendar/events/${eventId}/answer`, {
        method: "POST",
        body,
      });

    const before = required((await series("Critique"))[1], "the second");

    // The second can't be made: declined alone, the organizer told.
    expect(
      (
        await answer(id, {
          answer: "DECLINED",
          scope: "this",
          occurrence: SERIES + DAY,
        })
      ).status
    ).toBe(200);
    expect((await series("Critique")).map((item) => item.answer)).toEqual([
      "ACCEPTED",
      "DECLINED",
      "ACCEPTED",
      "ACCEPTED",
    ]);
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Declined: Critique"
    );

    // Answered twice at the same moment: both are taken, the last kept.
    const third = await Promise.all(
      (["TENTATIVE", "DECLINED"] as const).map((given) =>
        answer(id, {
          answer: given,
          scope: "this",
          occurrence: SERIES + 2 * DAY,
        })
      )
    );

    expect(third.map((answered) => answered.status)).toEqual([200, 200]);
    expect(await series("Critique")).toHaveLength(4);

    // No occurrence starts then.
    expect(
      (
        await answer(id, {
          answer: "ACCEPTED",
          scope: "this",
          occurrence: SERIES + HOUR,
        })
      ).status
    ).toBe(404);

    // "Every event" from the declined one answers the series, that one too.
    const declined = required(
      (await series("Critique"))[1],
      "the declined one"
    );

    // The organizer has that answer; of the series they'd still hear.
    expect(declined.removal).toMatchObject({
      this: { hears: null, until: SERIES + DAY + HOUR },
      all: { hears: "organizer" },
    });

    // Its own row now, the same occurrence to the calendar (an open dialog keeps it).
    expect(declined.eventId).not.toBe(id);
    expect(declined.key).toBe(before.key);
    expect(
      (
        await answer(declined.eventId, {
          answer: "TENTATIVE",
          scope: "all",
          occurrence: SERIES + DAY,
        })
      ).status
    ).toBe(200);
    expect((await series("Critique")).map((item) => item.answer)).toEqual([
      "TENTATIVE",
      "TENTATIVE",
      "TENTATIVE",
      "TENTATIVE",
    ]);

    const remove = (eventId: string, query: string) =>
      call(cookie, `/api/calendar/events/${eventId}?${query}`, {
        method: "DELETE",
      });

    // When the series ends is the organizer's to say.
    expect(
      (await remove(id, `scope=following&occurrence=${SERIES + 2 * DAY}`))
        .status
    ).toBe(400);

    // One removed: the others stay. The changed one too, and it doesn't come back.
    expect(
      (await remove(id, `scope=this&occurrence=${SERIES + 2 * DAY}`)).status
    ).toBe(200);
    expect(
      (await remove(declined.eventId, `scope=this&occurrence=${SERIES + DAY}`))
        .status
    ).toBe(200);
    expect((await series("Critique")).map((item) => item.start)).toEqual([
      SERIES,
      SERIES + 3 * DAY,
    ]);
  });

  it("keeps a removed occurrence off when the organizer updates the series", async () => {
    const uid = "studio-1@partner.example";

    const file = (sequence: number, title: string) =>
      ics({
        method: "REQUEST",
        uid,
        sequence,
        organizer,
        title,
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=4",
        attendees: [{ address: mailbox.address }],
      });

    await accept(await deliver(organizer, file(0, "Studio")));
    const [first] = await series("Studio");

    const removed = await call(
      cookie,
      `/api/calendar/events/${required(first, "the series").eventId}?scope=this&occurrence=${SERIES + DAY}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);
    expect((await deliver(organizer, file(1, "Studio time"))).applied).toBe(
      true
    );
    expect((await series("Studio time")).map((item) => item.start)).toEqual([
      SERIES,
      SERIES + 2 * DAY,
      SERIES + 3 * DAY,
    ]);
  });

  it("moves once a newer version is accepted, also from a sender without DMARC", async () => {
    const uid = "nodmarc-1@partner.example";

    const file = (sequence: number, start: number) =>
      ics({
        method: "REQUEST",
        uid,
        sequence,
        organizer,
        title: "Site visit",
        start,
        attendees: [{ address: mailbox.address }],
      });

    await accept(await deliver(organizer, file(0, SERIES)));

    const update = await deliver(organizer, file(1, SERIES + 5 * HOUR), "fail");

    // Not on its own; on the person's word.
    expect((await series("Site visit")).map((item) => item.start)).toEqual([
      SERIES,
    ]);
    await accept(update);
    expect(
      (await series("Site visit")).map((item) => [item.start, item.answer])
    ).toEqual([[SERIES + 5 * HOUR, "ACCEPTED"]]);
  });

  it("reminds as of a timed event once the organizer gave its day a time", async () => {
    const event = {
      method: "REQUEST" as const,
      uid: "hold-1@partner.example",
      organizer,
      title: "Hold the date",
      start: SERIES,
      attendees: [{ address: mailbox.address }],
    };

    const date = (ms: number) => stamp(ms).slice(0, 8);

    // All day, with an alert at 9:00 on the day.
    const held = ics(event)
      .replace(/DTSTART:.+/u, `DTSTART;VALUE=DATE:${date(SERIES)}`)
      .replace(/DTEND:.+/u, `DTEND;VALUE=DATE:${date(SERIES + DAY)}`)
      .replace(
        "END:VEVENT",
        "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT9H\r\nEND:VALARM\r\nEND:VEVENT"
      );

    await accept(await deliver(organizer, held));
    expect(
      (await series("Hold the date")).map((item) => item.reminders)
    ).toEqual([[-540]]);

    await deliver(organizer, ics({ ...event, sequence: 1 }));
    expect(
      (await series("Hold the date")).map((item) => [
        item.start,
        item.reminders,
      ])
    ).toEqual([[SERIES, [10]]]);
  });

  it("keeps an answer to one occurrence when the organizer only renames the series", async () => {
    const uid = "salon-1@partner.example";

    const file = (sequence: number, title: string) =>
      ics({
        method: "REQUEST",
        uid,
        sequence,
        organizer,
        title,
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=3",
        attendees: [{ address: mailbox.address }],
      });

    await accept(await deliver(organizer, file(0, "Salon")));
    const [first] = await series("Salon");

    const declined = await call(
      cookie,
      `/api/calendar/events/${required(first, "the series").eventId}/answer`,
      {
        method: "POST",
        body: {
          answer: "DECLINED",
          scope: "this",
          occurrence: SERIES + DAY,
        },
      }
    );

    expect(declined.status).toBe(200);
    await deliver(organizer, file(1, "Salon evening"));
    expect(
      (await series("Salon")).map((item) => [item.title, item.answer])
    ).toEqual([
      ["Salon evening", "ACCEPTED"],
      ["Salon evening", "DECLINED"],
      ["Salon evening", "ACCEPTED"],
    ]);
  });

  it("answers a changed occurrence on the calendar its series is on, also declining it", async () => {
    const uid = "clinic-1@partner.example";

    const side = await call<{ calendar: { id: string } }>(
      cookie,
      "/api/calendar/calendars",
      { method: "POST", body: { name: "Clinic", color: "c3" } }
    );

    expect(side.status).toBe(201);

    await accept(
      await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Clinic",
          start: SERIES,
          rrule: "FREQ=DAILY;COUNT=3",
          attendees: [{ address: mailbox.address }],
        })
      )
    );

    const first = required((await series("Clinic"))[0], "the series");

    const kept = await call(cookie, `/api/calendar/events/${first.eventId}`, {
      method: "PUT",
      body: {
        calendarId: side.body.calendar.id,
        title: "Clinic",
        start: first.start,
        end: first.end,
        allDay: false,
        timeZone: "UTC",
        scope: "all",
        occurrence: first.occurrence,
      },
    });

    expect(kept.status).toBe(200);

    // One moved, from a sender whose domain doesn't vouch for it.
    const one = (occurrence: number) =>
      deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          sequence: 1,
          organizer,
          title: "Clinic",
          start: occurrence + 3 * HOUR,
          recurrenceId: occurrence,
          attendees: [{ address: mailbox.address }],
        }),
        "fail"
      );

    await accept(await one(SERIES + DAY));

    const declined = await call(cookie, "/api/calendar/invitations/answer", {
      method: "POST",
      body: { ...(await one(SERIES + 2 * DAY)), answer: "DECLINED" },
    });

    expect(declined.status).toBe(200);
    expect(
      (await series("Clinic")).map((item) => [
        item.start,
        item.answer,
        item.calendarId === side.body.calendar.id,
      ])
    ).toEqual([
      [SERIES, "ACCEPTED", true],
      [SERIES + DAY + 3 * HOUR, "ACCEPTED", true],
      [SERIES + 2 * DAY + 3 * HOUR, "DECLINED", true],
    ]);
  });

  it("keeps the person on an event they were invited to through a group", async () => {
    const uid = "group-1@partner.example";

    const file = (sequence: number, title: string) =>
      ics({
        method: "REQUEST",
        uid,
        sequence,
        organizer,
        title,
        start: SERIES,
        attendees: [{ address: "team@partner.example" }],
      });

    await accept(await deliver(organizer, file(0, "Offsite")));
    await deliver(organizer, file(1, "Offsite day"));
    expect(
      (await series("Offsite")).map((item) => [item.title, item.answer])
    ).toEqual([["Offsite day", "ACCEPTED"]]);
  });

  it("is cancelled whole, also an occurrence changed more often than the series", async () => {
    const uid = "forum-1@partner.example";
    const attendees = [{ address: mailbox.address }];

    await accept(
      await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Forum",
          start: SERIES,
          rrule: "FREQ=DAILY;COUNT=3",
          attendees,
        })
      )
    );
    await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid,
        sequence: 3,
        organizer,
        title: "Forum",
        start: SERIES + DAY + HOUR,
        recurrenceId: SERIES + DAY,
        attendees,
      })
    );
    await deliver(
      organizer,
      ics({ method: "CANCEL", uid, sequence: 1, organizer, attendees: [] })
    );
    expect((await series("Forum")).map((item) => item.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
  });

  it("to single occurrences only: removing one leaves the other", async () => {
    const uid = "guestday-1@partner.example";

    for (const days of [0, 2]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one invitation after another
      const message = await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Guest day",
          start: SERIES + days * DAY,
          recurrenceId: SERIES + days * DAY,
          attendees: [{ address: mailbox.address }],
        })
      );

      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await accept(message);
    }

    const first = required((await series("Guest day"))[0], "the first");

    const removed = await call(
      cookie,
      `/api/calendar/events/${first.eventId}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);
    expect((await series("Guest day")).map((item) => item.start)).toEqual([
      SERIES + 2 * DAY,
    ]);
  });

  it("to one occurrence, then to all of it at another time: the one doesn't stay behind", async () => {
    const uid = "guestday-2@partner.example";

    await accept(
      await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Open day",
          start: SERIES + DAY,
          recurrenceId: SERIES + DAY,
          sequence: 1,
          attendees: [{ address: mailbox.address }],
        })
      )
    );

    await accept(
      await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Open day",
          start: SERIES + 2 * HOUR,
          rrule: "FREQ=DAILY;COUNT=3",
          sequence: 2,
          attendees: [{ address: mailbox.address }],
        })
      )
    );

    expect((await series("Open day")).map((item) => item.start)).toEqual([
      SERIES + 2 * HOUR,
      SERIES + DAY + 2 * HOUR,
      SERIES + 2 * DAY + 2 * HOUR,
    ]);
  });

  it("is removed whole when every event is picked on a changed occurrence", async () => {
    const request = await deliver(
      organizer,
      ics({
        method: "REQUEST",
        uid: "huddle-1@partner.example",
        organizer,
        title: "Huddle",
        start: SERIES,
        rrule: "FREQ=DAILY;COUNT=3",
        attendees: [{ address: mailbox.address }],
        overrides: [
          {
            recurrenceId: SERIES + DAY,
            start: SERIES + DAY + HOUR,
            title: "Huddle (late)",
            attendees: [{ address: mailbox.address }],
          },
        ],
      })
    );

    await accept(request);

    const late = required(
      (await series("Huddle")).find((item) => item.title === "Huddle (late)"),
      "the changed one"
    );

    const removed = await call(
      cookie,
      `/api/calendar/events/${late.eventId}?scope=all&occurrence=${SERIES + DAY}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);
    expect(await series("Huddle")).toEqual([]);
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Declined: Huddle"
    );
  });

  it("doesn't move to a calendar that has the same event", async () => {
    const uid = "offsite-1@partner.example";

    await accept(
      await deliver(
        organizer,
        ics({
          method: "REQUEST",
          uid,
          organizer,
          title: "Offsite",
          start: SERIES,
          attendees: [{ address: mailbox.address }],
        })
      )
    );

    const side = await call<{ calendar: { id: string } }>(
      cookie,
      "/api/calendar/calendars",
      { method: "POST", body: { name: "Copies", color: "c4" } }
    );

    expect(side.status).toBe(201);

    // The same file, imported there.
    const imported = await call(
      cookie,
      `/api/calendar/calendars/${side.body.calendar.id}/import`,
      {
        method: "POST",
        body: {
          ics: [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Partner//Calendar//EN",
            ...veventLines({
              uid,
              organizer,
              title: "Offsite (copy)",
              start: SERIES,
              attendees: [],
            }),
            "END:VCALENDAR",
            "",
          ].join("\r\n"),
        },
      }
    );

    expect(imported.status).toBe(200);

    const event = required(
      (await series("Offsite")).find((item) => item.title === "Offsite"),
      "the invitation"
    );

    const moved = await call<{ error: { message: string } }>(
      cookie,
      `/api/calendar/events/${event.eventId}`,
      {
        method: "PUT",
        body: {
          calendarId: side.body.calendar.id,
          title: event.title,
          start: event.start,
          end: event.end,
          allDay: false,
          timeZone: "UTC",
        },
      }
    );

    expect(moved.status).toBe(409);
    expect(moved.body.error.message).toBe(
      "That calendar already has this event"
    );
  });
});

describe("a guest's reply to one occurrence", () => {
  const guest = "erin@guest.example";
  const SERIES = Date.UTC(2027, 4, 3, 14);
  let eventId = "";

  beforeAll(async () => {
    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      {
        method: "POST",
        body: {
          calendarId,
          title: "1:1",
          start: SERIES,
          end: SERIES + HOUR,
          allDay: false,
          timeZone: "UTC",
          rrule: "FREQ=WEEKLY;COUNT=3",
          guests: [{ address: guest }],
          mailboxId: mailbox.mailboxId,
        },
      }
    );

    expect(created.status).toBe(201);
    eventId = created.body.event.eventId;
  });

  it("sets their answer on that occurrence only", async () => {
    const { uid } = z
      .object({ uid: z.string() })
      .parse(
        await env.DB.prepare("SELECT uid FROM calendar_events WHERE id = ?")
          .bind(eventId)
          .first()
      );

    const reply = await deliver(
      guest,
      ics({
        method: "REPLY",
        uid,
        organizer: mailbox.address,
        recurrenceId: SERIES + 7 * DAY,
        start: SERIES + 7 * DAY,
        attendees: [{ address: guest, status: "DECLINED" }],
      })
    );

    expect(reply.applied).toBe(true);

    const all = await occurrences(cookie, SERIES - HOUR, SERIES + 15 * DAY);

    expect(
      all
        .filter((item) => item.title === "1:1")
        .map((item) => [
          item.start,
          item.attendees.find((attendee) => attendee.address === guest)?.status,
        ])
    ).toEqual([
      [SERIES, "NEEDS-ACTION"],
      [SERIES + 7 * DAY, "DECLINED"],
      [SERIES + 14 * DAY, "NEEDS-ACTION"],
    ]);
  });

  it("adds nothing for a time the series doesn't have", async () => {
    const { uid } = z
      .object({ uid: z.string() })
      .parse(
        await env.DB.prepare("SELECT uid FROM calendar_events WHERE id = ?")
          .bind(eventId)
          .first()
      );

    const between = SERIES + 2 * DAY;

    const reply = await deliver(
      guest,
      ics({
        method: "REPLY",
        uid,
        organizer: mailbox.address,
        recurrenceId: between,
        start: between,
        attendees: [{ address: guest, status: "ACCEPTED" }],
      })
    );

    expect(reply.applied).toBe(false);
    expect(await occurrences(cookie, between, between + HOUR)).toEqual([]);
  });
});
