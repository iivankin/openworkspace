import { describe, expect, it } from "bun:test";

import { useFreshWorkspace, worker } from "@open-workspace/core/testing";
import { Schema } from "effect";

import { CalendarStartup } from "../../shared/api.ts";
import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  member,
  ORIGIN,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

/** GET /api/bootstrap at `path`: the calendar's part of the app's first answer. */
async function startup(cookie: string, path: string) {
  const response = await worker.fetch(
    `${ORIGIN}/api/bootstrap?path=${encodeURIComponent(path)}`,
    { headers: { cookie } }
  );

  expect(response.status).toBe(200);

  const Body = Schema.Struct({
    modules: Schema.Struct({ calendar: CalendarStartup }),
  });

  const body = await response.json();

  return Schema.decodeUnknownSync(Body)(body).modules.calendar;
}

describe("the calendar's part of the app's first answer", () => {
  it("has the calendars and the events around today, for Home and the calendar alone", async () => {
    const cookie = await signIn();
    // The first list sets the zone from the device's.
    expect((await startup(cookie, "/calendar")).calendars).toBeNull();
    await call(cookie, "/api/calendar/calendars?zone=Europe/Belgrade");

    const calendarId = await defaultCalendar(cookie);
    const start = Math.floor(Date.now() / HOUR) * HOUR;

    const add = async (title: string, at: number) => {
      const created = await call(cookie, "/api/calendar/events", {
        method: "POST",
        body: {
          calendarId,
          title,
          start: at,
          end: at + HOUR,
          allDay: false,
          timeZone: "UTC",
        },
      });

      expect(created.status).toBe(201);
    };

    await add("Standup", start);
    await add("Next year", start + 365 * DAY);

    const opened = await Promise.all([
      startup(cookie, "/"),
      startup(cookie, "/calendar"),
    ]);

    for (const { calendars, events } of opened) {
      expect(calendars?.preferences.timeZone).toBe("Europe/Belgrade");
      expect(calendars?.calendars.map(({ id }) => id)).toEqual([calendarId]);
      expect(events?.occurrences.map(({ title }) => title)).toEqual([
        "Standup",
      ]);
      // A week either way of today, for whichever day the week starts on.
      expect(events?.from).toBeLessThanOrEqual(start - 7 * DAY);
      expect(events?.to).toBeGreaterThanOrEqual(start + 7 * DAY);
    }

    expect(await startup(cookie, "/mail")).toEqual({
      calendars: null,
      events: null,
    });
  });

  it("has only the person's own", async () => {
    const other = await member("Other");
    await call(other.cookie, "/api/calendar/calendars?zone=UTC");
    const { events } = await startup(other.cookie, "/");
    expect(events?.occurrences).toEqual([]);
  });
});
