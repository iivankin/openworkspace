import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import { env, useFreshWorkspace, worker } from "@open-workspace/core/testing";
import { z } from "zod";

import type { BookingType } from "../../shared/api.ts";
import {
  call,
  DAY,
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

let cookie = "";
let calendarId = "";
let page = "";

// A week from today, at midnight UTC: within the horizon, past any notice.
const day = Math.floor(Date.now() / DAY) * DAY + 7 * DAY;
const isoDay = new Date(day).toISOString().slice(0, 10);
const at = (hours: number) => day + hours * HOUR;

const nineToFive = [{ start: "09:00", end: "17:00" }];

/** The times the public page offers on the day, as hours ("10.5" for 10:30). */
async function offered() {
  const response = await worker.fetch(`${ORIGIN}${page}?date=${isoDay}&tz=UTC`);

  expect(response.status).toBe(200);
  const html = await response.text();

  return [...html.matchAll(/slot=(\d+)/gu)].flatMap((match) => {
    const start = Number(match[1]);

    return start >= day && start < day + DAY ? [(start - day) / HOUR] : [];
  });
}

let visitors = 0;

/** Books a time as a guest through the public form. */
function book(
  start: number,
  name = "Grace Guest",
  email = "grace@example.net"
) {
  const form = new URLSearchParams({
    slot: String(start),
    tz: "UTC",
    name,
    email,
    notes: "",
    website: "",
  });

  visitors += 1;

  return worker.fetch(`${ORIGIN}${page}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      // Each guest from their own address: the page allows ten a minute from one.
      "cf-connecting-ip": `198.51.100.${visitors}`,
    },
    body: form.toString(),
    redirect: "manual",
  });
}

type Booking = {
  id: string;
  start: number;
  eventId: string | null;
  guestEmail: string;
};

const bookings = async () =>
  (await call<{ bookings: Booking[] }>(cookie, "/api/calendar/bookings")).body
    .bookings;

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  expect(
    (
      await call(cookie, "/api/calendar/preferences", {
        method: "PUT",
        body: { handle: "admin" },
      })
    ).status
  ).toBe(200);

  const created = await call<{ type: { url: string | null } }>(
    cookie,
    "/api/calendar/booking-types",
    {
      method: "POST",
      body: {
        slug: "intro",
        title: "Intro call",
        description: "",
        location: "",
        duration: 30,
        interval: 30,
        bufferBefore: 0,
        bufferAfter: 15,
        notice: 0,
        horizon: 30,
        dailyCap: null,
        weekly: Array.from({ length: 7 }, () => nineToFive),
        overrides: {},
        timeZone: "UTC",
        calendarId,
        mailboxId: null,
        enabled: true,
      },
    }
  );

  expect(created.status).toBe(201);
  page = new URL(
    required(created.body.type.url, "the handle gives the type a page")
  ).pathname;
});

describe("booking pages", () => {
  it("offers the working hours, minus the host's busy time", async () => {
    expect(await offered()).toEqual([
      9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5, 16,
      16.5,
    ]);

    const busy = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Lunch",
        start: at(12),
        end: at(13),
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(busy.status).toBe(201);
    // Lunch, and the half hour before it, whose break after would run into it.
    expect(await offered()).toEqual([
      9, 9.5, 10, 10.5, 11, 13, 13.5, 14, 14.5, 15, 15.5, 16, 16.5,
    ]);
  });

  it("books a time once, however many guests ask for it at the same moment", async () => {
    const answers = await Promise.all([
      book(at(14), "First", "first@example.net"),
      book(at(14), "Second", "second@example.net"),
      book(at(14), "Third", "third@example.net"),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([
      200, 200, 303,
    ]);

    await Promise.all(answers.map((answer) => answer.arrayBuffer()));

    const booked = await bookings();
    expect(booked.map((booking) => booking.start)).toEqual([at(14)]);

    // On the host's calendar, as a booking. 13:30's break would run into it, and its own break keeps 14:30 closed.
    const event = (await occurrences(cookie, at(14), at(15))).find(
      (occurrence) => occurrence.booking !== null
    );

    expect(event?.eventId).toBe(
      required(booked[0], "one booking").eventId ?? ""
    );
    expect(await offered()).toEqual([
      9, 9.5, 10, 10.5, 11, 13, 15, 15.5, 16, 16.5,
    ]);
  });

  it("lets the guest cancel from the link they were given", async () => {
    const answer = await book(at(16), "Ada", "ada@example.net");

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const manage = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const cancelled = await worker.fetch(`${ORIGIN}${manage}/cancel`, {
      method: "POST",
      redirect: "manual",
    });

    expect(cancelled.status).toBeLessThan(400);
    await cancelled.arrayBuffer();

    // Only the earlier booking is left, and 16:00 is free again.
    expect((await bookings()).map((booking) => booking.start)).toEqual([
      at(14),
    ]);
    expect(await offered()).toContain(16);
  });

  it("tells a guest the host added when the one who booked cancels", async () => {
    const answer = await book(at(16), "Nia", "nia@example.net");

    expect(answer.status).toBe(303);

    const eventId = required(
      (await bookings()).find((item) => item.guestEmail === "nia@example.net")
        ?.eventId,
      "the booking has an event"
    );

    const { mailboxId } = await ownMailbox(cookie);

    const joined = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Call with Nia and Omar",
        start: at(16),
        end: at(16.5),
        allDay: false,
        timeZone: "UTC",
        mailboxId,
        guests: [
          { address: "nia@example.net" },
          { address: "omar@example.net" },
        ],
      },
    });

    expect(joined.status).toBe(200);

    const manage = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const cancelled = await worker.fetch(`${ORIGIN}${manage}/cancel`, {
      method: "POST",
      redirect: "manual",
    });

    expect(cancelled.status).toBeLessThan(400);
    await eventually(
      async () =>
        (await sentSubjects(cookie, mailboxId)).includes(
          "Cancelled: Call with Nia and Omar"
        ),
      "Omar hears of it"
    );
  });

  it("follows its event when the host moves it", async () => {
    const [booking] = await bookings();
    const eventId = required(booking?.eventId, "the booking has an event");

    const moved = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Intro call with First",
        start: at(10),
        end: at(10.5),
        allDay: false,
        timeZone: "UTC",
        // The type sends no mail, so the host picks where the update goes from.
        mailboxId: (await ownMailbox(cookie)).mailboxId,
      },
    });

    expect(moved.status).toBe(200);
    expect((await bookings()).map((item) => item.start)).toEqual([at(10)]);

    const open = await offered();

    expect(open).toContain(14);
    expect(open).not.toContain(10);
  });

  it("keeps a calendar a booking page puts bookings on", async () => {
    const side = await call<{ calendar: { id: string } }>(
      cookie,
      "/api/calendar/calendars",
      { method: "POST", body: { name: "Side", color: "c2" } }
    );

    const { body } = await call<{ types: BookingType[] }>(
      cookie,
      "/api/calendar/booking-types"
    );

    const {
      id,
      url: _url,
      ...input
    } = required(
      body.types.find((item) => item.slug === "intro"),
      "the type"
    );

    const put = (onto: string) =>
      call(cookie, `/api/calendar/booking-types/${id}`, {
        method: "PUT",
        body: { ...input, calendarId: onto },
      });

    expect((await put(side.body.calendar.id)).status).toBe(200);

    const refused = await call<{ error: { message: string } }>(
      cookie,
      `/api/calendar/calendars/${side.body.calendar.id}`,
      { method: "DELETE" }
    );

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain("Intro call");
    expect((await put(calendarId)).status).toBe(200);
    expect(
      (
        await call(cookie, `/api/calendar/calendars/${side.body.calendar.id}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(200);
  });

  it("is cancelled when the host deletes its event, and the time opens again", async () => {
    const [booking] = await bookings();
    const eventId = required(booking?.eventId, "the booking has an event");

    expect(
      (
        await call(cookie, `/api/calendar/events/${eventId}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(200);
    expect(await bookings()).toEqual([]);
    expect(await offered()).toContain(10);
  });

  it("is cancelled when the host marks its event cancelled", async () => {
    const answer = await book(at(11), "Kim", "kim@example.net");

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const [booking] = await bookings();
    const eventId = required(booking?.eventId, "the booking has an event");

    const cancelled = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Intro call with Kim",
        start: at(11),
        end: at(11.5),
        allDay: false,
        timeZone: "UTC",
        status: "cancelled",
      },
    });

    expect(cancelled.status).toBe(200);
    expect(await bookings()).toEqual([]);
    expect(await offered()).toContain(11);
  });

  it("stands when the host makes it repeat and one repeat goes, until all of it does", async () => {
    const start = at(14) + 2 * DAY;
    const answer = await book(start, "Rhea Repeat", "rhea@example.net");

    expect(answer.status).toBe(303);

    const ofRhea = async () =>
      (await bookings()).find(
        (booking) => booking.guestEmail === "rhea@example.net"
      );

    const eventId = required(
      (await ofRhea())?.eventId,
      "her booking has its event"
    );

    const repeating = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Weekly with Rhea",
        start,
        end: start + HOUR / 2,
        allDay: false,
        timeZone: "UTC",
        rrule: "FREQ=WEEKLY;COUNT=3",
      },
    });

    expect(repeating.status).toBe(200);

    const remove = (query: string) =>
      call(cookie, `/api/calendar/events/${eventId}?${query}`, {
        method: "DELETE",
      });

    expect(
      (await remove(`scope=this&occurrence=${start + 7 * DAY}`)).status
    ).toBe(200);
    expect(await ofRhea()).toBeDefined();
    expect(
      (await occurrences(cookie, day, day + 21 * DAY))
        .filter((occurrence) => occurrence.title === "Weekly with Rhea")
        .map((occurrence) => (occurrence.start - start) / DAY)
    ).toEqual([0, 14]);

    // One repeat an hour later has a row of its own: it goes with the rest.
    const later = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Weekly with Rhea",
        start: start + 14 * DAY + HOUR,
        end: start + 14 * DAY + 1.5 * HOUR,
        allDay: false,
        timeZone: "UTC",
        scope: "this",
        occurrence: start + 14 * DAY,
      },
    });

    expect(later.status).toBe(200);
    expect((await remove("scope=all")).status).toBe(200);
    expect(await ofRhea()).toBeUndefined();
    expect(
      (await occurrences(cookie, day, day + 21 * DAY)).filter(
        (occurrence) => occurrence.title === "Weekly with Rhea"
      )
    ).toEqual([]);
  });

  it("keeps the repeats the host gave it when the guest moves it", async () => {
    const start = day + 5 * DAY + 10 * HOUR;
    const answer = await book(start, "Ula", "ula@example.net");

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const manage = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const { eventId } = required(
      (await bookings()).find((item) => item.guestEmail === "ula@example.net"),
      "Ula's booking"
    );

    const repeating = await call(
      cookie,
      `/api/calendar/events/${eventId ?? ""}`,
      {
        method: "PUT",
        body: {
          calendarId,
          title: "Weekly with Ula",
          start,
          end: start + HOUR / 2,
          allDay: false,
          timeZone: "UTC",
          rrule: "FREQ=WEEKLY;COUNT=3",
        },
      }
    );

    expect(repeating.status).toBe(200);

    const moved = await worker.fetch(`${ORIGIN}${manage}/move`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        slot: String(start + 2 * HOUR),
      }).toString(),
      redirect: "manual",
    });

    expect(moved.status).toBe(303);
    await moved.arrayBuffer();
    expect(
      (await occurrences(cookie, start, start + 21 * DAY))
        .filter((item) => item.title === "Weekly with Ula")
        .map((item) => (item.start - start) / HOUR)
    ).toEqual([2, 2 + 7 * 24, 2 + 14 * 24]);
  });

  it("shows the guest the time the host gave it, and can't be moved once it began", async () => {
    const answer = await book(at(15), "Lee", "lee@example.net");

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const manage = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const [booking] = await bookings();
    const eventId = required(booking?.eventId, "the booking has an event");

    // The host gives it 45 minutes.
    const longer = await call(cookie, `/api/calendar/events/${eventId}`, {
      method: "PUT",
      body: {
        calendarId,
        title: "Intro call with Lee",
        start: at(15),
        end: at(15.75),
        allDay: false,
        timeZone: "UTC",
        mailboxId: (await ownMailbox(cookie)).mailboxId,
      },
    });

    expect(longer.status).toBe(200);

    const shown = await worker.fetch(`${ORIGIN}${manage}`);

    expect(await shown.text()).toContain("3:00pm – 3:45pm");

    // Moved by the guest, it keeps the time the host gave it.
    const movedEarlier = await worker.fetch(`${ORIGIN}${manage}/move`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ slot: String(at(9)) }).toString(),
      redirect: "manual",
    });

    expect(movedEarlier.status).toBe(303);
    await movedEarlier.arrayBuffer();
    expect(
      await env.DB.prepare(
        "SELECT start_at, end_at FROM calendar_bookings WHERE id = ?"
      )
        .bind(required(booking, "booking").id)
        .first()
    ).toEqual({ start_at: at(9), end_at: at(9.75) });

    // It began an hour ago.
    const began = Date.now() - HOUR;
    const { id } = required(booking, "booking");

    await env.DB.prepare(
      "UPDATE calendar_bookings SET start_at = ?, end_at = ? WHERE id = ?"
    )
      .bind(began, Date.now(), id)
      .run();

    const moved = await worker.fetch(`${ORIGIN}${manage}/move`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ slot: String(at(9)) }).toString(),
      redirect: "manual",
    });

    expect(await moved.text()).toContain("This booking has started already.");
    expect(
      await env.DB.prepare(
        "SELECT start_at, status FROM calendar_bookings WHERE id = ?"
      )
        .bind(id)
        .first()
    ).toEqual({ start_at: began, status: "confirmed" });
  });

  it("mails one address only a few times: bookings a day, moves a booking", async () => {
    const next = (hours: number) => day + DAY + hours * HOUR;

    // A line break in the name doesn't make it in: a name is one line.
    const first = await book(next(9), "Mo\r\nX-EVIL:1", "mo@example.net");

    expect(first.status).toBe(303);
    await first.arrayBuffer();
    expect(
      await env.DB.prepare(
        "SELECT guest_name FROM calendar_bookings WHERE guest_email = ?"
      )
        .bind("mo@example.net")
        .first()
    ).toEqual({ guest_name: "Mo X-EVIL:1" });

    for (const hours of [10, 11]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, as a person books
      const answer = await book(next(hours), "Mo", "mo@example.net");

      expect(answer.status).toBe(303);
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await answer.arrayBuffer();
    }

    const fourth = await book(next(13), "Mo", "mo@example.net");

    expect(await fourth.text()).toContain(
      "This address has booked several times today."
    );

    // Moves: five, then the host is asked.
    const manage = required(
      first.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const move = async (hours: number) => {
      const response = await worker.fetch(`${ORIGIN}${manage}/move`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ slot: String(next(hours)) }).toString(),
        redirect: "manual",
      });

      return { status: response.status, text: await response.text() };
    };

    for (const hours of [13, 14, 15, 13, 14]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one move after another
      expect((await move(hours)).status).toBe(303);
    }

    expect((await move(15)).text).toContain(
      "This booking was moved too many times."
    );
  });

  it("takes every time it offers next to another page's booking, whose breaks it keeps", async () => {
    const other = await call<{ type: { id: string; url: string | null } }>(
      cookie,
      "/api/calendar/booking-types",
      {
        method: "POST",
        body: {
          slug: "roomy",
          title: "Roomy",
          description: "",
          location: "",
          duration: 30,
          interval: 10,
          bufferBefore: 10,
          bufferAfter: 10,
          notice: 0,
          horizon: 30,
          dailyCap: null,
          weekly: Array.from({ length: 7 }, () => nineToFive),
          overrides: {},
          timeZone: "UTC",
          calendarId,
          mailboxId: null,
          enabled: true,
        },
      }
    );

    expect(other.status).toBe(201);

    const roomy = new URL(
      required(other.body.type.url, "the page has an address")
    ).pathname;

    const fifth = day + 4 * DAY;
    // On the first page, which keeps 15 minutes after: 10:00 to 10:30.
    const first = await book(fifth + 10 * HOUR, "Omar", "omar@example.net");
    expect(first.status).toBe(303);
    await first.arrayBuffer();

    const html = await (
      await worker.fetch(
        `${ORIGIN}${roomy}?date=${new Date(fifth).toISOString().slice(0, 10)}&tz=UTC`
      )
    ).text();

    const next = required(
      [...html.matchAll(/slot=(\d+)/gu)]
        .map((match) => Number(match[1]))
        .find((start) => start > fifth + 10 * HOUR && start < fifth + DAY),
      "a time after the booking"
    );

    // 10:30, its 15 minutes, and this page's 10 before.
    expect(new Date(next).toISOString().slice(11, 16)).toBe("11:00");
    visitors += 1;

    const second = await worker.fetch(`${ORIGIN}${roomy}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": `198.51.100.${visitors}`,
      },
      body: new URLSearchParams({
        slot: String(next),
        tz: "UTC",
        name: "Pia",
        email: "pia@example.net",
        notes: "",
        website: "",
      }).toString(),
      redirect: "manual",
    });

    expect(second.status).toBe(303);
    await second.arrayBuffer();
  });

  it("moves a longer booking only where all of it fits", async () => {
    const third = (hours: number) => day + 2 * DAY + hours * HOUR;
    const answer = await book(third(10), "Nia", "nia@example.net");

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const manage = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    ).split("?")[0];

    const { id, eventId } = required(
      (await bookings()).find((item) => item.guestEmail === "nia@example.net"),
      "Nia's booking"
    );

    // The host gives it an hour, and has something at 14:50.
    expect(
      (
        await call(cookie, `/api/calendar/events/${eventId ?? ""}`, {
          method: "PUT",
          body: {
            calendarId,
            title: "Intro call with Nia",
            start: third(10),
            end: third(11),
            allDay: false,
            timeZone: "UTC",
            mailboxId: (await ownMailbox(cookie)).mailboxId,
          },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await call(cookie, "/api/calendar/events", {
          method: "POST",
          body: {
            calendarId,
            title: "Dentist",
            start: third(14) + 50 * 60_000,
            end: third(15.5),
            allDay: false,
            timeZone: "UTC",
          },
        })
      ).status
    ).toBe(201);

    // 14:00 is open for half an hour, not for the hour it is.
    const moved = await worker.fetch(`${ORIGIN}${manage}/move`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ slot: String(third(14)) }).toString(),
      redirect: "manual",
    });

    expect(await moved.text()).toContain("This time was just taken.");
    expect(
      await env.DB.prepare(
        "SELECT start_at FROM calendar_bookings WHERE id = ?"
      )
        .bind(id)
        .first()
    ).toEqual({ start_at: third(10) });
  });

  it("shows the guest their booking in the zone they booked in", async () => {
    // 12:00 UTC is 9:00 PM in Tokyo.
    const start = day + 4 * DAY + 12 * HOUR;

    const answer = await worker.fetch(`${ORIGIN}${page}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": "198.51.100.200",
      },
      body: new URLSearchParams({
        slot: String(start),
        tz: "Asia/Tokyo",
        name: "Kenji",
        email: "kenji@example.net",
        notes: "",
        website: "",
      }).toString(),
      redirect: "manual",
    });

    expect(answer.status).toBe(303);
    await answer.arrayBuffer();

    const location = required(
      answer.headers.get("location"),
      "a booking redirects to its page"
    );

    const shown = await (await worker.fetch(`${ORIGIN}${location}`)).text();

    expect(shown).toContain("9:00pm – 9:30pm");
    expect(shown).not.toContain("12:00pm");
  });

  it("finds no page for a type that is turned off", async () => {
    const { body } = await call<{ types: BookingType[] }>(
      cookie,
      "/api/calendar/booking-types"
    );

    const {
      id,
      url: _url,
      ...input
    } = required(
      body.types.find((item) => item.slug === "intro"),
      "the type"
    );

    const save = async (change: Partial<typeof input>) =>
      (
        await call(cookie, `/api/calendar/booking-types/${id}`, {
          method: "PUT",
          body: { ...input, ...change },
        })
      ).status;

    // One that mails from an address the person lost can only be turned off.
    expect(await save({ mailboxId: "mbx_lost" })).toBe(403);
    expect(await save({ mailboxId: "mbx_lost", enabled: false })).toBe(200);
    expect(await save({ enabled: false })).toBe(200);

    const response = await worker.fetch(`${ORIGIN}${page}`);
    expect(response.status).toBe(404);
    await response.arrayBuffer();
  });

  it("isn't deleted while guests have times on it still to come", async () => {
    const { body } = await call<{ types: BookingType[] }>(
      cookie,
      "/api/calendar/booking-types"
    );

    const { id } = required(
      body.types.find((item) => item.slug === "intro"),
      "the type"
    );

    const remove = () =>
      call<{ error: { message: string } }>(
        cookie,
        `/api/calendar/booking-types/${id}`,
        { method: "DELETE" }
      );

    const coming = await bookings();
    expect(coming.length).toBeGreaterThan(0);

    const refused = await remove();
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain("Cancel or move them first");

    await Promise.all(
      coming.map(async (booking) =>
        expect(
          (
            await call(cookie, `/api/calendar/bookings/${booking.id}`, {
              method: "DELETE",
            })
          ).status
        ).toBe(200)
      )
    );

    expect((await remove()).status).toBe(200);
  });
});

describe("booking pages on a hostname of their own", () => {
  const host = "cal.example.test";
  const own = { "x-test-booking-hostname": host };

  beforeAll(async () => {
    const created = await call(cookie, "/api/calendar/booking-types", {
      method: "POST",
      body: {
        slug: "elsewhere",
        title: "Elsewhere",
        description: "",
        location: "https://meet.example/ada?a=1&b=2",
        duration: 30,
        interval: 30,
        bufferBefore: 0,
        bufferAfter: 0,
        notice: 0,
        horizon: 30,
        dailyCap: null,
        weekly: Array.from({ length: 7 }, () => nineToFive),
        overrides: {},
        timeZone: "UTC",
        calendarId,
        mailboxId: null,
        enabled: true,
      },
    });

    expect(created.status).toBe(201);
  });

  it("are served at its root, their links and mail pointing there", async () => {
    const types = await worker.fetch(`${ORIGIN}/api/calendar/booking-types`, {
      headers: { ...own, cookie },
    });

    const listed = z
      .object({
        base: z.string(),
        types: z.array(z.object({ slug: z.string(), url: z.string() })),
      })
      .parse(await types.json());

    expect(listed.base).toBe(`https://${host}`);
    expect(listed.types.find((type) => type.slug === "elsewhere")?.url).toBe(
      `https://${host}/admin/elsewhere`
    );

    const slots = await worker.fetch(
      `http://${host}/admin/elsewhere?date=${isoDay}&tz=UTC`,
      { headers: own }
    );

    expect(slots.status).toBe(200);
    const html = await slots.text();

    expect(html).toContain('href="/admin"');
    expect(html).not.toContain("/book/");

    visitors += 1;

    const booked = await worker.fetch(`http://${host}/admin/elsewhere`, {
      method: "POST",
      headers: {
        ...own,
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": `198.51.100.${visitors}`,
      },
      body: new URLSearchParams({
        slot: String(at(11)),
        tz: "UTC",
        name: "Hedy",
        email: "hedy@example.net",
        notes: "",
        website: "",
      }).toString(),
    });

    expect(booked.status).toBe(303);
    await booked.arrayBuffer();

    const manage = required(
      booked.headers.get("location"),
      "a booking redirects to its page"
    );

    expect(manage).toStartWith("/manage/");

    const shown = await worker.fetch(`http://${host}${manage}`, {
      headers: own,
    });

    expect(shown.status).toBe(200);
    const managed = await shown.text();

    expect(managed).toContain("This meeting is scheduled");
    // The call opens from the page: a guest may have no email of it.
    expect(managed).toContain('href="https://meet.example/ada?a=1&amp;b=2"');
  });

  it("are where /book on the workspace's hostname leads", async () => {
    const moved = await worker.fetch(
      `${ORIGIN}/book/admin/elsewhere?tz=UTC&clock=24`,
      { headers: own }
    );

    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(
      `https://${host}/admin/elsewhere?tz=UTC&clock=24`
    );
  });

  it("serve nothing of the workspace", async () => {
    const answers = await Promise.all(
      ["/", "/api/calendar/booking-types", "/api/health"].map(async (path) => {
        const response = await worker.fetch(`http://${host}${path}`, {
          headers: { ...own, cookie },
        });

        await response.arrayBuffer();

        return response.status;
      })
    );

    expect(answers).toEqual([404, 404, 404]);
  });
});
