import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import {
  env,
  hooks,
  mcpAccessToken,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import { REMINDER_CRON } from "../../shared/module.ts";
import { davRequest, stamp, vevent } from "./caldav-helpers.ts";
import {
  call,
  eventually,
  HOUR,
  occurrences,
  ORIGIN,
  ownMailbox,
  sentSubjects,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let token = "";
let userId = "";
let mailbox = { mailboxId: "", address: "" };

const START = Date.UTC(2027, 8, 6, 9);
const guest = "guest@partner.example";

const dav = (
  method: string,
  path: string,
  init: {
    body?: string;
    headers?: Record<string, string>;
    bearer?: string;
  } = {}
) =>
  davRequest(method, path, {
    ...init,
    authorization: `Bearer ${init.bearer ?? token}`,
  });

/** A new calendar, as DAVx⁵ makes one at a name it picks; its path. */
async function newCalendar(name: string, owner = userId, bearer = token) {
  const path = `/caldav/calendars/${owner}/${name}/`;

  const made = await dav("MKCOL", path, {
    bearer,
    body: `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${name}</d:displayname></d:prop></d:set></d:mkcol>`,
  });

  expect(made.status).toBe(201);

  return path;
}

/** The person's event with a guest, as Apple Calendar saves one. */
const withGuest = (uid: string, title: string, start = START) =>
  vevent({
    uid,
    title,
    start,
    extra: [
      `ORGANIZER;CN=Admin:mailto:${mailbox.address}`,
      `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${mailbox.address}`,
      `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${guest}`,
    ],
  });

const sent = () => sentSubjects(cookie, mailbox.mailboxId);

/** The minute job, `minutes` from now. */
async function minuteJob(minutes: number) {
  const { background } = await hooks.scheduled({
    cron: REMINDER_CRON,
    scheduledTime: Date.now() + minutes * 60_000,
  });

  expect(background).toEqual([]);
}

beforeAll(async () => {
  cookie = await signIn();
  mailbox = await ownMailbox(cookie);
  token = (
    await mcpAccessToken(cookie, {
      scope: "calendar.read calendar.write",
      resource: `${ORIGIN}/caldav`,
    })
  ).accessToken;

  const user = await env.DB.prepare("SELECT id FROM users").first<{
    id: string;
  }>();

  userId = required(user, "the person signed up").id;
});

describe("moving an event between calendars in an app", () => {
  let home = "";
  let work = "";

  it("tells the guests nothing when the app PUTs it in the new calendar first", async () => {
    home = await newCalendar("home");
    work = await newCalendar("work");

    expect(
      (
        await dav("PUT", `${home}standup.ics`, {
          body: withGuest("standup@apple.example", "Standup"),
        })
      ).status
    ).toBe(201);
    await eventually(
      async () => (await sent()).includes("Invitation: Standup"),
      "the guest is invited"
    );

    const before = (await sent()).length;

    const put = await dav("PUT", `${work}standup.ics`, {
      headers: { "if-none-match": "*" },
      body: withGuest("standup@apple.example", "Standup"),
    });

    expect(put.status).toBe(201);
    // Already moved: the old copy is gone.
    expect([204, 404]).toContain(
      (await dav("DELETE", `${home}standup.ics`)).status
    );
    expect((await dav("GET", `${work}standup.ics`)).status).toBe(200);
    expect((await dav("GET", `${home}standup.ics`)).status).toBe(404);

    const listed = await occurrences(cookie, START - HOUR, START + 2 * HOUR);

    expect(listed.map((item) => item.title)).toEqual(["Standup"]);
    await minuteJob(5);
    expect((await sent()).length).toBe(before);
  });

  it("tells the guests nothing when the app DELETEs it from the old calendar first", async () => {
    const before = (await sent()).length;

    expect((await dav("DELETE", `${work}standup.ics`)).status).toBe(204);
    expect((await dav("GET", `${work}standup.ics`)).status).toBe(404);
    expect(await occurrences(cookie, START - HOUR, START + 2 * HOUR)).toEqual(
      []
    );

    const put = await dav("PUT", `${home}standup-2.ics`, {
      headers: { "if-none-match": "*" },
      body: withGuest("standup@apple.example", "Standup"),
    });

    expect(put.status).toBe(201);
    expect(
      (await dav("GET", `${home}standup-2.ics`)).text.replaceAll("\r\n ", "")
    ).toContain(`mailto:${guest}`);
    await minuteJob(5);
    expect((await sent()).length).toBe(before);
  });

  it("keeps a guest's answer that came while the app was moving it", async () => {
    const uid = "review@apple.example";
    const at = START + 24 * HOUR;

    expect(
      (
        await dav("PUT", `${home}review.ics`, {
          body: withGuest(uid, "Review", at),
        })
      ).status
    ).toBe(201);
    expect((await dav("DELETE", `${home}review.ics`)).status).toBe(204);

    // The guest's yes comes between the DELETE and the PUT.
    const { rejection } = await hooks.email({
      from: guest,
      to: mailbox.address,
      raw: [
        "Received: from mail.partner.example (192.0.2.10)",
        "        by cloudflare-email.net (cloudflare) id 1a2b3c4d5e6f",
        `        for <${mailbox.address}>; Mon, 01 Mar 2027 10:00:00 +0000`,
        `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=partner.example policy.dmarc=reject; spf=pass smtp.mailfrom=${guest}`,
        `From: <${guest}>`,
        `To: ${mailbox.address}`,
        "Subject: Accepted: Review",
        `Message-ID: <${crypto.randomUUID()}@partner.example>`,
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b1"',
        "",
        "--b1",
        "Content-Type: text/calendar; charset=utf-8; method=REPLY",
        'Content-Disposition: attachment; filename="reply.ics"',
        "",
        vevent({
          uid,
          title: "Review",
          start: at,
          extra: [
            `ORGANIZER:mailto:${mailbox.address}`,
            `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${guest}`,
          ],
        }).replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:REPLY"),
        "--b1--",
        "",
      ].join("\r\n"),
    });

    expect(rejection).toBeUndefined();
    await eventually(
      () =>
        env.DB.prepare(
          "SELECT id FROM calendar_invitations WHERE uid = ? AND method = 'REPLY'"
        )
          .bind(uid)
          .first(),
      "the reply is kept"
    );

    expect(
      (
        await dav("PUT", `${work}review.ics`, {
          headers: { "if-none-match": "*" },
          body: withGuest(uid, "Review", at),
        })
      ).status
    ).toBe(201);

    const [listed] = await occurrences(cookie, at - HOUR, at + 2 * HOUR);

    expect(listed?.attendees).toEqual([
      expect.objectContaining({ address: guest, status: "ACCEPTED" }),
    ]);
  });

  it("tells the guests nothing of a meeting that's over, moved or deleted", async () => {
    const event = withGuest(
      "retro@apple.example",
      "Retro",
      Date.now() - 7 * 24 * HOUR
    );

    expect((await dav("PUT", `${home}retro.ics`, { body: event })).status).toBe(
      201
    );

    const before = await sent();

    expect((await dav("DELETE", `${home}retro.ics`)).status).toBe(204);
    expect((await dav("PUT", `${work}retro.ics`, { body: event })).status).toBe(
      201
    );
    expect(await sent()).toEqual(before);

    expect((await dav("DELETE", `${work}retro.ics`)).status).toBe(204);
    await minuteJob(5);
    expect(await sent()).toEqual(before);
  });

  it("tells the guests of a delete no PUT follows, a little later", async () => {
    expect((await dav("DELETE", `${home}standup-2.ics`)).status).toBe(204);
    await minuteJob(0);
    expect(await sent()).not.toContain("Cancelled: Standup");

    await minuteJob(5);
    await eventually(
      async () => (await sent()).includes("Cancelled: Standup"),
      "the guest hears it's off"
    );
  });
});

describe("what an app writes", () => {
  it("changes nothing else when an app adds a reminder to a day that repeats", async () => {
    const { body: listed } = await call<{
      calendars: { id: string; isDefault: boolean }[];
    }>(cookie, "/api/calendar/calendars");

    const calendarId = required(
      listed.calendars.find((calendar) => calendar.isDefault),
      "everyone has a default calendar"
    ).id;

    const day = Date.UTC(2027, 8, 6);

    const file = async (title: string, guests: { address: string }[]) => {
      const { status, body } = await call<{ event: { eventId: string } }>(
        cookie,
        "/api/calendar/events",
        {
          method: "POST",
          body: {
            calendarId,
            title,
            start: day,
            end: day + 24 * HOUR,
            allDay: true,
            timeZone: "Europe/Berlin",
            rrule: "FREQ=WEEKLY",
            reminders: [],
            guests,
            mailboxId: mailbox.mailboxId,
          },
        }
      );

      expect(status).toBe(201);

      const row = await env.DB.prepare(
        "SELECT uid FROM calendar_events WHERE id = ?"
      )
        .bind(body.event.eventId)
        .first<{ uid: string }>();

      const path = `/caldav/calendars/${userId}/${calendarId}/${encodeURIComponent(required(row, "it's kept").uid)}.ics`;
      const before = (await dav("GET", path)).text;

      const put = await dav("PUT", path, {
        body: before.replace(
          "END:VEVENT",
          "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15H\r\nEND:VALARM\r\nEND:VEVENT"
        ),
      });

      expect(put.status).toBe(204);

      return (await dav("GET", path)).text;
    };

    // Its guests hear nothing: a reminder is the person's own.
    expect(await file("Release day", [{ address: guest }])).toContain(
      "SEQUENCE:0"
    );
    expect(await sent()).not.toContain("Updated invitation: Release day");

    // One without guests doesn't become a meeting someone organizes.
    const alone = await file("Rent", []);

    expect(alone).toContain("TRIGGER:-PT900M");
    expect(alone).not.toContain("ORGANIZER");
  });

  it("refuses an event it can't keep whole, rather than dropping part of it", async () => {
    const path = await newCalendar("checks");

    const rdate = await dav("PUT", `${path}rdate.ics`, {
      body: vevent({
        uid: "rdate@app.example",
        title: "Odd days",
        start: START,
        extra: [`RDATE:${stamp(START + 50 * HOUR)}`],
      }),
    });

    expect(rdate.status).toBe(403);

    const long = await dav("PUT", `${path}long.ics`, {
      body: vevent({
        uid: "long@app.example",
        title: "Forever",
        start: START,
      }).replace(/DTEND:\d+T\d+Z/u, `DTEND:${stamp(START + 800 * 24 * HOUR)}`),
    });

    expect(long.status).toBe(403);
    expect((await dav("GET", `${path}long.ics`)).status).toBe(404);
  });

  it("takes away many changed occurrences at once", async () => {
    const path = await newCalendar("daily");
    const uid = "daily@app.example";

    const series = (changed: number) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Apple Inc.//macOS 15//EN",
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(START)}`,
        `DTEND:${stamp(START + HOUR)}`,
        "RRULE:FREQ=DAILY;COUNT=200",
        "SUMMARY:Daily",
        "END:VEVENT",
        ...Array.from({ length: changed }, (_, index) => {
          const day = START + (index + 1) * 24 * HOUR;

          return [
            "BEGIN:VEVENT",
            `UID:${uid}`,
            `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
            `RECURRENCE-ID:${stamp(day)}`,
            `DTSTART:${stamp(day + HOUR)}`,
            `DTEND:${stamp(day + 2 * HOUR)}`,
            `SUMMARY:Daily ${index + 1}`,
            "END:VEVENT",
          ].join("\r\n");
        }),
        "END:VCALENDAR",
        "",
      ].join("\r\n");

    const rows = () =>
      env.DB.prepare("SELECT count(*) AS n FROM calendar_events WHERE uid = ?")
        .bind(uid)
        .first<{ n: number }>();

    // D1 binds at most 100 values a statement: these take more.
    expect(
      (await dav("PUT", `${path}daily.ics`, { body: series(150) })).status
    ).toBe(201);
    expect(await rows()).toEqual({ n: 151 });
    expect(
      (await dav("PUT", `${path}daily.ics`, { body: series(0) })).status
    ).toBe(204);
    expect(await rows()).toEqual({ n: 1 });
    expect(
      (await dav("PUT", `${path}daily.ics`, { body: series(150) })).status
    ).toBe(204);
    expect((await dav("DELETE", `${path}daily.ics`)).status).toBe(204);
    expect(await rows()).toEqual({ n: 0 });
  });

  it("keeps someone else's event without their guests, so the web app can't invite them", async () => {
    const path = await newCalendar("theirs");

    await dav("PUT", `${path}theirs.ics`, {
      body: vevent({
        uid: "theirs@elsewhere.example",
        title: "Their meeting",
        start: START + 72 * HOUR,
        extra: [
          "ORGANIZER:mailto:boss@elsewhere.example",
          `ATTENDEE:mailto:${guest}`,
        ],
      }),
    });

    expect(
      (await dav("GET", `${path}theirs.ics`)).text.replaceAll("\r\n ", "")
    ).not.toContain(guest);

    const [listed] = await occurrences(
      cookie,
      START + 71 * HOUR,
      START + 74 * HOUR
    );

    expect(listed?.title).toBe("Their meeting");
  });
});

describe("calendars apps make and delete", () => {
  it("lets each person name theirs as they like", async () => {
    const invited = await call<{ accessLink: { userId: string } }>(
      cookie,
      "/api/admin/invitations",
      { method: "POST", body: { name: "Lee", email: "lee@example.test" } }
    );

    const leeId = invited.body.accessLink.userId;

    await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
      .bind(leeId)
      .run();

    const login = await worker.fetch(`${ORIGIN}/api/auth/mock/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: leeId }),
    });

    await login.arrayBuffer();

    const lee = required(
      login.headers.get("set-cookie")?.split(";", 1)[0],
      "signing in sets a cookie"
    );

    const leeToken = (
      await mcpAccessToken(lee, {
        scope: "calendar.read calendar.write",
        resource: `${ORIGIN}/caldav`,
      })
    ).accessToken;

    // "work" is the admin's already; Lee's is another.
    const path = await newCalendar("work", leeId, leeToken);

    expect(
      (
        await dav("PUT", `${path}mine.ics`, {
          bearer: leeToken,
          body: vevent({
            uid: "lee@app.example",
            title: "Lee's",
            start: START,
          }),
        })
      ).status
    ).toBe(201);

    // A name the person has already is taken.
    expect(
      (
        await dav("MKCOL", `/caldav/calendars/${userId}/work/`, {
          body: `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop></d:set></d:mkcol>`,
        })
      ).status
    ).toBe(405);
  });

  it("tells the guests of what's to come when a calendar is deleted", async () => {
    const path = await newCalendar("trip");

    await dav("PUT", `${path}dinner.ics`, {
      body: withGuest("dinner@apple.example", "Team dinner", START + 24 * HOUR),
    });
    await eventually(
      async () => (await sent()).includes("Invitation: Team dinner"),
      "the guest is invited"
    );

    expect((await dav("DELETE", path)).status).toBe(204);
    expect((await dav("PROPFIND", path)).status).toBe(404);
    // Told by the minute job, a few at a time.
    await minuteJob(0);
    await eventually(
      async () => (await sent()).includes("Cancelled: Team dinner"),
      "the guest hears it's off"
    );
    expect((await dav("PROPFIND", path)).status).toBe(404);
  });
});
