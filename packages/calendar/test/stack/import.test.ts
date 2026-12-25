import { beforeAll, describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { required } from "@open-workspace/core/shared";
import {
  env,
  mcpAccessToken,
  temporaryDirectory,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import { main } from "../../../create/import/cli.ts";
import { CALENDAR_IMPORT_SCOPES } from "../../../create/import/protocol.ts";
import {
  call,
  DAY,
  HOUR,
  member,
  occurrences,
  ORIGIN,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

/** The `import calendar` CLI against the stack, with Google's and Microsoft's answers canned. */

/** A file for the command to read, for as long as its test. */
function written(name: string, text: string) {
  const path = join(temporaryDirectory("ow-calendar-import-"), name);
  writeFileSync(path, text);

  return path;
}

let cookie = "";
let accessToken = "";
let ada: Awaited<ReturnType<typeof member>>;

beforeAll(async () => {
  cookie = await signIn();
  ada = await member("Ada Moss");
  ({ accessToken } = await mcpAccessToken(cookie, {
    scope: CALENDAR_IMPORT_SCOPES.join(" "),
  }));
});

type Provider = (url: URL, init: RequestInit) => object | number;

/** Runs the command; its exit code and what it said. */
async function run(
  args: string[],
  { token = accessToken, provider }: { token?: string; provider?: Provider }
) {
  const log: string[] = [];

  const code = await main(
    ["calendar", ...args, "--workspace", ORIGIN, "--token", token],
    {
      fetch: (input, init) => {
        const url = new URL(input);

        if (url.origin === ORIGIN) {
          return worker.fetch(new Request(input, init));
        }

        const answer = provider?.(url, init ?? {}) ?? 500;

        return Promise.resolve(
          Number.isInteger(answer)
            ? Response.json({}, { status: Number(answer) })
            : Response.json(answer)
        );
      },
      credentialsPath: null,
      log: (line) => log.push(line),
      progress: () => {},
    }
  );

  return { code, log };
}

const calendarsOf = async (who: string) =>
  (
    await call<{
      calendars: { id: string; name: string; isDefault: boolean }[];
    }>(who, "/api/calendar/calendars")
  ).body.calendars;

/** Someone's occurrences between two times: the calendar's name, the title and the start. */
const shown = async (who: string, from: number, to: number) => {
  const names = new Map(
    (await calendarsOf(who)).map(({ id, name }) => [id, name])
  );

  return (await occurrences(who, from, to)).map((item) => [
    names.get(item.calendarId),
    item.title,
    new Date(item.start).toISOString(),
  ]);
};

const event = (uid: string, title: string, changed: string) => [
  "BEGIN:VEVENT",
  `UID:${uid}`,
  "DTSTART:20270405T090000Z",
  "DTEND:20270405T100000Z",
  `SUMMARY:${title}`,
  `LAST-MODIFIED:${changed}`,
  "ATTENDEE:mailto:guest@partner.example",
  "END:VEVENT",
];

const file = (name: string, ...events: string[][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `X-WR-CALNAME:${name}`,
    ...events.flat(),
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const APRIL = Date.UTC(2027, 3, 5);

describe("from files", () => {
  const workCalendar = file(
    "Work",
    event("review", "Review", "20260101T000000Z"),
    event("budget", "Budget", "20260101T000000Z")
  );

  it("brings each calendar once, keeping what changed here since", async () => {
    const takeout = written(
      "main.ics",
      file(
        "admin@example.test",
        event("dentist", "Dentist", "20260101T000000Z")
      )
    );

    const work = written("work.ics", workCalendar);

    const first = await run([takeout, work], {});

    expect(first.log).toEqual([
      "Your calendar: 2 calendars, 3 events; 3 added, 0 updated, 0 unchanged",
    ]);
    expect(first.code).toBe(0);
    expect(await shown(cookie, APRIL, APRIL + DAY)).toEqual(
      expect.arrayContaining([
        ["Calendar", "Dentist", "2027-04-05T09:00:00.000Z"],
        ["Work", "Review", "2027-04-05T09:00:00.000Z"],
        ["Work", "Budget", "2027-04-05T09:00:00.000Z"],
      ])
    );

    const review = required(
      (await occurrences(cookie, APRIL, APRIL + DAY)).find(
        ({ title }) => title === "Review"
      ),
      "the review is there"
    );

    // Moved here; the budget changes there afterwards.
    const moved = await call(cookie, `/api/calendar/events/${review.eventId}`, {
      method: "PUT",
      body: {
        calendarId: review.calendarId,
        title: "Review",
        start: APRIL + 15 * HOUR,
        end: APRIL + 16 * HOUR,
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(moved.status).toBe(200);
    writeFileSync(
      work,
      file(
        "Work",
        event("review", "Review", "20260101T000000Z"),
        event("budget", "Budget, final", "20990101T000000Z")
      )
    );

    expect((await run([work], {})).log).toEqual([
      "Your calendar: 1 calendar, 2 events; 0 added, 1 updated, 1 unchanged",
    ]);
    expect(await shown(cookie, APRIL, APRIL + DAY)).toEqual(
      expect.arrayContaining([
        ["Work", "Review", "2027-04-05T15:00:00.000Z"],
        ["Work", "Budget, final", "2027-04-05T09:00:00.000Z"],
      ])
    );
  });

  it("brings one into a colleague's calendar, for those who manage calendars only", async () => {
    const work = written("work.ics", workCalendar);
    const args = [work, "--into", ada.email, "--calendar", "Old work"];
    const brought = await run(args, {});

    expect(brought.log).toEqual([
      `${ada.email}: 1 calendar, 2 events; 2 added, 0 updated, 0 unchanged`,
    ]);
    expect(
      (await calendarsOf(ada.cookie)).map(({ name }) => name).toSorted()
    ).toEqual(["Calendar", "Old work"]);

    const theirs = await mcpAccessToken(ada.cookie, {
      scope: "calendar.write offline_access",
    });

    const refused = await run([work, "--into", "admin@example.test"], {
      token: theirs.accessToken,
    });

    expect(refused.code).toBe(1);
    expect(refused.log[0]).toBe(
      "admin@example.test: failed. You do not have permission to manage this"
    );
    expect((await run([work], { token: theirs.accessToken })).code).toBe(0);
  });
});

const at = (dateTime: string, timeZone = "America/New_York") => ({
  dateTime,
  timeZone,
});

describe("from a whole Google Workspace", () => {
  it("brings what each person owns, and leaves out who isn't here", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"]
    );

    const key = Buffer.from(
      await crypto.subtle.exportKey("pkcs8", pair.privateKey)
    ).toString("base64");

    const credentials = written(
      "key.json",
      JSON.stringify({
        type: "service_account",
        client_email: "import@project.iam.gserviceaccount.com",
        private_key: `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----\n`,
      })
    );

    const provider: Provider = (url, init) => {
      if (url.pathname === "/token") {
        // The token names whom the service account acts as.
        const assertion = new URLSearchParams(String(init.body)).get(
          "assertion"
        );

        const claims: { sub: string } = JSON.parse(
          Buffer.from(assertion?.split(".")[1] ?? "", "base64url").toString()
        );

        return { access_token: claims.sub };
      }

      if (url.pathname.endsWith("/users")) {
        return {
          users: [
            { primaryEmail: ada.email },
            { primaryEmail: "former@example.test", suspended: true },
            { primaryEmail: "elsewhere@example.test" },
          ],
        };
      }

      const who =
        new Headers(init.headers).get("authorization")?.slice(7) ?? "";

      if (url.pathname.endsWith("/calendarList")) {
        return {
          items: [
            {
              id: who,
              summary: who,
              primary: true,
              accessRole: "owner",
              defaultReminders: [{ method: "popup", minutes: 30 }],
            },
            {
              id: "side",
              summary: "Side project",
              accessRole: "owner",
              dataOwner: who,
            },
            {
              id: "shared",
              summary: "Launch",
              accessRole: "owner",
              dataOwner: "boss@example.test",
            },
            { id: "holidays", summary: "Holidays", accessRole: "reader" },
          ],
        };
      }

      if (url.pathname.includes("/calendars/side/")) {
        return {
          items: [
            {
              id: "trip",
              iCalUID: "trip@google.com",
              summary: "Trip",
              start: { date: "2027-11-02" },
              end: { date: "2027-11-04" },
              updated: "2026-01-01T00:00:00Z",
            },
          ],
        };
      }

      return {
        items: [
          {
            id: "standup",
            iCalUID: "standup@google.com",
            summary: "Standup",
            // Google writes the calendar's offset, here Berlin's, by the event's zone.
            start: at("2027-11-01T14:00:00+01:00"),
            end: at("2027-11-01T14:15:00+01:00"),
            recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"],
            reminders: { useDefault: true },
            updated: "2026-01-01T00:00:00Z",
          },
          {
            id: "standup_2",
            status: "cancelled",
            recurringEventId: "standup",
            originalStartTime: at("2027-11-08T15:00:00+01:00"),
          },
          {
            id: "standup_3",
            iCalUID: "standup@google.com",
            recurringEventId: "standup",
            originalStartTime: at("2027-11-15T15:00:00+01:00"),
            summary: "Standup, late",
            start: at("2027-11-15T18:00:00+01:00"),
            end: at("2027-11-15T18:15:00+01:00"),
            updated: "2026-01-01T00:00:00Z",
          },
          {
            id: "party",
            iCalUID: "party@google.com",
            summary: "Declined party",
            start: at("2027-11-03T18:00:00+01:00"),
            end: at("2027-11-03T19:00:00+01:00"),
            attendees: [{ self: true, responseStatus: "declined" }],
          },
          {
            id: "home",
            iCalUID: "home@google.com",
            eventType: "workingLocation",
            summary: "Home",
            start: { date: "2027-11-05" },
            end: { date: "2027-11-06" },
          },
        ],
      };
    };

    const args = [
      "--google-credentials",
      credentials,
      "--admin",
      "root@example.test",
    ];

    const dry = await run([...args, "--dry-run"], { provider });

    expect(dry.log.toSorted()).toEqual(
      [
        `${ada.email}: 2 calendars, 3 events`,
        "elsewhere@example.test: 2 calendars, 3 events",
      ].toSorted()
    );

    const { code, log } = await run(args, { provider });

    expect(log.toSorted()).toEqual(
      [
        `${ada.email}: 2 calendars, 3 events; 3 added, 0 updated, 0 unchanged`,
        "elsewhere@example.test: skipped. elsewhere@example.test isn't in the workspace",
      ].toSorted()
    );
    expect(code).toBe(0);

    const NOVEMBER = Date.UTC(2027, 10, 1);

    expect(
      (await shown(ada.cookie, NOVEMBER, NOVEMBER + 28 * DAY)).toSorted()
    ).toEqual(
      [
        // 9:00 in New York, whose clocks go back on 7 November.
        ["Calendar", "Standup", "2027-11-01T13:00:00.000Z"],
        ["Calendar", "Standup, late", "2027-11-15T17:00:00.000Z"],
        ["Calendar", "Standup", "2027-11-22T14:00:00.000Z"],
        ["Side project", "Trip", "2027-11-02T00:00:00.000Z"],
      ].toSorted()
    );

    const [standup] = await occurrences(
      ada.cookie,
      NOVEMBER + 13 * HOUR,
      NOVEMBER + 14 * HOUR
    );

    expect(standup?.reminders).toEqual([30]);

    // No one was asked to anything.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM calendar_events WHERE title LIKE 'Standup%' AND attendees <> '[]'"
      ).first("count")
    ).toBe(0);
  });
});

describe("from a whole Microsoft 365", () => {
  it("brings series with their own zone, changes and cancellations", async () => {
    const plain = {
      iCalUId: "040000008200E001",
      isAllDay: false,
      lastModifiedDateTime: "2026-01-01T00:00:00Z",
      originalStartTimeZone: "W. Europe Standard Time",
      isReminderOn: true,
      reminderMinutesBeforeStart: 15,
    };

    const review = {
      ...plain,
      id: "review",
      type: "seriesMaster",
      subject: "Weekly review",
    };

    const zones: (string | null)[] = [];

    const provider: Provider = (url, init) => {
      if (url.host === "login.microsoftonline.com") {
        return { access_token: "app" };
      }

      if (url.pathname.endsWith("/users")) {
        const user = {
          userType: "Member",
          accountEnabled: true,
          userPrincipalName: "",
        };

        return {
          value: [
            { ...user, id: "ada", mail: ada.email },
            { ...user, id: "room", mail: "admin@example.test" },
            { ...user, id: "guest", mail: "guest@x.test", userType: "Guest" },
          ],
        };
      }

      if (url.pathname.includes("/users/room/")) return 404;

      if (url.pathname.endsWith("/calendars")) {
        return {
          value: [
            { id: "main", name: "Calendar", isDefaultCalendar: true },
            {
              id: "birthdays",
              name: "Birthdays",
              canEdit: false,
              owner: { address: ada.email },
            },
          ],
        };
      }

      if (url.pathname.endsWith("/events/review")) {
        zones.push(new Headers(init.headers).get("prefer"));

        return {
          ...review,
          start: { dateTime: "2027-10-25T09:00:00.0000000" },
          end: { dateTime: "2027-10-25T10:00:00.0000000" },
          recurrence: {
            pattern: {
              type: "weekly",
              interval: 1,
              daysOfWeek: ["monday"],
              firstDayOfWeek: "monday",
            },
            range: { type: "endDate", endDate: "2027-11-15" },
          },
          cancelledOccurrences: ["OID.review=.2027-11-08"],
          exceptionOccurrences: [
            {
              ...plain,
              id: "review-2",
              type: "exception",
              subject: "Review with Zoe",
              originalStart: "2027-11-01T08:00:00Z",
              start: { dateTime: "2027-11-02T09:00:00.0000000" },
              end: { dateTime: "2027-11-02T10:00:00.0000000" },
            },
          ],
        };
      }

      return {
        value: [
          {
            ...review,
            start: { dateTime: "2027-10-25T07:00:00.0000000" },
            end: { dateTime: "2027-10-25T08:00:00.0000000" },
          },
          {
            ...plain,
            id: "leave",
            iCalUId: "040000008200E002",
            type: "singleInstance",
            subject: "Leave",
            isAllDay: true,
            isReminderOn: false,
            start: { dateTime: "2027-10-26T00:00:00.0000000" },
            end: { dateTime: "2027-10-27T00:00:00.0000000" },
          },
        ],
      };
    };

    process.env.MICROSOFT_CLIENT_SECRET = "secret";

    const { code, log } = await run(
      [
        "--tenant",
        "0b1c2d3e-4f50-4162-8394-a5b6c7d8e9f0",
        "--client-id",
        "import",
      ],
      { provider }
    );

    delete process.env.MICROSOFT_CLIENT_SECRET;

    expect(log.toSorted()).toEqual(
      [
        `${ada.email}: 1 calendar, 3 events; 3 added, 0 updated, 0 unchanged`,
        "admin@example.test: skipped. They have no Exchange mailbox",
      ].toSorted()
    );
    expect(code).toBe(0);

    // Asked for in the series' own zone.
    expect(zones).toEqual([
      'outlook.body-content-type="text", outlook.timezone="W. Europe Standard Time"',
    ]);

    const OCTOBER = Date.UTC(2027, 9, 25);

    const found = (await shown(ada.cookie, OCTOBER, OCTOBER + 35 * DAY)).filter(
      ([, title]) => /review|leave/iu.test(title ?? "")
    );

    expect(found.toSorted()).toEqual(
      [
        // 9:00 in Berlin, whose clocks go back on 31 October.
        ["Calendar", "Weekly review", "2027-10-25T07:00:00.000Z"],
        ["Calendar", "Leave", "2027-10-26T00:00:00.000Z"],
        ["Calendar", "Review with Zoe", "2027-11-02T08:00:00.000Z"],
        ["Calendar", "Weekly review", "2027-11-15T08:00:00.000Z"],
      ].toSorted()
    );
  });
});
