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

import type { BookingType } from "../../shared/api.ts";
import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  occurrences,
  ORIGIN,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";

// A week from today, at midnight UTC: within the horizon, past any notice.
const day = Math.floor(Date.now() / DAY) * DAY + 7 * DAY;
const at = (hours: number) => day + hours * HOUR;

const nineToFive = [{ start: "09:00", end: "17:00" }];

const typeInput = (slug: string, dailyCap: number | null) => ({
  slug,
  title: slug,
  description: "",
  location: "",
  duration: 30,
  interval: 30,
  bufferBefore: 0,
  bufferAfter: 0,
  notice: 0,
  horizon: 30,
  dailyCap,
  weekly: Array.from({ length: 7 }, () => nineToFive),
  overrides: {},
  timeZone: "UTC",
  calendarId,
  mailboxId: null,
  enabled: true,
});

let visitors = 0;

/** Books a time as a guest through the public form, each guest from their own address. */
function book(path: string, start: number, email: string) {
  visitors += 1;

  return worker.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "cf-connecting-ip": `198.51.100.${visitors}`,
    },
    body: new URLSearchParams({
      slot: String(start),
      tz: "UTC",
      name: "Guest",
      email,
      notes: "",
      website: "",
    }).toString(),
  });
}

/** A member who isn't an administrator, signed in; their id and cookie. */
async function member(name: string) {
  const userId = `usr_${crypto.randomUUID()}`;
  const now = new Date();

  await createDb(env.DB)
    .insert(users)
    .values({
      id: userId,
      name,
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

  return {
    userId,
    cookie: required(
      login.headers.get("set-cookie")?.split(";", 1)[0],
      "login sets a session cookie"
    ),
  };
}

const types = (as: string, zone = "UTC") =>
  call<{ handle: string | null; types: BookingType[] }>(
    as,
    `/api/calendar/booking-types?zone=${encodeURIComponent(zone)}`
  );

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  await call(cookie, "/api/calendar/preferences", {
    method: "PUT",
    body: { handle: "host" },
  });
});

describe("a booking", () => {
  it("is one of a day's capped few, however many guests ask at once", async () => {
    const created = await call(cookie, "/api/calendar/booking-types", {
      method: "POST",
      body: typeInput("capped", 1),
    });

    expect(created.status).toBe(201);

    // Different times of one day: only the cap stands between them.
    const answers = await Promise.all(
      [10, 12, 14].map((hour, index) =>
        book("/book/host/capped", at(hour), `racer${index}@example.net`)
      )
    );

    await Promise.all(answers.map((answer) => answer.arrayBuffer()));

    expect(answers.map((answer) => answer.status).sort()).toEqual([
      200, 200, 303,
    ]);

    // The losers left no event behind.
    const booked = (await occurrences(cookie, at(9), at(17))).filter(
      (occurrence) => occurrence.booking !== null
    );

    expect(booked).toHaveLength(1);
  });

  it("is forgotten a month after its meeting, its event kept", async () => {
    const { results } = await env.DB.prepare(
      "SELECT id, event_id FROM calendar_bookings"
    ).all<{ id: string; event_id: string }>();

    const booking = required(results[0], "a booking");

    await env.DB.prepare(
      "UPDATE calendar_bookings SET start_at = ?, end_at = ? WHERE id = ?"
    )
      .bind(Date.now() - 32 * DAY, Date.now() - 31 * DAY, booking.id)
      .run();

    await hooks.scheduled({ cron: "17 * * * *", scheduledTime: Date.now() });

    const left = await env.DB.prepare(
      "SELECT id FROM calendar_bookings WHERE id = ?"
    )
      .bind(booking.id)
      .first();

    expect(left).toBeNull();

    const event = await env.DB.prepare(
      "SELECT id FROM calendar_events WHERE id = ?"
    )
      .bind(booking.event_id)
      .first();

    expect(event).not.toBeNull();
  });
});

describe("booking pages opened the first time", () => {
  it("get an address from the name and two starters, off, once", async () => {
    const lee = await member("Zoë Lee");
    // Asked before the calendars set the person's zone: the device's.
    const first = await types(lee.cookie, "Europe/Berlin");

    expect(first.body.handle).toBe("zoe-lee");
    expect(
      first.body.types.map((type) => [
        type.slug,
        type.duration,
        type.enabled,
        type.timeZone,
      ])
    ).toEqual([
      ["15min", 15, false, "Europe/Berlin"],
      ["30min", 30, false, "Europe/Berlin"],
    ]);

    // Nothing is public while every page is off.
    const page = await worker.fetch(`${ORIGIN}/book/zoe-lee`);

    expect(page.status).toBe(404);
    await page.arrayBuffer();

    await Promise.all(
      first.body.types.map((type) =>
        call(lee.cookie, `/api/calendar/booking-types/${type.id}`, {
          method: "DELETE",
        })
      )
    );

    // Deleted, they stay deleted.
    expect((await types(lee.cookie)).body.types).toEqual([]);

    // Someone of the same name gets the next free address.
    expect((await types((await member("Zoe Lee")).cookie)).body.handle).toBe(
      "zoe-lee-2"
    );
  });
});

describe("Administration → Calendars", () => {
  it("is for those who may manage calendars", async () => {
    const outsider = await member("Mallory");

    const answers = await Promise.all([
      call(outsider.cookie, "/api/admin/calendars"),
      call(outsider.cookie, `/api/admin/calendars/${outsider.userId}`, {
        method: "DELETE",
      }),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([403, 403]);
  });

  it("changes someone's address and deletes their calendar data", async () => {
    const ada = await member("Ada");
    await types(ada.cookie);

    const adaCalendar = await defaultCalendar(ada.cookie);

    const made = await call(ada.cookie, "/api/calendar/booking-types", {
      method: "POST",
      body: { ...typeInput("talk", null), calendarId: adaCalendar },
    });

    expect(made.status).toBe(201);

    const renamed = await call(
      cookie,
      `/api/admin/calendars/${ada.userId}/handle`,
      { method: "PUT", body: { handle: "ada-l" } }
    );

    expect(renamed.status).toBe(200);
    const booked = await book("/book/ada-l/talk", at(11), "fan@example.net");

    expect(booked.status).toBe(303);
    await booked.arrayBuffer();

    const listed = await call<{
      people: { userId: string; handle: string; upcomingBookings: number }[];
    }>(cookie, "/api/admin/calendars");

    expect(
      listed.body.people.find((person) => person.userId === ada.userId)
    ).toMatchObject({ handle: "ada-l", upcomingBookings: 1 });

    const erased = await call<{ cancelled: number }>(
      cookie,
      `/api/admin/calendars/${ada.userId}`,
      { method: "DELETE" }
    );

    expect(erased.body).toMatchObject({ cancelled: 1 });

    const rows = await Promise.all(
      [
        "SELECT count(*) AS n FROM calendar_calendars WHERE owner_user_id = ?",
        "SELECT count(*) AS n FROM calendar_booking_types WHERE user_id = ?",
        "SELECT count(*) AS n FROM calendar_bookings WHERE host_user_id = ?",
        "SELECT count(*) AS n FROM calendar_preferences WHERE user_id = ?",
      ].map((query) =>
        env.DB.prepare(query).bind(ada.userId).first<{ n: number }>()
      )
    );

    expect(rows.map((row) => row?.n)).toEqual([0, 0, 0, 0]);

    const page = await worker.fetch(`${ORIGIN}/book/ada-l/talk`);

    expect(page.status).toBe(404);
    await page.arrayBuffer();
  });
});

describe("a calendar's .ics export", () => {
  it("has its events, and is its owner's alone", async () => {
    await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Board meeting",
        description: "",
        location: "",
        start: at(15),
        end: at(16),
        allDay: false,
        timeZone: "UTC",
      },
    });

    const file = await worker.fetch(
      `${ORIGIN}/api/calendar/calendars/${calendarId}/export`,
      { headers: { cookie } }
    );

    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toStartWith("text/calendar");
    expect(file.headers.get("content-disposition")).toStartWith("attachment");
    expect(await file.text()).toContain("SUMMARY:Board meeting");

    const other = await worker.fetch(
      `${ORIGIN}/api/calendar/calendars/${calendarId}/export`,
      { headers: { cookie: (await member("Eve")).cookie } }
    );

    expect(other.status).toBe(404);
    await other.arrayBuffer();
  });
});
