import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import {
  env,
  hooks,
  mcpAccessToken,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import {
  davRequest,
  hrefs,
  propfind,
  stamp,
  textOf,
  vevent,
} from "./caldav-helpers.ts";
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

const START = Date.UTC(2027, 5, 7, 9);

const dav = (
  method: string,
  path: string,
  init: { body?: string; headers?: Record<string, string> } = {}
) => davRequest(method, path, { ...init, authorization: `Bearer ${token}` });

/** A new calendar of the person's, as DAVx⁵ makes one; its path. */
async function newCalendar(name: string) {
  const path = `/caldav/calendars/${userId}/${name}-${crypto.randomUUID().slice(0, 8)}/`;

  const made = await dav("MKCOL", path, {
    body: `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${name}</d:displayname></d:prop></d:set></d:mkcol>`,
  });

  expect(made.status).toBe(201);

  return path;
}

const syncReport = (path: string, syncToken: string) =>
  dav("REPORT", path, {
    body: `<?xml version="1.0"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>${syncToken}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`,
  });

/** What a sync answer lists: each href with whether it's there (its ETag) or gone, and the new token. */
function synced(xml: string) {
  const responses = [...xml.matchAll(/<d:response>(.*?)<\/d:response>/gu)].map(
    (match) => {
      const body = match[1] ?? "";

      return [
        /<d:href>([^<]+)<\/d:href>/u.exec(body)?.[1] ?? "",
        body.includes("<d:getetag>") ? "changed" : "gone",
      ];
    }
  );

  return {
    responses,
    token: required(textOf(xml, "d:sync-token"), "a sync answer has a token"),
  };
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

describe("CalDAV sync (RFC 6578)", () => {
  let path = "";
  let calendarId = "";
  let token1 = "";

  it("offers sync-collection, and starts with every event and a token", async () => {
    path = await newCalendar("Sync");
    calendarId = required(
      (
        await call<{ calendars: { id: string; name: string }[] }>(
          cookie,
          "/api/calendar/calendars?zone=UTC"
        )
      ).body.calendars.find((item) => item.name === "Sync"),
      "the app's calendar is the web app's too"
    ).id;

    const props = await dav("PROPFIND", path, {
      headers: { depth: "0" },
      body: propfind("<d:supported-report-set/><d:sync-token/>"),
    });

    expect(props.text).toContain("<d:sync-collection/>");
    expect(textOf(props.text, "d:sync-token")).toStartWith("urn:");

    await dav("PUT", `${path}a.ics`, {
      body: vevent({ uid: "a@sync", title: "A", start: START }),
    });
    await dav("PUT", `${path}b.ics`, {
      body: vevent({ uid: "b@sync", title: "B", start: START + HOUR }),
    });

    const first = synced((await syncReport(path, "")).text);

    expect(first.responses.toSorted()).toEqual([
      [`${path}a.ics`, "changed"],
      [`${path}b.ics`, "changed"],
    ]);
    token1 = first.token;
    expect(synced((await syncReport(path, token1)).text).responses).toEqual([]);
  });

  it("lists what changed and what's gone since, however it changed", async () => {
    const before = textOf(
      (
        await dav("PROPFIND", path, {
          headers: { depth: "0" },
          body: propfind("<cs:getctag/>"),
        })
      ).text,
      "cs:getctag"
    );

    // Changed and deleted in the web app, not over CalDAV.
    const listed = await occurrences(cookie, START - HOUR, START + 3 * HOUR);

    const a = required(
      listed.find((item) => item.title === "A"),
      "A is there"
    );

    const b = required(
      listed.find((item) => item.title === "B"),
      "B is there"
    );

    const renamed = await call(cookie, `/api/calendar/events/${a.eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "A, renamed",
        start: START,
        end: START + HOUR,
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(renamed.status).toBe(200);
    expect(
      (
        await call(cookie, `/api/calendar/events/${b.eventId}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(200);

    const since = synced((await syncReport(path, token1)).text);

    expect(since.responses.toSorted()).toEqual([
      [`${path}a.ics`, "changed"],
      [`${path}b.ics`, "gone"],
    ]);
    expect(
      textOf(
        (
          await dav("PROPFIND", path, {
            headers: { depth: "0" },
            body: propfind("<cs:getctag/>"),
          })
        ).text,
        "cs:getctag"
      )
    ).not.toBe(before);

    // Other calendars' changes aren't this one's.
    await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId: (
          await call<{ calendars: { id: string; isDefault: boolean }[] }>(
            cookie,
            "/api/calendar/calendars?zone=UTC"
          )
        ).body.calendars.find((item) => item.isDefault)?.id,
        title: "Elsewhere",
        start: START,
        end: START + HOUR,
        allDay: false,
        timeZone: "UTC",
      },
    });
    expect(
      synced((await syncReport(path, since.token)).text).responses
    ).toEqual([]);
  });

  it("refuses a token it didn't give, or whose changes were pruned", async () => {
    expect((await syncReport(path, "urn:nope")).text).toContain(
      "valid-sync-token"
    );

    // A month on, the hourly job drops what came before the latest change.
    await env.DB.prepare("UPDATE calendar_changes SET at = 0").run();
    expect(
      (await hooks.scheduled({ cron: "17 * * * *", scheduledTime: Date.now() }))
        .background
    ).toEqual([]);

    const answer = await syncReport(path, token1);

    expect(answer.status).toBe(403);
    expect(answer.text).toContain("valid-sync-token");
    // Starting over works.
    expect(synced((await syncReport(path, "")).text).responses).toEqual([
      [`${path}a.ics`, "changed"],
    ]);
  });
});

describe("CalDAV scheduling (RFC 6638)", () => {
  const guest = "guest@partner.example";

  it("says it schedules, with an empty inbox and an outbox", async () => {
    const options = await davRequest("OPTIONS", "/caldav/", {
      authorization: null,
    });

    expect(options.headers.get("dav")).toContain("calendar-auto-schedule");

    const principal = await dav("PROPFIND", `/caldav/principals/${userId}/`, {
      headers: { depth: "0" },
      body: propfind(
        "<c:schedule-inbox-URL/><c:schedule-outbox-URL/><c:calendar-user-address-set/>"
      ),
    });

    expect(principal.text).toContain(
      `<c:schedule-inbox-URL><d:href>/caldav/calendars/${userId}/inbox/</d:href>`
    );
    expect(principal.text).toContain(
      `<c:schedule-outbox-URL><d:href>/caldav/calendars/${userId}/outbox/</d:href>`
    );
    expect(principal.text).toContain(`mailto:${mailbox.address}`);

    const home = await dav("PROPFIND", `/caldav/calendars/${userId}/`, {
      headers: { depth: "1" },
      body: propfind("<d:resourcetype/>"),
    });

    expect(home.text).toContain("<c:schedule-inbox/>");
    expect(home.text).toContain("<c:schedule-outbox/>");

    const inbox = await dav("REPORT", `/caldav/calendars/${userId}/inbox/`, {
      headers: { depth: "1" },
      body: `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>`,
    });

    expect(inbox.status).toBe(207);
    expect(hrefs(inbox.text)).toEqual([]);

    // Nor can a calendar take the inbox's name.
    expect(
      (await dav("MKCOL", `/caldav/calendars/${userId}/Inbox/`)).status
    ).toBe(403);
  });

  it("invites the guests of an event an app saves, tells them of changes, and of being taken off", async () => {
    const path = await newCalendar("Work");
    const name = `${path}review.ics`;

    const file = (input: {
      start: number;
      guests: string[];
      alarm?: boolean;
    }) =>
      vevent({
        uid: "review@apple.example",
        title: "Design review",
        start: input.start,
        extra: [
          `ORGANIZER;CN=Admin:mailto:${mailbox.address}`,
          `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${mailbox.address}`,
          ...input.guests.map(
            (address) =>
              `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${address}`
          ),
          ...(input.alarm
            ? ["BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT5M", "END:VALARM"]
            : []),
        ],
      });

    const created = await dav("PUT", name, {
      body: file({ start: START, guests: [guest] }),
    });

    expect(created.status).toBe(201);
    await eventually(
      async () =>
        (await sentSubjects(cookie, mailbox.mailboxId)).includes(
          "Invitation: Design review"
        ),
      "the guest is invited"
    );

    const etag = async () =>
      required((await dav("GET", name)).headers.get("etag"), "an ETag");

    // Only the person's reminder changed: nothing to tell.
    const sentBefore = (await sentSubjects(cookie, mailbox.mailboxId)).length;

    await dav("PUT", name, {
      headers: { "if-match": await etag() },
      body: file({ start: START, guests: [guest], alarm: true }),
    });
    expect((await sentSubjects(cookie, mailbox.mailboxId)).length).toBe(
      sentBefore
    );

    const moved = await dav("PUT", name, {
      headers: { "if-match": await etag() },
      body: file({ start: START + HOUR, guests: [guest] }),
    });

    expect(moved.status).toBe(204);
    await eventually(
      async () =>
        (await sentSubjects(cookie, mailbox.mailboxId)).includes(
          "Updated invitation: Design review"
        ),
      "the guest hears of the move"
    );
    expect((await dav("GET", name)).text).toMatch(/SEQUENCE:[1-9]/u);

    await dav("PUT", name, {
      headers: { "if-match": await etag() },
      body: file({ start: START + HOUR, guests: [] }),
    });
    await eventually(
      async () =>
        (await sentSubjects(cookie, mailbox.mailboxId)).includes(
          "Cancelled: Design review"
        ),
      "the guest hears they were taken off"
    );
  });

  it("leaves alone the guests the app invites itself, and someone else's event", async () => {
    const path = await newCalendar("Quiet");

    await dav("PUT", `${path}client.ics`, {
      body: vevent({
        uid: "client@apple.example",
        title: "Sent by the app",
        start: START,
        extra: [
          `ORGANIZER:mailto:${mailbox.address}`,
          `ATTENDEE;SCHEDULE-AGENT=CLIENT:mailto:${guest}`,
        ],
      }),
    });

    await dav("PUT", `${path}theirs.ics`, {
      body: vevent({
        uid: "theirs@elsewhere.example",
        title: "Their meeting",
        start: START,
        extra: [
          "ORGANIZER:mailto:boss@elsewhere.example",
          `ATTENDEE:mailto:${guest}`,
        ],
      }),
    });

    const subjects = await sentSubjects(cookie, mailbox.mailboxId);

    expect(subjects).not.toContain("Invitation: Sent by the app");
    expect(subjects).not.toContain("Invitation: Their meeting");
  });

  it("answers an invitation the app accepted from elsewhere, and keeps it as one", async () => {
    const path = await newCalendar("Invited");
    const name = `${path}offsite.ics`;

    const put = await dav("PUT", name, {
      body: vevent({
        uid: "offsite-2@partner.example",
        title: "Offsite two",
        start: START + 48 * HOUR,
        extra: [
          "ORGANIZER;CN=Carol:mailto:carol@partner.example",
          `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${mailbox.address}`,
          "ATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@partner.example",
        ],
      }),
    });

    expect(put.status).toBe(201);
    await eventually(
      async () =>
        (await sentSubjects(cookie, mailbox.mailboxId)).includes(
          "Accepted: Offsite two"
        ),
      "the organizer gets the answer"
    );

    const listed = await occurrences(
      cookie,
      START + 47 * HOUR,
      START + 50 * HOUR
    );

    expect(
      listed
        .filter((item) => item.title === "Offsite two")
        .map((item) => item.answer)
    ).toEqual(["ACCEPTED"]);
  });

  it("tells the outbox who's busy when, without what they're doing", async () => {
    // Lee, another member, has a private meeting.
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

    const leeCalendar = required(
      (
        await call<{ calendars: { id: string; isDefault: boolean }[] }>(
          lee,
          "/api/calendar/calendars?zone=UTC"
        )
      ).body.calendars.find((item) => item.isDefault),
      "Lee has a calendar"
    ).id;

    const day = Date.UTC(2027, 6, 1);

    for (const [title, start] of [
      ["Secret interview", day + 10 * HOUR],
      ["Right after", day + 11 * HOUR],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two events, in order
      const made = await call(lee, "/api/calendar/events", {
        method: "POST",
        body: {
          calendarId: leeCalendar,
          title,
          start,
          end: start + HOUR,
          allDay: false,
          timeZone: "UTC",
        },
      });

      expect(made.status).toBe(201);
    }

    const answer = await dav("POST", `/caldav/calendars/${userId}/outbox/`, {
      headers: { "content-type": "text/calendar; charset=utf-8" },
      body: [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REQUEST",
        "BEGIN:VFREEBUSY",
        "UID:fb-1",
        `DTSTAMP:${stamp(day)}`,
        `DTSTART:${stamp(day)}`,
        `DTEND:${stamp(day + 24 * HOUR)}`,
        `ORGANIZER:mailto:${mailbox.address}`,
        "ATTENDEE:mailto:lee@example.test",
        "ATTENDEE:mailto:stranger@elsewhere.example",
        "END:VFREEBUSY",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });

    expect(answer.status).toBe(200);
    expect(answer.text).toContain("<c:schedule-response");
    // Touching blocks come back as one.
    expect(answer.text).toContain(
      `FREEBUSY;FBTYPE=BUSY:${stamp(day + 10 * HOUR)}/${stamp(day + 12 * HOUR)}`
    );
    expect(answer.text).not.toContain("Secret interview");
    expect(answer.text).toMatch(
      /stranger@elsewhere\.example<\/d:href><\/c:recipient><c:request-status>3\.7/u
    );

    // Asking as someone else isn't allowed.
    const forged = await dav("POST", `/caldav/calendars/${userId}/outbox/`, {
      body: [
        "BEGIN:VCALENDAR",
        "METHOD:REQUEST",
        "BEGIN:VFREEBUSY",
        `DTSTART:${stamp(day)}`,
        `DTEND:${stamp(day + HOUR)}`,
        "ORGANIZER:mailto:lee@example.test",
        "ATTENDEE:mailto:lee@example.test",
        "END:VFREEBUSY",
        "END:VCALENDAR",
      ].join("\r\n"),
    });

    expect(forged.status).toBe(403);
  });
});
