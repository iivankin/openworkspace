import { beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { required } from "@open-workspace/core/shared";
import {
  env,
  hooks,
  mcpAccessToken,
  temporaryDirectory,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import { BACKUP_SCOPES } from "../../../create/import/backup-source.ts";
import { main } from "../../../create/import/cli.ts";
import type {
  TeamBookingType,
  TeamBookingTypeInput,
} from "../../shared/api.ts";
import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  occurrences,
  ORIGIN,
  ownMailbox,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";

const START = Date.UTC(2027, 3, 5, 15);

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);

  const created = await call(cookie, "/api/calendar/events", {
    method: "POST",
    body: {
      calendarId,
      title: "Design review",
      location: "Room 2",
      start: START,
      end: START + HOUR,
      allDay: false,
      timeZone: "UTC",
      rrule: "FREQ=WEEKLY;COUNT=4",
      guests: [{ address: "zoe@partner.example" }],
      mailboxId: (await ownMailbox(cookie)).mailboxId,
      notify: false,
      reminders: [10],
    },
  });

  expect(created.status).toBe(201);
});

const feed = async (path: string) => {
  const response = await worker.fetch(`${ORIGIN}${path}`);

  return {
    status: response.status,
    type: response.headers.get("content-type"),
    text: await response.text(),
  };
};

/** The same as the signed-in person. */
const feedAs = async (path: string) => {
  const response = await worker.fetch(`${ORIGIN}${path}`, {
    headers: { cookie },
  });

  return { status: response.status, text: await response.text() };
};

describe("a subscription link", () => {
  it("serves the calendar's events without the people in them", async () => {
    const started = await call<{ url: string }>(
      cookie,
      `/api/calendar/calendars/${calendarId}/feed`,
      { method: "POST" }
    );

    expect(started.status).toBe(200);
    const path = new URL(started.body.url).pathname;
    const served = await feed(path);

    expect(served.status).toBe(200);
    expect(served.type).toContain("text/calendar");
    expect(served.text).toContain("SUMMARY:Design review");
    expect(served.text).toContain("RRULE:FREQ=WEEKLY;COUNT=4");
    expect(served.text).not.toContain("zoe@partner.example");
    expect(served.text).not.toContain("ATTENDEE");

    // A new link ends the old one; turning it off ends both.
    const again = await call<{ url: string }>(
      cookie,
      `/api/calendar/calendars/${calendarId}/feed`,
      { method: "POST" }
    );

    expect((await feed(path)).status).toBe(404);
    const second = new URL(again.body.url).pathname;
    expect((await feed(second)).status).toBe(200);

    expect(
      (
        await call(cookie, `/api/calendar/calendars/${calendarId}/feed`, {
          method: "DELETE",
        })
      ).status
    ).toBe(200);
    expect((await feed(second)).status).toBe(404);
  });
});

describe("exporting a calendar", () => {
  it("keeps its events' reminders and guests", async () => {
    const { status, text } = await feedAs(
      `/api/calendar/calendars/${calendarId}/export`
    );

    expect(status).toBe(200);
    expect(text).toContain("SUMMARY:Design review");
    expect(text).toContain("TRIGGER:-PT10M");
    expect(text.replaceAll("\r\n ", "")).toContain("zoe@partner.example");
  });
});

describe("importing a file", () => {
  it("reads times in no zone where the person is", async () => {
    const zone = (timeZone: string) =>
      call(cookie, "/api/calendar/preferences", {
        method: "PUT",
        body: { timeZone },
      });

    expect((await zone("Europe/Berlin")).status).toBe(200);

    const imported = await call(
      cookie,
      `/api/calendar/calendars/${calendarId}/import`,
      {
        method: "POST",
        body: {
          ics: [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//School//EN",
            "BEGIN:VEVENT",
            "UID:lesson@school.example",
            "DTSTAMP:20270101T000000Z",
            "DTSTART:20270322T090000",
            "DTEND:20270322T100000",
            "RRULE:FREQ=WEEKLY;COUNT=2",
            "SUMMARY:Lesson",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
          ].join("\r\n"),
        },
      }
    );

    expect(imported.body).toMatchObject({ added: 1, skipped: [] });

    // 9:00 in Berlin each week, also after the clocks change on 28 March.
    const first = Date.UTC(2027, 2, 22, 8);

    expect(
      (await occurrences(cookie, first - DAY, first + 8 * DAY)).map((item) => [
        item.title,
        item.start,
        item.end,
      ])
    ).toEqual([
      ["Lesson", first, first + HOUR],
      ["Lesson", first + 7 * DAY - HOUR, first + 7 * DAY],
    ]);
    expect((await zone("UTC")).status).toBe(200);
  });

  const file = (summary: string) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Elsewhere//EN",
      "BEGIN:VEVENT",
      "UID:holiday-1@elsewhere.example",
      "DTSTAMP:20270101T000000Z",
      "DTSTART;VALUE=DATE:20270412",
      "DTEND;VALUE=DATE:20270413",
      `SUMMARY:${summary}`,
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:broken@elsewhere.example",
      "SUMMARY:No start",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:sabbatical@elsewhere.example",
      "DTSTAMP:20270101T000000Z",
      "DTSTART;VALUE=DATE:20270101",
      "DTEND;VALUE=DATE:20290101",
      "SUMMARY:Sabbatical",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");

  it("leaves an event with guests alone, as changing it here would tell them nothing", async () => {
    const { uid } = required(
      await env.DB.prepare(
        "SELECT uid FROM calendar_events WHERE title = 'Design review'"
      ).first<{ uid: string }>(),
      "the event with a guest"
    );

    const imported = await call<{
      updated: number;
      skipped: { title: string; reason: string }[];
    }>(cookie, `/api/calendar/calendars/${calendarId}/import`, {
      method: "POST",
      body: {
        ics: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Elsewhere//EN",
          "BEGIN:VEVENT",
          `UID:${uid}`,
          "DTSTAMP:20270101T000000Z",
          "DTSTART:20270405T170000Z",
          "DTEND:20270405T180000Z",
          "SUMMARY:Design review, moved",
          "END:VEVENT",
          "END:VCALENDAR",
          "",
        ].join("\r\n"),
      },
    });

    expect(imported.body.updated).toBe(0);
    expect(imported.body.skipped).toEqual([
      {
        title: "Design review, moved",
        reason: "It has guests: change it on your calendar, so they're told",
      },
    ]);
  });

  it("adds its events once, updates them when brought again, and says what it skipped", async () => {
    const first = await call<{
      added: number;
      updated: number;
      skipped: { title: string; reason: string }[];
    }>(cookie, `/api/calendar/calendars/${calendarId}/import`, {
      method: "POST",
      body: { ics: file("Spring holiday") },
    });

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ added: 1, updated: 0 });
    expect(first.body.skipped.map((skipped) => skipped.title)).toEqual([
      "No start",
      "Sabbatical",
    ]);
    // Checked as the app checks an event.
    expect(first.body.skipped[1]?.reason).toBe(
      "An event can last at most a year"
    );

    const again = await call(
      cookie,
      `/api/calendar/calendars/${calendarId}/import`,
      {
        method: "POST",
        body: { ics: file("Spring break") },
      }
    );

    expect(again.body).toMatchObject({ added: 0, updated: 1 });

    const day = Date.UTC(2027, 3, 12);

    const found = (await occurrences(cookie, day, day + DAY)).filter(
      (occurrence) => occurrence.start === day
    );

    expect(found.map((occurrence) => occurrence.title)).toEqual([
      "Spring break",
    ]);
  });
});

/** The person's calendars, as they have them. */
const listed = async () =>
  (
    await call<{
      calendars: { id: string; name: string; color: string; hidden: boolean }[];
    }>(cookie, "/api/calendar/calendars")
  ).body.calendars;

describe("the daily backup", () => {
  it("puts back a deleted calendar and its events, and only once", async () => {
    const extra = await call<{ calendar: { id: string } }>(
      cookie,
      "/api/calendar/calendars",
      {
        method: "POST",
        body: { name: "Team", color: "c3" },
      }
    );

    expect(extra.status).toBe(201);
    const teamId = extra.body.calendar.id;
    expect(
      (
        await call(cookie, "/api/calendar/events", {
          method: "POST",
          body: {
            calendarId: teamId,
            title: "Offsite",
            start: START + DAY,
            end: START + DAY + HOUR,
            allDay: false,
            timeZone: "UTC",
          },
        })
      ).status
    ).toBe(201);

    // A team's calendar, hidden by the administrator.
    const team = await call<{ teamId: string }>(cookie, "/api/admin/teams", {
      method: "POST",
      body: {
        name: "Product",
        slug: "product",
        description: null,
        everyone: true,
        members: [],
      },
    });

    const teamPath = `/api/admin/calendars/teams/${team.body.teamId}`;
    await call(cookie, teamPath, { method: "PUT", body: { color: "c7" } });

    const shared = required(
      (await listed()).find((item) => item.name === "Product"),
      "the team's calendar"
    );

    expect(
      (
        await call(cookie, "/api/calendar/events", {
          method: "POST",
          body: {
            calendarId: shared.id,
            title: "Kickoff",
            start: START + DAY,
            end: START + DAY + HOUR,
            allDay: false,
            timeZone: "UTC",
          },
        })
      ).status
    ).toBe(201);

    const show = (hidden: boolean) =>
      call(cookie, `/api/calendar/calendars/${shared.id}`, {
        method: "PATCH",
        body: { hidden },
      });

    await show(true);

    // A booking link, which guests' manage links hang on.
    expect(
      (await call<{ handle: string }>(cookie, "/api/calendar/booking-types"))
        .body.handle
    ).toBe("admin");

    // The team's pages: one a picked host takes, one everyone does.
    const pagesPath = `${teamPath}/booking-types`;

    const teamPages = () =>
      call<{ types: TeamBookingType[]; people: { id: string }[] }>(
        cookie,
        pagesPath
      );

    const host = required((await teamPages()).body.people[0], "a host").id;

    const page: TeamBookingTypeInput = {
      slug: "demo",
      title: "Demo",
      description: "",
      location: "",
      duration: 30,
      interval: 30,
      bufferBefore: 0,
      bufferAfter: 0,
      notice: 0,
      horizon: 30,
      dailyCap: null,
      weekly: Array.from({ length: 7 }, () => []),
      overrides: {},
      timeZone: "UTC",
      mailboxId: null,
      hosting: "any",
      hostIds: [host],
      enabled: true,
    };

    await Promise.all(
      [page, { ...page, slug: "together", hosting: "all", hostIds: null }].map(
        (body) => call(cookie, pagesPath, { method: "POST", body })
      )
    );
    const pages = (await teamPages()).body.types;
    expect(pages).toHaveLength(2);

    const run = await hooks.fetchAndWait(
      new Request(`${ORIGIN}/api/admin/backups/run`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN },
      })
    );

    expect(run.status).toBe(202);
    await run.arrayBuffer();
    await hooks.scheduled({ scheduledTime: Date.now() });

    const status = await call<{
      latest: { id: string; status: string; errors: string[] } | null;
    }>(cookie, "/api/admin/backups");

    expect(status.body.latest).toMatchObject({
      status: "completed",
      errors: [],
    });
    const snapshot = required(status.body.latest, "a snapshot").id;

    // Copy the bucket as rclone would.
    const dir = temporaryDirectory("ow-calendar-backup-");
    const { objects } = await env.BACKUP_STORAGE.list({ prefix: "backups/" });

    for (const object of objects) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of small objects
      const stored = await env.BACKUP_STORAGE.get(object.key);
      const body = required(stored, object.key);

      const path = join(dir, object.key);
      mkdirSync(dirname(path), { recursive: true });
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      writeFileSync(path, await body.bytes());
    }

    expect(objects.some((object) => object.key.includes("/calendar/"))).toBe(
      true
    );

    // A bad day: the team's pages are gone, its calendar off, and on again empty.
    await Promise.all(
      pages.map(({ id }) =>
        call(cookie, `${pagesPath}/${id}`, { method: "DELETE" })
      )
    );
    expect((await teamPages()).body.types).toEqual([]);
    await call(cookie, teamPath, { method: "DELETE" });
    await call(cookie, teamPath, { method: "PUT", body: {} });

    // The Team calendar goes too, with its event.
    expect(
      (
        await call(cookie, `/api/calendar/calendars/${teamId}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(200);
    expect(
      (await occurrences(cookie, START + DAY, START + DAY + HOUR)).map(
        (occurrence) => occurrence.title
      )
    ).toEqual([]);

    // Preferences as a calendar opened afresh makes them: no link yet.
    await env.DB.prepare(
      "UPDATE calendar_preferences SET booking_secret = NULL"
    ).run();
    await env.DB.prepare("DELETE FROM calendar_booking_handles").run();

    const { accessToken } = await mcpAccessToken(cookie, {
      scope: BACKUP_SCOPES.join(" "),
    });

    const restore = async () => {
      const log: string[] = [];

      const code = await main(
        [
          "backup",
          join(dir, "backups", snapshot),
          "--workspace",
          ORIGIN,
          "--token",
          accessToken,
          "--state-dir",
          join(dir, `state-${crypto.randomUUID()}`),
        ],
        {
          fetch: (input: string, init?: RequestInit) =>
            worker.fetch(new Request(input, init)),
          credentialsPath: null,
          log: (line) => log.push(line),
          progress: () => {},
        }
      );

      expect(code, log.join("\n")).toBe(0);

      return log.join("\n");
    };

    await restore();

    const titles = async () =>
      (await occurrences(cookie, START - HOUR, START + 2 * DAY))
        .map((occurrence) => occurrence.title)
        .sort();

    expect(await titles()).toEqual(["Design review", "Offsite"]);
    expect(
      (
        await env.DB.prepare(
          "SELECT handle FROM calendar_booking_handles ORDER BY handle"
        ).all()
      ).results
    ).toEqual([{ handle: "admin" }, { handle: "product" }]);
    expect((await teamPages()).body.types).toEqual(pages);

    expect(
      (await listed()).map(({ name, color, hidden }) => [name, color, hidden])
    ).toEqual([
      ["Calendar", "c1", false],
      ["Team", "c3", false],
      ["Product", "c7", true],
    ]);

    await show(false);
    expect(await titles()).toEqual(["Design review", "Kickoff", "Offsite"]);

    // Again: nothing doubles.
    await restore();
    await show(false);
    expect(await titles()).toEqual(["Design review", "Kickoff", "Offsite"]);
  });
});
