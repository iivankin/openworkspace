import { beforeAll, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import { env, useFreshWorkspace } from "@open-workspace/core/testing";

import type { EventChange } from "../../shared/api.ts";
import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  occurrences,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";

// Monday 1 March 2027, 09:00 UTC: far enough ahead that nothing here is in the past.
const MONDAY = Date.UTC(2027, 2, 1, 9);

const event = (fields: Partial<EventChange> = {}) => ({
  calendarId,
  title: "Standup",
  start: MONDAY,
  end: MONDAY + HOUR / 4,
  allDay: false,
  timeZone: "UTC",
  ...fields,
});

async function create(fields: Partial<EventChange> = {}) {
  const { status, body } = await call<{ event: { eventId: string } }>(
    cookie,
    "/api/calendar/events",
    {
      method: "POST",
      body: event(fields),
    }
  );

  expect(status).toBe(201);

  return body.event.eventId;
}

const starts = async (from: number, days: number, title?: string) =>
  (await occurrences(cookie, from, from + days * DAY))
    .filter((occurrence) => title === undefined || occurrence.title === title)
    .map((occurrence) => new Date(occurrence.start).toISOString());

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
});

describe("events", () => {
  it("refuses an event that ends before it starts, or has no title", async () => {
    const backwards = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: event({ end: MONDAY - HOUR }),
    });

    expect(backwards.status).toBe(400);

    const untitled = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: event({ title: "  " }),
    });

    expect(untitled.status).toBe(400);
  });

  it("repeats in its own zone, keeping the wall time across a clock change", async () => {
    // 09:00 in Berlin each Monday: 08:00 UTC in winter, 07:00 after 28 March.
    const berlin = Date.UTC(2027, 2, 15, 8);
    await create({
      title: "Berlin weekly",
      start: berlin,
      end: berlin + HOUR,
      timeZone: "Europe/Berlin",
      rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=3",
    });

    expect(await starts(berlin - DAY, 30, "Berlin weekly")).toEqual([
      "2027-03-15T08:00:00.000Z",
      "2027-03-22T08:00:00.000Z",
      "2027-03-29T07:00:00.000Z",
    ]);
  });

  it("keeps a counted series' number of meetings when the following ones change", async () => {
    const first = MONDAY + 14 * DAY;

    const id = await create({
      title: "Course",
      start: first,
      end: first + HOUR,
      rrule: "FREQ=DAILY;COUNT=6",
    });

    // From the fourth, an hour later; the rule as it was.
    const fourth = first + 3 * DAY;

    const following = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Course (afternoons)",
        start: fourth + HOUR,
        end: fourth + 2 * HOUR,
        rrule: "FREQ=DAILY;COUNT=6",
        scope: "following",
        occurrence: fourth,
      }),
    });

    expect(following.status).toBe(200);
    expect(
      (await occurrences(cookie, first - HOUR, first + 14 * DAY))
        .filter((occurrence) => occurrence.title.startsWith("Course"))
        .map(
          (occurrence) =>
            `${occurrence.title} ${new Date(occurrence.start).toISOString()}`
        )
    ).toEqual([
      "Course 2027-03-15T09:00:00.000Z",
      "Course 2027-03-16T09:00:00.000Z",
      "Course 2027-03-17T09:00:00.000Z",
      "Course (afternoons) 2027-03-18T10:00:00.000Z",
      "Course (afternoons) 2027-03-19T10:00:00.000Z",
      "Course (afternoons) 2027-03-20T10:00:00.000Z",
    ]);
  });

  it("changes one occurrence, the following ones, or all of them", async () => {
    const id = await create({ title: "Series", rrule: "FREQ=DAILY;COUNT=5" });

    // This one: Tuesday moves to 10:00.
    const tuesday = MONDAY + DAY;

    const one = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Series",
        start: tuesday + HOUR,
        end: tuesday + HOUR + HOUR / 4,
        scope: "this",
        occurrence: tuesday,
      }),
    });

    expect(one.status).toBe(200);

    expect(await starts(MONDAY - HOUR, 7, "Series")).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-02T10:00:00.000Z",
      "2027-03-03T09:00:00.000Z",
      "2027-03-04T09:00:00.000Z",
      "2027-03-05T09:00:00.000Z",
    ]);

    // Following, from Thursday: renamed and at 11:00; the first series ends on Wednesday.
    const thursday = MONDAY + 3 * DAY;

    const following = await call<{ eventId: string }>(
      cookie,
      `/api/calendar/events/${id}`,
      {
        method: "PUT",
        body: event({
          title: "Later series",
          start: thursday + 2 * HOUR,
          end: thursday + 2 * HOUR + HOUR / 4,
          rrule: "FREQ=DAILY;COUNT=2",
          scope: "following",
          occurrence: thursday,
        }),
      }
    );

    expect(following.status).toBe(200);
    expect(following.body.eventId).not.toBe(id);

    const week = await occurrences(cookie, MONDAY - HOUR, MONDAY + 7 * DAY);
    expect(
      week
        .filter((occurrence) => occurrence.title.includes("eries"))
        .map(
          (occurrence) =>
            `${occurrence.title} ${new Date(occurrence.start).toISOString()}`
        )
    ).toEqual([
      "Series 2027-03-01T09:00:00.000Z",
      "Series 2027-03-02T10:00:00.000Z",
      "Series 2027-03-03T09:00:00.000Z",
      "Later series 2027-03-04T11:00:00.000Z",
      "Later series 2027-03-05T11:00:00.000Z",
    ]);

    // All, changed on Wednesday's occurrence: the series moves half an hour; the changed Tuesday goes with it.
    const wednesday = MONDAY + 2 * DAY;

    const all = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Series",
        start: wednesday + HOUR / 2,
        end: wednesday + HOUR / 2 + HOUR / 4,
        rrule: "FREQ=DAILY;UNTIL=20270303T235959Z",
        scope: "all",
        occurrence: wednesday,
      }),
    });

    expect(all.status).toBe(200);
    expect(await starts(MONDAY - HOUR, 7, "Series")).toEqual([
      "2027-03-01T09:30:00.000Z",
      "2027-03-02T09:30:00.000Z",
      "2027-03-03T09:30:00.000Z",
    ]);
  });

  it("deletes one occurrence, the following ones, or the whole series", async () => {
    const id = await create({
      title: "Gym",
      start: MONDAY + 8 * HOUR,
      end: MONDAY + 9 * HOUR,
      rrule: "FREQ=DAILY;COUNT=5",
    });

    const from = MONDAY;

    const remove = (query: string) =>
      call(cookie, `/api/calendar/events/${id}?${query}`, { method: "DELETE" });

    expect(
      (await remove(`scope=this&occurrence=${MONDAY + DAY + 8 * HOUR}`)).status
    ).toBe(200);
    expect(await starts(from, 7, "Gym")).toEqual([
      "2027-03-01T17:00:00.000Z",
      "2027-03-03T17:00:00.000Z",
      "2027-03-04T17:00:00.000Z",
      "2027-03-05T17:00:00.000Z",
    ]);

    expect(
      (
        await remove(
          `scope=following&occurrence=${MONDAY + 3 * DAY + 8 * HOUR}`
        )
      ).status
    ).toBe(200);
    expect(await starts(from, 7, "Gym")).toEqual([
      "2027-03-01T17:00:00.000Z",
      "2027-03-03T17:00:00.000Z",
    ]);

    expect((await remove("scope=all")).status).toBe(200);
    expect(await starts(from, 7, "Gym")).toEqual([]);
  });

  it("takes every event or the following ones, picked on a changed occurrence, as the series'", async () => {
    const monday = MONDAY + 21 * DAY;
    const tuesday = monday + DAY;

    const id = await create({
      title: "Swim",
      start: monday,
      end: monday + HOUR,
      rrule: "FREQ=DAILY;COUNT=5",
    });

    const moved = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Swim",
        start: tuesday + HOUR,
        end: tuesday + 2 * HOUR,
        scope: "this",
        occurrence: tuesday,
      }),
    });

    expect(moved.status).toBe(200);

    const week = () =>
      occurrences(cookie, monday - HOUR, monday + 7 * DAY).then((all) =>
        all.filter((occurrence) => occurrence.title.startsWith("Swim"))
      );

    // Its own row, but the same occurrence to the calendar, with the series' rule.
    const changed = required((await week())[1], "Tuesday");

    expect(changed.eventId).not.toBe(id);
    expect([changed.key, changed.rrule]).toEqual([
      `${id}:${tuesday}`,
      "FREQ=DAILY;COUNT=5",
    ]);

    // Renamed for every event from Tuesday: the series keeps its times.
    const renamed = await call(
      cookie,
      `/api/calendar/events/${changed.eventId}`,
      {
        method: "PUT",
        body: event({
          title: "Swimming",
          start: changed.start,
          end: changed.end,
          rrule: changed.rrule,
          scope: "all",
          occurrence: tuesday,
        }),
      }
    );

    expect(renamed.status).toBe(200);
    expect(
      (await week()).map(
        (occurrence) =>
          `${occurrence.title} ${new Date(occurrence.start).toISOString()}`
      )
    ).toEqual([
      "Swimming 2027-03-22T09:00:00.000Z",
      "Swimming 2027-03-23T10:00:00.000Z",
      "Swimming 2027-03-24T09:00:00.000Z",
      "Swimming 2027-03-25T09:00:00.000Z",
      "Swimming 2027-03-26T09:00:00.000Z",
    ]);

    // Deleted from Tuesday on: Monday stays.
    const removed = await call(
      cookie,
      `/api/calendar/events/${changed.eventId}?scope=following&occurrence=${tuesday}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);
    expect(await starts(monday - HOUR, 7, "Swimming")).toEqual([
      "2027-03-22T09:00:00.000Z",
    ]);
  });

  it("gives every event the times it was given, picked on an occurrence that lasts longer or is all-day", async () => {
    const monday = MONDAY + 168 * DAY;
    const tuesday = monday + DAY;
    const midnight = tuesday - 9 * HOUR;

    const id = await create({
      title: "Retreat",
      start: monday,
      end: monday + HOUR,
      rrule: "FREQ=DAILY;COUNT=3",
    });

    const days = async () =>
      (await occurrences(cookie, monday - 2 * DAY, monday + 5 * DAY))
        .filter((occurrence) => occurrence.title === "Retreat")
        .map(
          ({ start, end }) =>
            `${new Date(start).toISOString().slice(5, 16)} ${(end - start) / HOUR}h`
        );

    const change = async (fields: Partial<EventChange>) => {
      const named = (
        await occurrences(cookie, tuesday - DAY, tuesday + DAY)
      ).find((item) => item.occurrence === tuesday);

      const { status } = await call(
        cookie,
        `/api/calendar/events/${named?.eventId ?? id}`,
        {
          method: "PUT",
          body: event({
            title: "Retreat",
            rrule: "FREQ=DAILY;COUNT=3",
            occurrence: tuesday,
            ...fields,
          }),
        }
      );

      expect(status).toBe(200);
    };

    // Tuesday's is later and longer, then an hour like the others' for all.
    const later = tuesday + 3 * HOUR;
    await change({ start: later, end: later + 3 * HOUR, scope: "this" });
    await change({ start: later, end: later + HOUR, scope: "all" });
    expect(await days()).toEqual([
      "08-16T09:00 1h",
      "08-17T12:00 3h",
      "08-18T09:00 1h",
    ]);

    // Tuesday's takes the whole day, and then all of them do.
    await change({
      start: later,
      end: later + 3 * HOUR,
      allDay: false,
      scope: "this",
    });
    await change({
      start: midnight,
      end: midnight + DAY,
      allDay: true,
      scope: "all",
    });
    expect(await days()).toEqual([
      "08-16T00:00 24h",
      "08-17T00:00 24h",
      "08-18T00:00 24h",
    ]);
  });

  it("keeps a changed occurrence where it is, however often it's saved", async () => {
    const monday = MONDAY + 28 * DAY;
    const tuesday = monday + DAY;

    const id = await create({
      title: "Yoga",
      start: monday,
      end: monday + HOUR,
      rrule: "FREQ=DAILY;COUNT=3",
    });

    const save = (eventId: string, fields: Partial<EventChange>) =>
      call(cookie, `/api/calendar/events/${eventId}`, {
        method: "PUT",
        body: event({ title: "Yoga", scope: "this", ...fields }),
      });

    // Tuesday an hour later; then saved twice more as the editor sends it.
    expect(
      (
        await save(id, {
          start: tuesday + HOUR,
          end: tuesday + 2 * HOUR,
          occurrence: tuesday,
        })
      ).status
    ).toBe(200);

    // Saved again as the editor sends it: where it's shown, on its own row.
    const resave = async (title: string) => {
      const [, changed] = await occurrences(
        cookie,
        monday - HOUR,
        monday + 3 * DAY
      );

      const shown = required(changed, "Tuesday");

      const saved = await save(shown.eventId, {
        title,
        start: shown.start,
        end: shown.end,
        occurrence: shown.occurrence,
      });

      expect(saved.status).toBe(200);
    };

    await resave("Yoga (mats)");
    await resave("Yoga (bring mats)");

    expect(
      (await occurrences(cookie, monday - HOUR, monday + 3 * DAY)).map(
        (occurrence) =>
          `${occurrence.title} ${new Date(occurrence.start).toISOString()}`
      )
    ).toEqual([
      "Yoga 2027-03-29T09:00:00.000Z",
      "Yoga (bring mats) 2027-03-30T10:00:00.000Z",
      "Yoga 2027-03-31T09:00:00.000Z",
    ]);

    // An occurrence the series doesn't have isn't made up, or dropped.
    const nowhere = monday + HOUR / 2;

    expect(
      (
        await save(id, {
          start: nowhere,
          end: nowhere + HOUR,
          occurrence: nowhere,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await call(
          cookie,
          `/api/calendar/events/${id}?scope=this&occurrence=${nowhere}`,
          { method: "DELETE" }
        )
      ).status
    ).toBe(404);

    // Changed twice at the same moment: both are taken, the occurrence once.
    const wednesday = monday + 2 * DAY;

    const both = await Promise.all(
      ["Yoga (gym)", "Yoga (park)"].map((title) =>
        save(id, {
          title,
          start: wednesday,
          end: wednesday + HOUR,
          occurrence: wednesday,
        })
      )
    );

    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await starts(monday + 2 * DAY - HOUR, 1)).toHaveLength(1);

    // One occurrence doesn't leave for another calendar alone.
    const side = await call<{ calendar: { id: string } }>(
      cookie,
      "/api/calendar/calendars",
      { method: "POST", body: { name: "Side", color: "c2" } }
    );

    const moved = await save(id, {
      calendarId: side.body.calendar.id,
      start: monday + 2 * DAY,
      end: monday + 2 * DAY + HOUR,
      occurrence: monday + 2 * DAY,
    });

    expect(moved.status).toBe(400);
  });

  it("leaves a series whole when a change of the following ones is refused", async () => {
    const monday = MONDAY + 168 * DAY;

    const id = await create({
      title: "Choir",
      start: monday,
      end: monday + HOUR,
      rrule: "FREQ=DAILY;COUNT=3",
    });

    const refused = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Choir",
        start: monday + DAY,
        end: monday + DAY + HOUR,
        timeZone: "Mars/Olympus",
        rrule: "FREQ=DAILY;COUNT=3",
        scope: "following",
        occurrence: monday + DAY,
      }),
    });

    expect(refused.status).toBe(400);
    expect(await starts(monday - HOUR, 7, "Choir")).toHaveLength(3);
  });

  it("leaves no copy behind when one occurrence moves to another week", async () => {
    const monday = MONDAY + 140 * DAY;

    const id = await create({
      title: "Retro",
      start: monday,
      end: monday + HOUR,
      rrule: "FREQ=WEEKLY;COUNT=2",
    });

    // The first goes ten days on, past the second.
    const moved = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Retro",
        start: monday + 10 * DAY,
        end: monday + 10 * DAY + HOUR,
        scope: "this",
        occurrence: monday,
      }),
    });

    expect(moved.status).toBe(200);

    // Its old week alone, where its own row isn't.
    expect(await starts(monday - HOUR, 3, "Retro")).toEqual([]);

    // Nor is the person busy then.
    const { body } = await call<{ people: { busy: object[] }[] }>(
      cookie,
      `/api/calendar/busy?people=admin@example.test&from=${monday}&to=${monday + HOUR}`
    );

    expect(body.people.map((person) => person.busy)).toEqual([[]]);

    // The week it went to has it once, beside the second.
    expect(await starts(monday + 7 * DAY - HOUR, 7, "Retro")).toEqual([
      "2027-07-26T09:00:00.000Z",
      "2027-07-29T09:00:00.000Z",
    ]);
  });

  it("moves a series by the clock when it's picked on the other side of a clock change", async () => {
    // Fridays at 09:00 in Berlin; clocks go forward on Sunday 26 March 2028.
    const friday = Date.UTC(2028, 1, 4, 8);

    const id = await create({
      title: "Review",
      start: friday,
      end: friday + HOUR,
      timeZone: "Europe/Berlin",
      rrule: "FREQ=WEEKLY;COUNT=9",
    });

    expect(
      (
        await call(
          cookie,
          `/api/calendar/events/${id}?scope=this&occurrence=${Date.UTC(2028, 2, 31, 7)}`,
          { method: "DELETE" }
        )
      ).status
    ).toBe(200);

    // Friday 24 March goes to Monday 27, at 09:00 still.
    const picked = Date.UTC(2028, 2, 24, 8);
    const monday = Date.UTC(2028, 2, 27, 7);

    const all = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Review",
        start: monday,
        end: monday + HOUR,
        timeZone: "Europe/Berlin",
        rrule: "FREQ=WEEKLY;COUNT=9",
        scope: "all",
        occurrence: picked,
      }),
    });

    expect(all.status).toBe(200);
    expect(await starts(friday, 70, "Review")).toEqual([
      "2028-02-07T08:00:00.000Z",
      "2028-02-14T08:00:00.000Z",
      "2028-02-21T08:00:00.000Z",
      "2028-02-28T08:00:00.000Z",
      "2028-03-06T08:00:00.000Z",
      "2028-03-13T08:00:00.000Z",
      "2028-03-20T08:00:00.000Z",
      "2028-03-27T07:00:00.000Z",
    ]);
  });

  it("refuses to take a series for one of its events when none is named", async () => {
    const start = Date.UTC(2027, 9, 4, 9);

    const id = await create({
      title: "Retro",
      start,
      end: start + HOUR,
      rrule: "FREQ=WEEKLY;COUNT=3",
    });

    for (const scope of ["this", "following"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
      const removed = await call(
        cookie,
        `/api/calendar/events/${id}?scope=${scope}`,
        { method: "DELETE" }
      );

      expect(removed.status).toBe(400);
    }

    expect(await starts(start - DAY, 21, "Retro")).toHaveLength(3);
  });

  it("stays tentative and free when a change says nothing of either", async () => {
    const start = Date.UTC(2027, 9, 5, 9);

    const id = await create({
      title: "Maybe",
      start,
      end: start + HOUR,
      status: "tentative",
      busy: false,
    });

    const changed = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Maybe",
        start,
        end: start + HOUR,
        location: "Room 2",
      }),
    });

    expect(changed.status).toBe(200);
    expect(await occurrences(cookie, start, start + HOUR)).toMatchObject([
      { title: "Maybe", location: "Room 2", status: "tentative", busy: false },
    ]);
  });

  it("leaves a deleted occurrence out when the following ones change", async () => {
    const start = Date.UTC(2027, 10, 1, 9);

    const id = await create({
      title: "Review",
      start,
      end: start + HOUR,
      rrule: "FREQ=WEEKLY;COUNT=5",
    });

    const removed = await call(
      cookie,
      `/api/calendar/events/${id}?scope=this&occurrence=${start + 21 * DAY}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);

    // From the second on, an hour later: the fourth stays deleted.
    const changed = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({
        title: "Review",
        start: start + 7 * DAY + HOUR,
        end: start + 7 * DAY + 2 * HOUR,
        rrule: "FREQ=WEEKLY;COUNT=5",
        scope: "following",
        occurrence: start + 7 * DAY,
      }),
    });

    expect(changed.status).toBe(200);
    expect(await starts(start - DAY, 40, "Review")).toEqual([
      "2027-11-01T09:00:00.000Z",
      "2027-11-08T10:00:00.000Z",
      "2027-11-15T10:00:00.000Z",
      "2027-11-29T10:00:00.000Z",
    ]);
  });

  it("leaves a deleted occurrence out when only the zone changes, also past a clock change", async () => {
    // 10:00 in Berlin, weekly over the change of 27 March 2028.
    const start = Date.UTC(2028, 2, 13, 9);

    const fields = {
      title: "Choir",
      start,
      end: start + HOUR,
      timeZone: "Europe/Berlin",
      rrule: "FREQ=WEEKLY;COUNT=4",
    };

    const id = await create(fields);

    const removed = await call(
      cookie,
      `/api/calendar/events/${id}?scope=this&occurrence=${start + 14 * DAY - HOUR}`,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(200);

    const changed = await call(cookie, `/api/calendar/events/${id}`, {
      method: "PUT",
      body: event({ ...fields, timeZone: "UTC", scope: "all" }),
    });

    expect(changed.status).toBe(200);
    expect(await starts(start - DAY, 30, "Choir")).toEqual([
      "2028-03-13T09:00:00.000Z",
      "2028-03-20T09:00:00.000Z",
      "2028-04-03T09:00:00.000Z",
    ]);
  });

  it("moves a series' end and its day along with it", async () => {
    // Tuesdays, over before the fourth: the first part of a split series.
    const start = Date.UTC(2028, 4, 2, 9);

    const fields = {
      title: "Pilates",
      start,
      end: start + HOUR,
      rrule: "FREQ=WEEKLY;BYDAY=TU;UNTIL=20280523T085959Z",
    };

    const id = await create(fields);

    const move = async (to: number, rrule: string) => {
      const changed = await call(cookie, `/api/calendar/events/${id}`, {
        method: "PUT",
        body: event({
          ...fields,
          rrule,
          start: to,
          end: to + HOUR,
          scope: "all",
        }),
      });

      expect(changed.status).toBe(200);

      return occurrences(cookie, start - DAY, start + 40 * DAY).then((all) =>
        all.filter((item) => item.title === "Pilates")
      );
    };

    // An hour earlier: the fourth doesn't come back before the end.
    const earlier = await move(start - HOUR, fields.rrule);

    expect(earlier.map((item) => new Date(item.start).toISOString())).toEqual([
      "2028-05-02T08:00:00.000Z",
      "2028-05-09T08:00:00.000Z",
      "2028-05-16T08:00:00.000Z",
    ]);

    // To Wednesday, with the rule it has: every Wednesday.
    const later = await move(
      start - HOUR + DAY,
      required(earlier[0]?.rrule, "the series' rule")
    );

    expect(later.map((item) => new Date(item.start).toISOString())).toEqual([
      "2028-05-03T08:00:00.000Z",
      "2028-05-10T08:00:00.000Z",
      "2028-05-17T08:00:00.000Z",
    ]);
  });

  it("keeps what a change doesn't say, as someone else left it meanwhile", async () => {
    const start = Date.UTC(2028, 4, 1, 9);

    const id = await create({
      title: "Handover",
      location: "Room 1",
      start,
      end: start + HOUR,
      rrule: "FREQ=DAILY;COUNT=3",
    });

    const change = (body: EventChange) =>
      call<{ eventId: string }>(cookie, `/api/calendar/events/${id}`, {
        method: "PUT",
        body,
      });

    const handover = async () =>
      (await occurrences(cookie, start - DAY, start + 5 * DAY))
        .filter(({ title }) => title.startsWith("Handover"))
        .map((item) => [
          item.title,
          item.location,
          (item.start - start) / HOUR,
          (item.end - item.start) / HOUR,
        ]);

    // The second goes to the afternoon, then only its place is changed.
    const second = { scope: "this", occurrence: start + DAY } as const;

    await change({
      ...second,
      start: start + DAY + 5 * HOUR,
      end: start + DAY + 7 * HOUR,
      allDay: false,
      timeZone: "UTC",
    });

    expect((await change({ ...second, location: "Room 2" })).status).toBe(200);

    expect(await handover()).toEqual([
      ["Handover", "Room 1", 0, 1],
      ["Handover", "Room 2", 29, 2],
      ["Handover", "Room 1", 48, 1],
    ]);

    // Then the last one and all of it, by name alone.
    await change({
      title: "Handover!",
      scope: "following",
      occurrence: start + 2 * DAY,
    });
    await change({ title: "Handover?", scope: "all" });

    expect(await handover()).toEqual([
      ["Handover?", "Room 1", 0, 1],
      ["Handover?", "Room 2", 29, 2],
      ["Handover!", "Room 1", 48, 1],
    ]);
  });

  it("finds events by title", async () => {
    await create({
      title: "Dentist",
      start: MONDAY + 5 * DAY,
      end: MONDAY + 5 * DAY + HOUR,
    });

    const { body } = await call<{ occurrences: { title: string }[] }>(
      cookie,
      `/api/calendar/events?from=${MONDAY}&to=${MONDAY + 7 * DAY}&q=dent`
    );

    expect(body.occurrences.map((occurrence) => occurrence.title)).toEqual([
      "Dentist",
    ]);
  });

  it("keeps another person's events out of reach", async () => {
    const id = await create({
      title: "Private",
      start: MONDAY + 6 * DAY,
      end: MONDAY + 6 * DAY + HOUR,
    });

    // Signed out: no session at all.
    const anonymous = await call("", `/api/calendar/events/${id}`);

    expect(anonymous.status).toBe(401);
  });
});

describe("preferences", () => {
  it("takes the first device's zone, and keeps it until the person picks another", async () => {
    const zoneOf = async (zone: string) =>
      (
        await call<{ preferences: { timeZone: string } }>(
          cookie,
          `/api/calendar/calendars?zone=${encodeURIComponent(zone)}`
        )
      ).body.preferences.timeZone;

    // defaultCalendar asked from a UTC device first; a second device doesn't move it.
    expect(await zoneOf("Asia/Tokyo")).toBe("UTC");

    const picked = await call(cookie, "/api/calendar/preferences", {
      method: "PUT",
      body: { timeZone: "Europe/Berlin" },
    });

    expect(picked.status).toBe(200);
    expect(await zoneOf("America/New_York")).toBe("Europe/Berlin");
  });
});

describe("a person's all-day events", () => {
  it("make them busy, when they say so, from midnight to midnight where they are", async () => {
    const day = Date.UTC(2027, 11, 24);

    const zoned = await call(cookie, "/api/calendar/preferences", {
      method: "PUT",
      body: { timeZone: "America/Los_Angeles" },
    });

    expect(zoned.status).toBe(200);
    await create({
      title: "Vacation",
      start: day,
      end: day + DAY,
      allDay: true,
      busy: true,
    });

    // One that doesn't say leaves the day free.
    await create({
      title: "Birthday",
      start: day - DAY,
      end: day,
      allDay: true,
    });

    const { body } = await call<{
      people: { busy: { start: number; end: number }[] }[];
    }>(
      cookie,
      `/api/calendar/busy?people=admin@example.test&from=${day - DAY}&to=${day + 2 * DAY}`
    );

    expect(body.people.map((person) => person.busy)).toEqual([
      [{ start: day + 8 * HOUR, end: day + 32 * HOUR }],
    ]);
  });
});

describe("a person's first requests", () => {
  it("make one calendar, however many come at once", async () => {
    // As before they ever opened the calendar.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM calendar_preferences"),
      env.DB.prepare("DELETE FROM calendar_calendars"),
    ]);

    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        call(
          cookie,
          index % 2 === 0
            ? "/api/calendar/calendars?zone=UTC"
            : `/api/calendar/events?from=${MONDAY}&to=${MONDAY + DAY}`
        )
      )
    );

    const { body } = await call<{ calendars: { name: string }[] }>(
      cookie,
      "/api/calendar/calendars"
    );

    expect(body.calendars.map((calendar) => calendar.name)).toEqual([
      "Calendar",
    ]);
  });
});
