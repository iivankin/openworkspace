import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import {
  mcpAccessToken,
  MCP_TEST_ORIGIN,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";
import { z } from "zod";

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

const MCP_PROTOCOL_VERSION = "2026-07-28";

let cookie = "";
let token = "";
let calendarId = "";

const toolAnswer = z.looseObject({
  result: z
    .looseObject({
      isError: z.boolean().optional(),
      structuredContent: z.unknown().optional(),
    })
    .optional(),
  error: z.looseObject({ message: z.string() }).optional(),
});

/** Calls one of the calendar's tools as an agent would. */
async function callTool(name: string, args: Record<string, string | boolean>) {
  const response = await worker.fetch(
    new Request(`${MCP_TEST_ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "mcp-method": "tools/call",
        "mcp-name": name,
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientInfo": {
              name: "openworkspace-test",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    })
  );

  expect(response.status).toBe(200);
  const answer = toolAnswer.parse(await response.json());

  expect(answer.error).toBeUndefined();
  expect(answer.result?.isError ?? false).toBe(false);

  return answer.result?.structuredContent;
}

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  ({ accessToken: token } = await mcpAccessToken(cookie, {
    scope: "calendar.read calendar.write",
  }));
});

describe("the calendar's tools", () => {
  it("change a named repeat alone when no scope is given", async () => {
    const monday = Date.UTC(2027, 4, 3, 9);
    const tuesday = monday + DAY;

    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      {
        method: "POST",
        body: {
          calendarId,
          title: "Sprint",
          start: monday,
          end: monday + HOUR,
          allDay: false,
          timeZone: "UTC",
          rrule: "FREQ=DAILY;COUNT=3",
        },
      }
    );

    const moved = await call(
      cookie,
      `/api/calendar/events/${created.body.event.eventId}`,
      {
        method: "PUT",
        body: {
          calendarId,
          title: "Sprint",
          start: tuesday + HOUR,
          end: tuesday + 2 * HOUR,
          allDay: false,
          timeZone: "UTC",
          scope: "this",
          occurrence: tuesday,
        },
      }
    );

    expect(moved.status).toBe(200);

    const week = () => occurrences(cookie, monday - HOUR, monday + 3 * DAY);
    const changed = required((await week())[1], "Tuesday");

    // The agent renames the event list_events gave it.
    await callTool("update_event", {
      eventId: changed.eventId,
      title: "Sprint review",
    });

    // A repeat named by its start, the same: Wednesday alone.
    await callTool("update_event", {
      eventId: created.body.event.eventId,
      occurrence: new Date(monday + 2 * DAY).toISOString(),
      title: "Sprint demo",
    });

    expect(
      (await week()).map(
        (item) => `${item.title} ${new Date(item.start).toISOString()}`
      )
    ).toEqual([
      "Sprint 2027-05-03T09:00:00.000Z",
      "Sprint review 2027-05-04T10:00:00.000Z",
      "Sprint demo 2027-05-05T09:00:00.000Z",
    ]);
  });

  it("change an all-day event's days, given as times with an offset", async () => {
    const day = Date.UTC(2027, 7, 2);

    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      {
        method: "POST",
        body: {
          calendarId,
          title: "Fair",
          start: day,
          end: day + DAY,
          allDay: true,
          timeZone: "UTC",
        },
      }
    );

    await callTool("update_event", {
      eventId: created.body.event.eventId,
      start: "2027-08-04T00:00:00+02:00",
      end: "2027-08-06T00:00:00+02:00",
    });
    expect(await occurrences(cookie, day, day + 7 * DAY)).toMatchObject([
      { title: "Fair", start: day + 2 * DAY, end: day + 4 * DAY },
    ]);
  });

  it("make a timed event all-day as the app does: no reminder the evening before, and the day stays free", async () => {
    const day = Date.UTC(2027, 7, 16);

    await callTool("create_event", {
      title: "Offsite",
      start: "2027-08-16T09:00:00Z",
      end: "2027-08-16T10:00:00Z",
    });

    const [made] = await occurrences(cookie, day, day + DAY);

    expect(made).toMatchObject({
      title: "Offsite",
      reminders: [10],
      busy: true,
    });

    await callTool("update_event", {
      eventId: made?.eventId ?? "",
      allDay: true,
    });
    expect(await occurrences(cookie, day, day + DAY)).toMatchObject([
      { title: "Offsite", allDay: true, reminders: [], busy: false },
    ]);
  });

  it("read a time without an offset in the person's zone, and move an event by its start alone", async () => {
    const zone = (timeZone: string) =>
      call(cookie, "/api/calendar/preferences", {
        method: "PUT",
        body: { timeZone },
      });

    expect((await zone("Asia/Tokyo")).status).toBe(200);

    const day = Date.UTC(2027, 9, 11);
    const there = () => occurrences(cookie, day, day + DAY);

    await callTool("create_event", {
      title: "Review",
      start: "2027-10-11T14:00:00",
      end: "2027-10-11T15:00:00",
    });

    // 14:00 in Tokyo is 05:00 UTC.
    const [made] = await there();

    expect(made).toMatchObject({
      start: day + 5 * HOUR,
      end: day + 6 * HOUR,
    });

    const { eventId } = required(made, "the event");

    await callTool("update_event", { eventId, start: "2027-10-11T18:00:00" });
    expect(await there()).toMatchObject([
      { start: day + 9 * HOUR, end: day + 10 * HOUR },
    ]);

    await callTool("update_event", { eventId, start: "2027-10-11T11:00:00" });
    expect(await there()).toMatchObject([
      { start: day + 2 * HOUR, end: day + 3 * HOUR },
    ]);

    expect((await zone("UTC")).status).toBe(200);
  });

  it("make an all-day event that ends on its own day a day long", async () => {
    const day = Date.UTC(2027, 10, 8);

    await callTool("create_event", {
      title: "Day off",
      start: "2027-11-08",
      end: "2027-11-08",
      allDay: true,
    });
    expect(await occurrences(cookie, day, day + DAY)).toMatchObject([
      { title: "Day off", start: day, end: day + DAY },
    ]);
  });

  it("list booking pages and cancel a guest's booking", async () => {
    const listed = z
      .object({
        handle: z.string().nullable(),
        types: z.array(z.object({ id: z.string(), slug: z.string() })),
      })
      .parse(await callTool("list_booking_types", {}));

    // The two starters the person was given, under the address their name made.
    expect(listed.handle).toBe("admin");
    expect(listed.types.map((type) => type.slug).toSorted()).toEqual([
      "15min",
      "30min",
    ]);

    const nineToFive = [{ start: "09:00", end: "17:00" }];

    const made = await call(cookie, "/api/calendar/booking-types", {
      method: "POST",
      body: {
        slug: "agent",
        title: "Agent",
        description: "",
        location: "",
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

    expect(made.status).toBe(201);

    const start = Math.floor(Date.now() / DAY) * DAY + 7 * DAY + 10 * HOUR;

    const booked = await worker.fetch(`${ORIGIN}/book/admin/agent`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": "198.51.100.40",
      },
      body: new URLSearchParams({
        slot: String(start),
        tz: "UTC",
        name: "Guest",
        email: "guest@example.org",
        notes: "",
        website: "",
      }).toString(),
      redirect: "manual",
    });

    expect(booked.status).toBe(303);
    await booked.arrayBuffer();

    const bookings = async () =>
      (
        await call<{ bookings: { id: string }[] }>(
          cookie,
          "/api/calendar/bookings"
        )
      ).body.bookings;

    const [booking] = await bookings();

    await callTool("cancel_booking", {
      bookingId: required(booking, "the booking").id,
    });

    expect(await bookings()).toEqual([]);
  });
});
