import { beforeAll, describe, expect, it } from "bun:test";

import { createDb } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { required } from "@open-workspace/core/shared";
import {
  env,
  hooks,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";
import { z } from "zod";

import {
  call,
  eventually,
  HOUR,
  ORIGIN,
  occurrences,
  ownMailbox,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let mailbox = { mailboxId: "", address: "" };

const START = Date.UTC(2027, 4, 14, 17, 30);

type Card = {
  title: string;
  location: string;
  allDay: boolean;
  start: number;
  end: number;
  timeZone: string;
  eventId: string | null;
};

/** A booking confirmation as a restaurant's system sends it: HTML with schema.org markup. */
const reservation = (subject: string) =>
  JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FoodEstablishmentReservation",
    reservationNumber: "R-1042",
    reservationFor: {
      "@type": "FoodEstablishment",
      name: "Trattoria Sole",
      address: {
        "@type": "PostalAddress",
        streetAddress: "Knez Mihailova 12",
        addressLocality: "Belgrade",
      },
    },
    startTime: "2027-05-14T19:30:00+02:00",
    endTime: "2027-05-14T21:30:00+02:00",
    name: subject,
  });

/** Mail as Email Routing hands it over. */
async function deliver(subject: string, html: string, extra: string[] = []) {
  const id = `${crypto.randomUUID()}@sole.example`;

  const { rejection } = await hooks.email({
    from: "booking@sole.example",
    to: mailbox.address,
    raw: [
      "Received: from mail.sole.example (192.0.2.10)",
      `        by cloudflare-email.net (cloudflare) id ${crypto.randomUUID().slice(0, 12)}`,
      `        for <${mailbox.address}>; Mon, 01 Mar 2027 10:00:00 +0000`,
      "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=sole.example policy.dmarc=reject; spf=pass smtp.mailfrom=booking@sole.example",
      "From: Trattoria Sole <booking@sole.example>",
      `To: ${mailbox.address}`,
      `Subject: ${subject}`,
      `Message-ID: <${id}>`,
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "",
      html,
      ...extra,
      "--b1--",
      "",
    ].join("\r\n"),
  });

  expect(rejection).toBeUndefined();
}

const messageRow = z.object({ mailbox_id: z.string(), message_id: z.string() });

/** The message the calendar kept an appointment from, by its subject. */
const kept = async (subject: string) => {
  const row = await eventually(
    async () =>
      messageRow
        .nullable()
        .parse(
          await env.DB.prepare(
            "SELECT mailbox_id, message_id FROM calendar_mail_events WHERE subject = ?"
          )
            .bind(subject)
            .first()
        ),
    `the calendar kept no appointment from “${subject}”`
  );

  return { mailboxId: row.mailbox_id, messageId: row.message_id };
};

const page = (html: string, subject: string) =>
  `<html><head><script type="application/ld+json">${reservation(subject)}</script></head><body>${html}</body></html>`;

const card = (as: string, message: { mailboxId: string; messageId: string }) =>
  call<{ event: Card | null }>(
    as,
    `/api/calendar/mail-events?mailboxId=${message.mailboxId}&messageId=${message.messageId}`
  );

const add = (as: string, message: { mailboxId: string; messageId: string }) =>
  call<{ eventId: string }>(as, "/api/calendar/mail-events/add", {
    method: "POST",
    body: message,
  });

beforeAll(async () => {
  cookie = await signIn();
  mailbox = await ownMailbox(cookie);
});

describe("an appointment a message names", () => {
  let message = { mailboxId: "", messageId: "" };

  beforeAll(async () => {
    await deliver(
      "Your table at Trattoria Sole",
      page("<p>See you on Friday at 19:30.</p>", "Dinner at Trattoria Sole")
    );

    message = await kept("Your table at Trattoria Sole");
  });

  it("is read from the message's schema.org markup, for the card", async () => {
    const { status, body } = await card(cookie, message);

    expect(status).toBe(200);
    expect(body.event).toEqual({
      title: "Trattoria Sole",
      location: "Trattoria Sole, Knez Mihailova 12, Belgrade",
      allDay: false,
      start: START,
      end: START + 2 * HOUR,
      timeZone: "UTC",
      eventId: null,
    });
  });

  it("is worth asking for again only while the message has just come", async () => {
    const asked = async (receivedAt: number) =>
      (
        await call<{ event: Card | null; arriving: boolean }>(
          cookie,
          `/api/calendar/mail-events?mailboxId=${message.mailboxId}&messageId=msg_other&receivedAt=${new Date(receivedAt).toISOString()}`
        )
      ).body;

    expect(await asked(Date.now())).toMatchObject({
      event: null,
      arriving: true,
    });
    expect(await asked(Date.now() - 10 * 60_000)).toMatchObject({
      event: null,
      arriving: false,
    });
  });

  it("goes on the default calendar once, however often it's added", async () => {
    const first = await add(cookie, message);

    expect(first.status).toBe(200);

    const again = await add(cookie, message);

    expect(again.body.eventId).toBe(first.body.eventId);

    const found = (
      await occurrences(cookie, START - HOUR, START + 3 * HOUR)
    ).filter((occurrence) => occurrence.title === "Trattoria Sole");

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ start: START, reminders: [10] });

    const after = await card(cookie, message);

    expect(after.body.event?.eventId).toBe(first.body.eventId);
  });

  it("isn't offered once the person turns it off", async () => {
    const off = await call(cookie, "/api/calendar/preferences", {
      method: "PUT",
      body: { mailEvents: false },
    });

    expect(off.status).toBe(200);
    expect((await card(cookie, message)).body.event).toBeNull();

    await call(cookie, "/api/calendar/preferences", {
      method: "PUT",
      body: { mailEvents: true },
    });

    expect((await card(cookie, message)).body.event).not.toBeNull();
  });

  it("is no one's but the mailbox's readers'", async () => {
    const db = createDb(env.DB);
    const userId = `usr_outsider_${crypto.randomUUID()}`;
    const now = new Date();

    await db.insert(users).values({
      id: userId,
      name: "Outsider",
      email: `${userId}@example.test`,
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    const login = await worker.fetch(`${ORIGIN}/api/auth/mock/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId }),
    });

    expect(login.status).toBe(200);
    await login.arrayBuffer();

    const outsider = required(
      login.headers.get("set-cookie")?.split(";", 1)[0],
      "login sets a session cookie"
    );

    expect((await card(outsider, message)).status).toBe(404);
    expect((await add(outsider, message)).status).toBe(404);
  });
  it("is forgotten a week after it ended, and not before", async () => {
    const hourly = () =>
      hooks.scheduled({ cron: "17 * * * *", scheduledTime: Date.now() });

    await hourly();
    expect((await card(cookie, message)).body.event).not.toBeNull();

    await env.DB.prepare(
      "UPDATE calendar_mail_events SET start = ?, end = ? WHERE message_id = ?"
    )
      .bind("2020-01-01T19:30:00Z", "2020-01-01T21:30:00Z", message.messageId)
      .run();
    await hourly();

    expect((await card(cookie, message)).body.event).toBeNull();
  });
});

describe("a message with a calendar file that isn't an invitation", () => {
  it("offers the file's event, before the markup's", async () => {
    await deliver("Your ticket", page("Your ticket", "Ticket"), [
      "--b1",
      'Content-Type: application/octet-stream; name="ticket.ics"',
      'Content-Disposition: attachment; filename="ticket.ics"',
      "",
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        "UID:ticket-1@sole.example",
        "DTSTAMP:20270101T000000Z",
        "DTSTART;TZID=Asia/Tokyo:20270601T190000",
        "DTEND;TZID=Asia/Tokyo:20270601T210000",
        "SUMMARY:Night concert",
        "LOCATION:Hall 2",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    ]);

    const message = await kept("Your ticket");
    const start = Date.UTC(2027, 5, 1, 10);

    expect((await card(cookie, message)).body.event).toEqual({
      title: "Night concert",
      location: "Hall 2",
      allDay: false,
      start,
      end: start + 2 * HOUR,
      timeZone: "Asia/Tokyo",
      eventId: null,
    });

    expect((await add(cookie, message)).status).toBe(200);

    const found = await occurrences(cookie, start - HOUR, start + 3 * HOUR);

    expect(found.map((occurrence) => occurrence.title)).toEqual([
      "Night concert",
    ]);
  });
});

describe("a message with an invitation", () => {
  it("gets the invitation's card, not a second one", async () => {
    const uid = `dinner-${crypto.randomUUID()}@sole.example`;

    await deliver("Dinner (with invite)", page("Dinner", "Dinner"), [
      "--b1",
      "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
      'Content-Disposition: attachment; filename="dinner.ics"',
      "",
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        `UID:${uid}`,
        "DTSTAMP:20270101T000000Z",
        "DTSTART:20270514T173000Z",
        "DTEND:20270514T193000Z",
        "SUMMARY:Dinner",
        "ORGANIZER:mailto:booking@sole.example",
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mailbox.address}`,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    ]);

    const invitation = await eventually(
      async () =>
        messageRow
          .nullable()
          .parse(
            await env.DB.prepare(
              "SELECT mailbox_id, message_id FROM calendar_invitations WHERE uid = ?"
            )
              .bind(uid)
              .first()
          ),
      "the invitation wasn't kept"
    );

    const message = {
      mailboxId: invitation.mailbox_id,
      messageId: invitation.message_id,
    };

    // Once a later message's appointment is kept, this one had its turn.
    await deliver("After the invitation", page("Dinner", "Dinner"));
    await kept("After the invitation");

    expect((await card(cookie, message)).body.event).toBeNull();

    const { results } = await env.DB.prepare(
      "SELECT id FROM calendar_mail_events WHERE message_id = ?"
    )
      .bind(message.messageId)
      .all();

    expect(results).toEqual([]);
  });
});
