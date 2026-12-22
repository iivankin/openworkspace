import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import { useFreshWorkspace, worker } from "@open-workspace/core/testing";

import { davRequest, hrefs, propfind, stamp } from "../stack/caldav-helpers.ts";
import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  occurrences,
  ORIGIN,
  signIn,
} from "../stack/helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";

// A week from today, at midnight UTC: within a booking page's horizon.
const day = Math.floor(Date.now() / DAY) * DAY + 7 * DAY;
const at = (hours: number) => day + hours * HOUR;

const bookingType = (mailboxId: string | null) => ({
  slug: mailboxId === null ? "intro" : "mailed",
  title: "Intro call",
  description: "",
  location: "",
  duration: 30,
  interval: 30,
  bufferBefore: 0,
  bufferAfter: 0,
  notice: 0,
  horizon: 30,
  dailyCap: null,
  weekly: Array.from({ length: 7 }, () => [{ start: "09:00", end: "17:00" }]),
  overrides: {},
  timeZone: "UTC",
  calendarId,
  mailboxId,
  enabled: true,
});

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
});

describe("the calendar without mail", () => {
  it("keeps events, and has no address to invite guests from", async () => {
    const created = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Planning",
        start: at(10),
        end: at(11),
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(created.status).toBe(201);
    expect(
      (await occurrences(cookie, day, day + DAY)).map((item) => item.title)
    ).toEqual(["Planning"]);

    const senders = await call<{ senders: unknown[] }>(
      cookie,
      "/api/calendar/senders"
    );

    expect(senders.status).toBe(200);
    expect(senders.body.senders).toEqual([]);

    // Nor a choice about the appointments in messages there aren't.
    const { body } = await call<{ preferences: { mailEvents: unknown } }>(
      cookie,
      "/api/calendar/calendars"
    );

    expect(body.preferences.mailEvents).toBeNull();

    // Guests are invited by mail: without it, nobody can be.
    const invited = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Review",
        start: at(12),
        end: at(13),
        allDay: false,
        timeZone: "UTC",
        guests: [{ address: "grace@example.net" }],
      },
    });

    expect(invited.status).toBe(400);
  });

  it("takes bookings that email no one, and refuses a page that would", async () => {
    expect(
      (
        await call(cookie, "/api/calendar/preferences", {
          method: "PUT",
          body: { handle: "admin" },
        })
      ).status
    ).toBe(200);

    const mailed = await call(cookie, "/api/calendar/booking-types", {
      method: "POST",
      body: bookingType("mbx_nowhere"),
    });

    expect(mailed.status).toBe(403);

    const created = await call<{ type: { url: string | null } }>(
      cookie,
      "/api/calendar/booking-types",
      { method: "POST", body: bookingType(null) }
    );

    expect(created.status).toBe(201);

    const page = new URL(
      required(created.body.type.url, "the handle gives the type a page")
    ).pathname;

    const booked = await worker.fetch(`${ORIGIN}${page}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        slot: String(at(14)),
        tz: "UTC",
        name: "Grace Guest",
        email: "grace@example.net",
        notes: "",
        website: "",
      }).toString(),
      redirect: "manual",
    });

    expect(booked.status).toBe(303);
    await booked.arrayBuffer();

    expect(
      (await occurrences(cookie, day, day + DAY)).map((item) => item.title)
    ).toContain("Intro call with Grace Guest");

    // The guest's page doesn't speak of an email no one sent.
    const manage = await worker.fetch(
      new URL(
        required(booked.headers.get("location"), "it leads to the booking"),
        ORIGIN
      ).toString()
    );

    const html = await manage.text();

    expect(html).toContain("This meeting is scheduled");
    expect(html).not.toContain("We sent you an email");

    // The host moves it, its guest staying on it.
    const event = required(
      (await occurrences(cookie, day, day + DAY)).find((item) =>
        item.title.includes("Grace")
      ),
      "the booking's event"
    );

    const moved = await call(cookie, `/api/calendar/events/${event.eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: event.title,
        start: at(15),
        end: at(15.5),
        allDay: false,
        timeZone: "UTC",
        guests: [{ address: "grace@example.net" }],
        mailboxId: null,
      },
    });

    expect(moved.status).toBe(200);

    const { body } = await call<{ bookings: { start: number }[] }>(
      cookie,
      "/api/calendar/bookings"
    );

    expect(body.bookings.map((booking) => booking.start)).toEqual([at(15)]);

    // So does a calendar app, which sends the guest along with the new time.
    const made = await call<{ password: string }>(
      cookie,
      "/api/auth/app-passwords",
      { method: "POST", body: { name: "Phone", resources: ["/caldav"] } }
    );

    const authorization = `Basic ${Buffer.from(`admin@example.test:${made.body.password}`).toString("base64")}`;

    const principal = await davRequest("PROPFIND", "/caldav/", {
      authorization,
      headers: { depth: "0" },
      body: propfind("<d:current-user-principal/>"),
    });

    const userId = required(
      /principals\/([^/]+)\//u.exec(principal.text)?.[1],
      "the person's principal"
    );

    const listed = await davRequest(
      "PROPFIND",
      `/caldav/calendars/${userId}/${calendarId}/`,
      {
        authorization,
        headers: { depth: "1" },
        body: propfind("<d:getetag/>"),
      }
    );

    const files = await Promise.all(
      hrefs(listed.text)
        .slice(1)
        .map(async (path) => {
          const file = required(path, "each response has its href");

          return {
            path: file,
            // Long lines come folded.
            text: (
              await davRequest("GET", file, { authorization })
            ).text.replaceAll("\r\n ", ""),
          };
        })
    );

    const file = required(
      files.find(({ text }) => text.includes("Grace")),
      "the booking's file"
    );

    expect(file.text).toContain("grace@example.net");

    const put = await davRequest("PUT", file.path, {
      authorization,
      body: file.text
        .replace(/DTSTART[^\r\n]*/u, `DTSTART:${stamp(at(16))}`)
        .replace(/DTEND[^\r\n]*/u, `DTEND:${stamp(at(16.5))}`),
    });

    expect(put.status).toBe(204);

    const after = required(
      (await occurrences(cookie, day, day + DAY)).find((item) =>
        item.title.includes("Grace")
      ),
      "the booking's event"
    );

    expect(after.start).toBe(at(16));
    expect(after.attendees.map((guest) => guest.address)).toEqual([
      "grace@example.net",
    ]);
  });
});
