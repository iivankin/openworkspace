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
  vevent as appEvent,
} from "./caldav-helpers.ts";
import {
  call,
  defaultCalendar,
  eventually,
  HOUR,
  occurrences,
  ORIGIN,
  ownMailbox,
  sentSubjects,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

const RESOURCE = `${ORIGIN}/caldav`;

let cookie = "";
let token = "";
let userId = "";
let calendarId = "";
let mailbox = { mailboxId: "", address: "" };

const START = Date.UTC(2027, 4, 3, 9);

/** A request with the token (or `bearer`; null sends none). */
const dav = (
  method: string,
  path: string,
  init: {
    body?: string;
    headers?: Record<string, string>;
    bearer?: string | null;
  } = {}
) => {
  const bearer = init.bearer === undefined ? token : init.bearer;

  return davRequest(method, path, {
    ...init,
    authorization: bearer === null ? null : `Bearer ${bearer}`,
  });
};

/** An event file at START unless it says otherwise. */
const vevent = (input: {
  uid: string;
  title: string;
  start?: number;
  extra?: string[];
}) => appEvent({ ...input, start: input.start ?? START });

const calendarHref = () => `/caldav/calendars/${userId}/${calendarId}/`;

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  mailbox = await ownMailbox(cookie);
  token = (
    await mcpAccessToken(cookie, {
      scope: "calendar.read calendar.write",
      resource: RESOURCE,
    })
  ).accessToken;

  const user = await env.DB.prepare("SELECT id FROM users").first<{
    id: string;
  }>();

  userId = required(user, "the person signed up").id;
});

describe("CalDAV discovery", () => {
  it("leads from the well-known URI to the context path, on the workspace's address", async () => {
    const answer = await dav("PROPFIND", "/.well-known/caldav", {
      bearer: null,
    });

    expect(answer.status).toBe(301);
    expect(answer.headers.get("location")).toBe(`${ORIGIN}/caldav/`);
  });

  it("says what it supports without a token, and asks for one for anything else", async () => {
    const options = await dav("OPTIONS", "/caldav/", { bearer: null });

    expect(options.status).toBe(200);
    expect(options.headers.get("dav")).toContain("calendar-access");

    const unsigned = await dav("PROPFIND", "/caldav/", { bearer: null });

    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get("www-authenticate")).toContain(
      "resource_metadata="
    );

    const forged = await dav("PROPFIND", "/caldav/", { bearer: "nope" });

    expect(forged.status).toBe(401);
  });

  it("takes a token for the MCP endpoint, as an app that named no resource gets, and not one for mail", async () => {
    const mcp = (await mcpAccessToken(cookie, { scope: "calendar.read" }))
      .accessToken;

    expect((await dav("PROPFIND", "/caldav/", { bearer: mcp })).status).toBe(
      207
    );

    const jmap = (
      await mcpAccessToken(cookie, {
        scope: "mail.read",
        resource: `${ORIGIN}/jmap`,
      })
    ).accessToken;

    expect((await dav("PROPFIND", "/caldav/", { bearer: jmap })).status).toBe(
      401
    );

    // An MCP token without the calendar's scopes is the person's, but can't use it.
    const mail = (await mcpAccessToken(cookie, { scope: "mail.read" }))
      .accessToken;

    expect((await dav("PROPFIND", "/caldav/", { bearer: mail })).status).toBe(
      403
    );
  });

  it("finds the person, their calendars and each calendar's properties", async () => {
    const root = await dav("PROPFIND", "/caldav/", {
      headers: { depth: "0" },
      body: propfind("<d:current-user-principal/>"),
    });

    expect(root.status).toBe(207);
    expect(root.text).toContain(
      `<d:current-user-principal><d:href>/caldav/principals/${userId}/</d:href>`
    );

    const principal = await dav("PROPFIND", `/caldav/principals/${userId}/`, {
      headers: { depth: "0" },
      body: propfind(
        "<c:calendar-home-set/><c:calendar-user-address-set/><d:displayname/><d:quota-used-bytes/>"
      ),
    });

    expect(principal.text).toContain(
      `<c:calendar-home-set><d:href>/caldav/calendars/${userId}/</d:href>`
    );
    expect(principal.text).toContain(`mailto:${mailbox.address}`);
    // What it hasn't is said to be missing, not an error.
    expect(principal.text).toMatch(
      /<d:prop><d:quota-used-bytes\/><\/d:prop><d:status>HTTP\/1.1 404/u
    );

    const home = await dav("PROPFIND", `/caldav/calendars/${userId}/`, {
      headers: { depth: "1" },
      body: propfind(
        "<d:resourcetype/><d:displayname/><cs:getctag/><ic:calendar-color/><c:supported-calendar-component-set/><c:supported-calendar-component-sets/>"
      ),
    });

    expect(hrefs(home.text)).toEqual([
      `/caldav/calendars/${userId}/`,
      calendarHref(),
      `/caldav/calendars/${userId}/inbox/`,
      `/caldav/calendars/${userId}/outbox/`,
    ]);
    expect(home.text).toContain("<c:calendar/>");
    expect(home.text).toContain('<c:comp name="VEVENT"/>');
    // An iPhone that isn't told this tries to make a to-do list here.
    expect(home.text).toContain(
      '<c:supported-calendar-component-sets><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></c:supported-calendar-component-sets>'
    );
    expect(textOf(home.text, "ic:calendar-color")).toMatch(/^#[\dA-F]{6}FF$/u);
    expect(textOf(home.text, "cs:getctag")).toBeTruthy();
  });

  it("shows no one else's calendars", async () => {
    const other = await dav("PROPFIND", "/caldav/calendars/someone-else/", {
      headers: { depth: "1" },
      body: propfind("<d:displayname/>"),
    });

    expect(other.status).toBe(404);
  });
});

describe("CalDAV events", () => {
  const uid = "standup-1@apple.example";
  let etag = "";

  const ctag = async () =>
    textOf(
      (
        await dav("PROPFIND", calendarHref(), {
          headers: { depth: "0" },
          body: propfind("<cs:getctag/>"),
        })
      ).text,
      "cs:getctag"
    );

  it("adds an event an app puts, under the app's own name", async () => {
    const before = await ctag();

    const created = await dav("PUT", `${calendarHref()}ABC-123.ics`, {
      headers: { "if-none-match": "*" },
      body: vevent({
        uid,
        title: "Standup",
        extra: [
          "RRULE:FREQ=DAILY;COUNT=3",
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "TRIGGER:-PT15M",
          "END:VALARM",
        ],
      }),
    });

    expect(created.status).toBe(201);
    expect(await ctag()).not.toBe(before);

    const days = await occurrences(cookie, START - HOUR, START + 3 * 24 * HOUR);

    expect(days.map((occurrence) => occurrence.title)).toEqual([
      "Standup",
      "Standup",
      "Standup",
    ]);

    const read = await dav("GET", `${calendarHref()}ABC-123.ics`);

    expect(read.status).toBe(200);
    expect(read.text).toContain(`UID:${uid}`);
    expect(read.text).toContain("RRULE:FREQ=DAILY;COUNT=3");
    expect(read.text).toContain("TRIGGER:-PT15M");
    etag = required(read.headers.get("etag"), "GET gives an ETag");

    // Its UID under the default name isn't another copy.
    expect((await dav("GET", `${calendarHref()}${uid}.ics`)).status).toBe(404);
    expect(
      (
        await dav("PUT", `${calendarHref()}other.ics`, {
          body: vevent({ uid, title: "Copy" }),
        })
      ).text
    ).toContain("no-uid-conflict");
  });

  it("refuses a write over a version the app hasn't seen", async () => {
    const stale = await dav("PUT", `${calendarHref()}ABC-123.ics`, {
      headers: { "if-match": '"not-the-etag"' },
      body: vevent({ uid, title: "Standup (old)" }),
    });

    expect(stale.status).toBe(412);

    const created = await dav("PUT", `${calendarHref()}ABC-123.ics`, {
      headers: { "if-none-match": "*" },
      body: vevent({ uid, title: "Standup (again)" }),
    });

    expect(created.status).toBe(412);
  });

  it("changes an event, and its occurrences, when the app writes it back", async () => {
    // The second day moved an hour later, as Apple writes a changed occurrence.
    const updated = await dav("PUT", `${calendarHref()}ABC-123.ics`, {
      headers: { "if-match": etag },
      body: [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(START)}`,
        `DTEND:${stamp(START + HOUR)}`,
        "SUMMARY:Daily standup",
        "RRULE:FREQ=DAILY;COUNT=3",
        "END:VEVENT",
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `RECURRENCE-ID:${stamp(START + 24 * HOUR)}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(START + 25 * HOUR)}`,
        `DTEND:${stamp(START + 26 * HOUR)}`,
        "SUMMARY:Daily standup (late)",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });

    expect(updated.status).toBe(204);

    const days = await occurrences(cookie, START - HOUR, START + 3 * 24 * HOUR);

    expect(
      days.map((occurrence) => [occurrence.title, occurrence.start])
    ).toEqual([
      ["Daily standup", START],
      ["Daily standup (late)", START + 25 * HOUR],
      ["Daily standup", START + 48 * HOUR],
    ]);

    const read = await dav("GET", `${calendarHref()}ABC-123.ics`);

    expect(read.headers.get("etag")).not.toBe(etag);
    etag = required(read.headers.get("etag"), "GET gives an ETag");
  });

  it("answers a sync by its listed names, and by a time range", async () => {
    await dav("PUT", `${calendarHref()}later.ics`, {
      body: vevent({
        uid: "later-1@apple.example",
        title: "Later",
        start: START + 30 * 24 * HOUR,
      }),
    });

    const listing = await dav("PROPFIND", calendarHref(), {
      headers: { depth: "1" },
      body: propfind("<d:getetag/>"),
    });

    expect(hrefs(listing.text)).toEqual([
      calendarHref(),
      `${calendarHref()}later.ics`,
      `${calendarHref()}ABC-123.ics`,
    ]);
    expect(listing.text).toContain(
      `<d:getetag>${etag.replaceAll('"', "&quot;")}</d:getetag>`
    );

    const multiget = await dav("REPORT", calendarHref(), {
      headers: { depth: "1" },
      body: `<?xml version="1.0"?><c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><d:href>${calendarHref()}ABC-123.ics</d:href><d:href>${calendarHref()}gone.ics</d:href><d:href>${calendarHref()}later.ics</d:href></c:calendar-multiget>`,
    });

    expect(multiget.status).toBe(207);
    expect(hrefs(multiget.text)).toEqual([
      `${calendarHref()}ABC-123.ics`,
      `${calendarHref()}gone.ics`,
      `${calendarHref()}later.ics`,
    ]);
    expect(multiget.text).toContain("SUMMARY:Daily standup (late)");
    expect(multiget.text).toMatch(
      /gone\.ics<\/d:href><d:status>HTTP\/1.1 404/u
    );

    // More than any app asks at once is refused, not read a name at a time.
    const tooMany = await dav("REPORT", calendarHref(), {
      headers: { depth: "1" },
      body: `<?xml version="1.0"?><c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop>${Array.from(
        { length: 1001 },
        (_, index) => `<d:href>${calendarHref()}e${index}.ics</d:href>`
      ).join("")}</c:calendar-multiget>`,
    });

    expect(tooMany.status).toBe(403);

    const query = (start: number, end: number) =>
      dav("REPORT", calendarHref(), {
        headers: { depth: "1" },
        body: `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(start)}" end="${stamp(end)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
      });

    expect(
      hrefs((await query(START + 20 * 24 * HOUR, START + 40 * 24 * HOUR)).text)
    ).toEqual([`${calendarHref()}later.ics`]);
    expect(
      hrefs((await query(START + 47 * HOUR, START + 49 * HOUR)).text)
    ).toEqual([`${calendarHref()}ABC-123.ics`]);
  });

  it("removes an event the app deletes", async () => {
    const deleted = await dav("DELETE", `${calendarHref()}later.ics`);

    expect(deleted.status).toBe(204);
    expect(
      await occurrences(cookie, START + 29 * 24 * HOUR, START + 31 * 24 * HOUR)
    ).toEqual([]);
    expect((await dav("GET", `${calendarHref()}later.ics`)).status).toBe(404);
  });

  it("lets a read-only token read but not write", async () => {
    const reader = (
      await mcpAccessToken(cookie, {
        scope: "calendar.read",
        resource: RESOURCE,
      })
    ).accessToken;

    expect(
      (await dav("GET", `${calendarHref()}ABC-123.ics`, { bearer: reader }))
        .status
    ).toBe(200);

    const write = await dav("PUT", `${calendarHref()}new.ics`, {
      bearer: reader,
      body: vevent({ uid: "new-1@apple.example", title: "Nope" }),
    });

    expect(write.status).toBe(403);
    expect(
      (
        await dav("DELETE", `${calendarHref()}ABC-123.ics`, {
          bearer: reader,
        })
      ).status
    ).toBe(403);
  });
});

describe("CalDAV calendars", () => {
  it("makes a calendar, renames and recolors it, and deletes it", async () => {
    const path = `/caldav/calendars/${userId}/work-${crypto.randomUUID().slice(0, 8)}/`;

    // An extended MKCOL, as DAVx⁵ sends it: Cloudflare doesn't pass MKCALENDAR on.
    const mkcol = (body: string) =>
      dav("MKCOL", path, {
        body: `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ic="http://apple.com/ns/ical/"><d:set><d:prop>${body}</d:prop></d:set></d:mkcol>`,
      });

    expect(
      (await mkcol("<d:displayname>Files</d:displayname>")).text
    ).toContain("valid-resourcetype");

    const made = await mkcol(
      "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Work</d:displayname><ic:calendar-color>#3FA46AFF</ic:calendar-color>"
    );

    expect(made.status).toBe(201);
    expect(
      (
        await mkcol(
          "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"
        )
      ).text
    ).toContain("resource-must-be-null");

    const listed = async () =>
      (
        await call<{
          calendars: { id: string; name: string; color: string }[];
        }>(cookie, "/api/calendar/calendars?zone=UTC")
      ).body.calendars.map((calendar) => [calendar.name, calendar.color]);

    expect(await listed()).toContainEqual(["Work", "c3"]);

    const patched = await dav("PROPPATCH", path, {
      body: `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:ic="http://apple.com/ns/ical/"><d:set><d:prop><d:displayname>Office</d:displayname><ic:calendar-color>#E0533D</ic:calendar-color><d:getetag>x</d:getetag></d:prop></d:set></d:propertyupdate>`,
    });

    expect(patched.status).toBe(207);
    expect(patched.text).toMatch(
      /<d:getetag\/><\/d:prop><d:status>HTTP\/1.1 403/u
    );
    expect(await listed()).toContainEqual(["Office", "c7"]);

    expect((await dav("DELETE", path)).status).toBe(204);
    expect((await listed()).map(([name]) => name)).not.toContain("Office");
    // The default calendar stays.
    expect((await dav("DELETE", calendarHref())).status).toBe(403);
  });
});

describe("an invitation over CalDAV", () => {
  const organizer = "carol@partner.example";
  const uid = "offsite-1@partner.example";

  it("sends the person's new answer to the organizer", async () => {
    const domain = "partner.example";

    await hooks.email({
      from: organizer,
      to: mailbox.address,
      raw: [
        `Received: from mail.${domain} (192.0.2.10)`,
        `        by cloudflare-email.net (cloudflare) id ${crypto.randomUUID().slice(0, 12)}`,
        `        for <${mailbox.address}>; Mon, 01 Mar 2027 10:00:00 +0000`,
        `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}; spf=pass smtp.mailfrom=${organizer}`,
        `From: <${organizer}>`,
        `To: ${mailbox.address}`,
        "Subject: Invitation: Offsite",
        `Message-ID: <${crypto.randomUUID()}@${domain}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
        "",
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(START + 7 * 24 * HOUR)}`,
        `DTEND:${stamp(START + 7 * 24 * HOUR + HOUR)}`,
        "SUMMARY:Offsite",
        `ORGANIZER;CN=Carol:mailto:${organizer}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${mailbox.address}`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });

    const messageId = await eventually(async () => {
      const row = await env.DB.prepare(
        "SELECT message_id FROM calendar_invitations WHERE uid = ?"
      )
        .bind(uid)
        .first<{ message_id: string }>();

      return row?.message_id;
    }, "the invitation arrives");

    const accepted = await call(cookie, "/api/calendar/invitations/answer", {
      method: "POST",
      body: { mailboxId: mailbox.mailboxId, messageId, answer: "ACCEPTED" },
    });

    expect(accepted.status).toBe(200);

    const name = `${calendarHref()}${encodeURIComponent(uid)}.ics`;
    const read = await dav("GET", name);

    expect(read.status).toBe(200);

    // The app changes the person's PARTSTAT, and the title, which isn't theirs to change.
    const answered = read.text
      .split("\r\n")
      .map((line) =>
        line.includes(`mailto:${mailbox.address}`)
          ? line.replace(/PARTSTAT=[\w-]+/u, "PARTSTAT=DECLINED")
          : line.replace(/^SUMMARY:.*/u, "SUMMARY:Mine now")
      )
      .join("\r\n");

    const put = await dav("PUT", name, {
      headers: { "if-match": required(read.headers.get("etag"), "an ETag") },
      body: answered,
    });

    expect(put.status).toBe(204);
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Declined: Offsite"
    );

    const after = await occurrences(
      cookie,
      START + 7 * 24 * HOUR - HOUR,
      START + 7 * 24 * HOUR + 2 * HOUR
    );

    expect(after.map((event) => [event.title, event.answer])).toEqual([
      ["Offsite", "DECLINED"],
    ]);
  });

  it("sends the answer to one occurrence of a series as that occurrence's", async () => {
    const series = "sprint-1@partner.example";
    const first = START + 14 * 24 * HOUR;
    const second = first + 24 * HOUR;
    const domain = "partner.example";

    await hooks.email({
      from: organizer,
      to: mailbox.address,
      raw: [
        `Received: from mail.${domain} (192.0.2.10)`,
        `        by cloudflare-email.net (cloudflare) id ${crypto.randomUUID().slice(0, 12)}`,
        `        for <${mailbox.address}>; Mon, 01 Mar 2027 10:00:00 +0000`,
        `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}; spf=pass smtp.mailfrom=${organizer}`,
        `From: <${organizer}>`,
        `To: ${mailbox.address}`,
        "Subject: Invitation: Sprint",
        `Message-ID: <${crypto.randomUUID()}@${domain}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
        "",
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        `UID:${series}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(first)}`,
        `DTEND:${stamp(first + HOUR)}`,
        "RRULE:FREQ=DAILY;COUNT=3",
        "SUMMARY:Sprint",
        `ORGANIZER;CN=Carol:mailto:${organizer}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${mailbox.address}`,
        "END:VEVENT",
        "BEGIN:VEVENT",
        `UID:${series}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `RECURRENCE-ID:${stamp(second)}`,
        `DTSTART:${stamp(second + 2 * HOUR)}`,
        `DTEND:${stamp(second + 3 * HOUR)}`,
        "SUMMARY:Sprint (demo day)",
        `ORGANIZER;CN=Carol:mailto:${organizer}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${mailbox.address}`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });

    const messageId = await eventually(async () => {
      const row = await env.DB.prepare(
        "SELECT message_id FROM calendar_invitations WHERE uid = ?"
      )
        .bind(series)
        .first<{ message_id: string }>();

      return row?.message_id;
    }, "the invitation arrives");

    expect(
      (
        await call(cookie, "/api/calendar/invitations/answer", {
          method: "POST",
          body: { mailboxId: mailbox.mailboxId, messageId, answer: "ACCEPTED" },
        })
      ).status
    ).toBe(200);

    const name = `${calendarHref()}${encodeURIComponent(series)}.ics`;
    const read = await dav("GET", name);

    // The app declines the demo day only: the PARTSTAT after its RECURRENCE-ID.
    const lines = read.text.replaceAll("\r\n ", "").split("\r\n");

    const override = lines.findIndex((line) =>
      line.startsWith("RECURRENCE-ID")
    );

    expect(override).toBeGreaterThan(0);

    const answered = lines
      .map((line, index) =>
        index > override && line.includes(`mailto:${mailbox.address}`)
          ? line.replace(/PARTSTAT=[\w-]+/u, "PARTSTAT=DECLINED")
          : line
      )
      .join("\r\n");

    const put = await dav("PUT", name, {
      headers: { "if-match": required(read.headers.get("etag"), "an ETag") },
      body: answered,
    });

    expect(put.status).toBe(204);
    expect(await sentSubjects(cookie, mailbox.mailboxId)).toContain(
      "Declined: Sprint (demo day)"
    );

    const after = await occurrences(
      cookie,
      first - HOUR,
      first + 3 * 24 * HOUR
    );

    expect(after.map((event) => [event.title, event.answer])).toEqual([
      ["Sprint", "ACCEPTED"],
      ["Sprint (demo day)", "DECLINED"],
      ["Sprint", "ACCEPTED"],
    ]);
  });

  it("takes an app's answer to, or removal of, one occurrence the organizer didn't change", async () => {
    const series = "planning-1@partner.example";
    const first = START + 21 * 24 * HOUR;
    const day = 24 * HOUR;
    const domain = "partner.example";

    await hooks.email({
      from: organizer,
      to: mailbox.address,
      raw: [
        `Received: from mail.${domain} (192.0.2.10)`,
        `        by cloudflare-email.net (cloudflare) id ${crypto.randomUUID().slice(0, 12)}`,
        `        for <${mailbox.address}>; Mon, 01 Mar 2027 10:00:00 +0000`,
        `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}; spf=pass smtp.mailfrom=${organizer}`,
        `From: <${organizer}>`,
        `To: ${mailbox.address}`,
        "Subject: Invitation: Planning",
        `Message-ID: <${crypto.randomUUID()}@${domain}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
        "",
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        `UID:${series}`,
        `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
        `DTSTART:${stamp(first)}`,
        `DTEND:${stamp(first + HOUR)}`,
        "RRULE:FREQ=DAILY;COUNT=4",
        "SUMMARY:Planning",
        `ORGANIZER;CN=Carol:mailto:${organizer}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${mailbox.address}`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });

    const messageId = await eventually(async () => {
      const row = await env.DB.prepare(
        "SELECT message_id FROM calendar_invitations WHERE uid = ?"
      )
        .bind(series)
        .first<{ message_id: string }>();

      return row?.message_id;
    }, "the invitation arrives");

    expect(
      (
        await call(cookie, "/api/calendar/invitations/answer", {
          method: "POST",
          body: { mailboxId: mailbox.mailboxId, messageId, answer: "ACCEPTED" },
        })
      ).status
    ).toBe(200);

    const name = `${calendarHref()}${encodeURIComponent(series)}.ics`;
    const read = await dav("GET", name);
    const lines = read.text.replaceAll("\r\n ", "").split("\r\n");
    const begin = lines.indexOf("BEGIN:VEVENT");
    const end = lines.indexOf("END:VEVENT");
    const master = lines.slice(begin, end + 1);

    // As an app writes it: the third day excluded, the second declined alone.
    const changed = [
      ...master.flatMap((line) =>
        line.startsWith("RRULE")
          ? [line, `EXDATE:${stamp(first + 2 * day)}`]
          : [line]
      ),
      ...master.flatMap((line) =>
        line.startsWith("RRULE") ||
        line.startsWith("EXDATE") ||
        line.startsWith("DTSTART") ||
        line.startsWith("DTEND")
          ? []
          : line === "BEGIN:VEVENT"
            ? [
                line,
                `RECURRENCE-ID:${stamp(first + day)}`,
                `DTSTART:${stamp(first + day)}`,
                `DTEND:${stamp(first + day + HOUR)}`,
              ]
            : [
                line.includes(`mailto:${mailbox.address}`)
                  ? line.replace(/PARTSTAT=[\w-]+/u, "PARTSTAT=DECLINED")
                  : line,
              ]
      ),
    ];

    const body = [
      ...lines.slice(0, begin),
      ...changed,
      ...lines.slice(end + 1),
    ].join("\r\n");

    const put = await dav("PUT", name, {
      headers: { "if-match": required(read.headers.get("etag"), "an ETag") },
      body,
    });

    expect(put.status).toBe(204);

    const after = (
      await occurrences(cookie, first - HOUR, first + 4 * day)
    ).filter((event) => event.title === "Planning");

    expect(after.map((event) => [event.start, event.answer])).toEqual([
      [first, "ACCEPTED"],
      [first + day, "DECLINED"],
      [first + 3 * day, "ACCEPTED"],
    ]);

    // The organizer hears of both: two declines.
    expect(
      (await sentSubjects(cookie, mailbox.mailboxId)).filter(
        (subject) => subject === "Declined: Planning"
      )
    ).toHaveLength(2);
  });
});

describe("app passwords for CalDAV", () => {
  type Listed = {
    passwords: {
      id: string;
      name: string;
      resources: { path: string; name: string }[];
      createdAt: string;
      lastUsedAt: string | null;
    }[];
    resources: { path: string; name: string }[];
    username: string;
  };

  const basic = (user: string, password: string) =>
    `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

  const asApp = (authorization: string, path = "/caldav/") =>
    dav("PROPFIND", path, {
      bearer: null,
      headers: { authorization, depth: "0" },
      body: propfind("<d:current-user-principal/>"),
    });

  let id = "";
  let password = "";

  it("offers Basic beside Bearer, which Apple Calendar needs to send one", async () => {
    const answer = await dav("PROPFIND", "/caldav/", { bearer: null });

    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain(
      'Basic realm="OpenWorkspace"'
    );
    expect(answer.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("is made in Settings for CalDAV, and shown once", async () => {
    const listed = await call<Listed>(cookie, "/api/auth/app-passwords");

    expect(listed.body).toMatchObject({
      passwords: [],
      resources: [{ path: "/caldav", name: "Calendar (CalDAV)" }],
      username: "admin@example.test",
    });

    const refused = await call<{ error: { message: string } }>(
      cookie,
      "/api/auth/app-passwords",
      { method: "POST", body: { name: "Mail", resources: ["/jmap"] } }
    );

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe("App passwords don't work there");

    const created = await call<{ id: string; password: string }>(
      cookie,
      "/api/auth/app-passwords",
      {
        method: "POST",
        body: { name: "iPhone Calendar", resources: ["/caldav"] },
      }
    );

    expect(created.status).toBe(200);
    expect(created.body.password).toMatch(/^[a-z]{4}(?:-[a-z]{4}){3}$/u);
    ({ id, password } = created.body);

    const after = await call<Listed>(cookie, "/api/auth/app-passwords");

    expect(after.body.passwords).toEqual([
      {
        id,
        name: "iPhone Calendar",
        resources: [{ path: "/caldav", name: "Calendar (CalDAV)" }],
        createdAt: expect.any(String),
        lastUsedAt: null,
      },
    ]);
    expect(JSON.stringify(after.body)).not.toContain(password);
  });

  it("can't be listed or made with an OAuth token, only in the browser", async () => {
    const answer = await worker.fetch(`${ORIGIN}/api/auth/app-passwords`, {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(answer.status).toBe(401);
  });

  it("signs the app in with the person's address, however the password is typed", async () => {
    const answer = await asApp(basic("Admin@Example.test", password));

    expect(answer.status).toBe(207);
    expect(answer.text).toContain(`/caldav/principals/${userId}/`);
    expect(
      (await asApp(basic("admin@example.test", password.toUpperCase()))).status
    ).toBe(207);
    expect(
      (await asApp(basic("admin@example.test", password.replaceAll("-", ""))))
        .status
    ).toBe(207);

    // The app reads and writes, as the person may.
    const put = await dav("PUT", `${calendarHref()}from-iphone.ics`, {
      bearer: null,
      headers: { authorization: basic("admin@example.test", password) },
      body: vevent({ uid: "iphone-1@apple.example", title: "From the iPhone" }),
    });

    expect(put.status).toBe(201);

    const listed = await eventually(async () => {
      const { body } = await call<Listed>(cookie, "/api/auth/app-passwords");

      return body.passwords[0]?.lastUsedAt;
    }, "the password's use is noted");

    expect(Date.parse(listed)).not.toBeNaN();
  });

  it("goes on working in an app set up before the person's address changed", async () => {
    expect((await asApp(basic("old@example.test", password))).status).toBe(207);
  });

  it("refuses another password, and other places", async () => {
    expect(
      (await asApp(basic("admin@example.test", "abcd-efgh-ijkl-mnop"))).status
    ).toBe(401);
    expect((await asApp("Basic !!!")).status).toBe(401);

    // Mail's JMAP doesn't take app passwords, nor does the API.
    const jmap = await worker.fetch(`${ORIGIN}/jmap/session`, {
      headers: { authorization: basic("admin@example.test", password) },
    });

    expect(jmap.status).toBe(401);

    const api = await worker.fetch(`${ORIGIN}/api/calendar/calendars`, {
      headers: { authorization: basic("admin@example.test", password) },
    });

    expect(api.status).toBe(401);
  });

  it("comes in a profile an iPhone or Mac sets the account up from, by a link that ends once it's used", async () => {
    const made = () =>
      call<{ url: string }>(cookie, "/api/calendar/profile", {
        method: "POST",
      });

    const open = async (url: string) => {
      const response = await worker.fetch(`${ORIGIN}${new URL(url).pathname}`);

      return { response, text: await response.text() };
    };

    const first = await made();
    expect(first.status).toBe(200);
    const file = await open(first.body.url);

    expect(file.response.status).toBe(200);
    expect(file.response.headers.get("content-type")).toContain(
      "application/x-apple-aspen-config"
    );
    expect(file.response.headers.get("cache-control")).toContain("no-store");

    const value = (key: string) =>
      new RegExp(`<key>${key}</key><(?:string|integer)>([^<]*)<`, "u").exec(
        file.text
      )?.[1];

    expect(value("CalDAVHostName")).toBe(new URL(ORIGIN).hostname);
    expect(value("CalDAVUsername")).toBe("admin@example.test");
    const inFile = required(value("CalDAVPassword"), "the profile's password");
    // The address alone gives no password away.
    expect(first.body.url).not.toContain(inFile);

    // Safari may ask for the file more than once before the account signs in.
    expect((await open(first.body.url)).response.status).toBe(200);
    expect((await asApp(basic("admin@example.test", inFile))).status).toBe(207);

    await eventually(
      async () => (await open(first.body.url)).response.status === 410,
      "a used link ends"
    );

    // Revoking the password ends the link too.
    const second = await made();
    const listed = await call<Listed>(cookie, "/api/auth/app-passwords");

    const unused = required(
      listed.body.passwords.find(
        (item) =>
          item.name === "iPhone, iPad or Mac" && item.lastUsedAt === null
      ),
      "the second profile's password"
    );

    await call(cookie, `/api/auth/app-passwords/${unused.id}`, {
      method: "DELETE",
    });
    expect((await open(second.body.url)).response.status).toBe(410);

    // Nothing but a link the server made opens anything.
    expect(
      (await open(`${ORIGIN}/calendar-profile/${"A".repeat(80)}`)).response
        .status
    ).toBe(410);

    // An app signed in with OAuth can't make itself a password this way.
    const byApp = await worker.fetch(`${ORIGIN}/api/calendar/profile`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    expect([401, 403]).toContain(byApp.status);
  });

  it("ends when the person is disabled, as their subscription links do, and doesn't come back with them", async () => {
    const invited = await call<{ accessLink: { userId: string } }>(
      cookie,
      "/api/admin/invitations",
      { method: "POST", body: { name: "Dana", email: "dana@example.test" } }
    );

    expect(invited.status).toBe(201);
    const danaId = invited.body.accessLink.userId;

    await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
      .bind(danaId)
      .run();

    const login = await worker.fetch(`${ORIGIN}/api/auth/mock/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: danaId }),
    });

    await login.arrayBuffer();

    const danaCookie = required(
      login.headers.get("set-cookie")?.split(";", 1)[0],
      "signing in sets a cookie"
    );

    const made = await call<{ password: string }>(
      danaCookie,
      "/api/auth/app-passwords",
      { method: "POST", body: { name: "Mac", resources: ["/caldav"] } }
    );

    const dana = basic("dana@example.test", made.body.password);

    expect((await asApp(dana)).status).toBe(207);

    const feed = await call<{ url: string }>(
      danaCookie,
      `/api/calendar/calendars/${await defaultCalendar(danaCookie)}/feed`,
      { method: "POST" }
    );

    const readFeed = async () => {
      const response = await worker.fetch(
        `${ORIGIN}${new URL(feed.body.url).pathname}`
      );

      await response.arrayBuffer();

      return response.status;
    };

    expect(await readFeed()).toBe(200);

    // An administrator sees them, and can revoke one: a lost phone.
    const phone = await call<{ id: string; password: string }>(
      danaCookie,
      "/api/auth/app-passwords",
      { method: "POST", body: { name: "Phone", resources: ["/caldav"] } }
    );

    const seen = await call<{ passwords: { id: string; name: string }[] }>(
      cookie,
      `/api/admin/users/${danaId}/app-passwords`
    );

    // Made in the same second: in either order.
    expect(seen.body.passwords.map((item) => item.name).toSorted()).toEqual([
      "Mac",
      "Phone",
    ]);
    expect(
      (
        await call(
          cookie,
          `/api/admin/users/${danaId}/app-passwords/${phone.body.id}`,
          { method: "DELETE" }
        )
      ).status
    ).toBe(200);
    expect(
      (await asApp(basic("dana@example.test", phone.body.password))).status
    ).toBe(401);
    expect((await asApp(dana)).status).toBe(207);
    // Another person's password isn't found under Dana.
    expect(
      (
        await call(cookie, `/api/admin/users/${danaId}/app-passwords/${id}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(404);

    const disabled = await call(cookie, `/api/admin/users/${danaId}`, {
      method: "PATCH",
      body: { status: "disabled" },
    });

    expect(disabled.status).toBe(200);
    expect((await asApp(dana)).status).toBe(401);
    expect(await readFeed()).toBe(404);

    await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
      .bind(danaId)
      .run();

    expect((await asApp(dana)).status).toBe(401);
    expect(await readFeed()).toBe(404);
  });

  it("stops working once revoked", async () => {
    const revoked = await call(cookie, `/api/auth/app-passwords/${id}`, {
      method: "DELETE",
    });

    expect(revoked.status).toBe(200);
    expect((await asApp(basic("admin@example.test", password))).status).toBe(
      401
    );
    expect(
      (
        await call(cookie, `/api/auth/app-passwords/${id}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(404);
  });
});
