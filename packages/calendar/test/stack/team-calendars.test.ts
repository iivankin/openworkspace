import { beforeAll, describe, expect, it } from "bun:test";

import {
  hooks,
  internet,
  mcpAccessToken,
  useFreshWorkspace,
} from "@open-workspace/core/testing";

import type { Calendar, EventChange, EventInput } from "../../shared/api.ts";
import { REMINDER_CRON } from "../../shared/module.ts";
import { davRequest, hrefs, propfind, vevent } from "./caldav-helpers.ts";
import {
  addDevice,
  call,
  DAY,
  defaultCalendar,
  eventually,
  HOUR,
  member,
  occurrences,
  ORIGIN,
  ownMailbox,
  sentSubjects,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

type Person = Awaited<ReturnType<typeof member>>;

const START = Date.UTC(2027, 4, 3, 9);
const GUEST = "zoe@partner.example";

let admin = "";
let kate: Person;
let lee: Person;
let eve: Person;
let teamId = "";
let shared = "";

/** The calendars a person has, by name. */
async function calendarsOf(cookie: string) {
  const { body } = await call<{ calendars: Calendar[] }>(
    cookie,
    "/api/calendar/calendars"
  );

  return body.calendars;
}

const teamCalendar = async (cookie: string) =>
  (await calendarsOf(cookie)).find((calendar) => calendar.teamId === teamId);

/** Adds an event to the team's calendar, or another; its id. */
async function add(
  cookie: string,
  title: string,
  fields: Partial<EventInput & { notify: boolean }> = {}
) {
  const { status, body } = await call<{ event: { eventId: string } }>(
    cookie,
    "/api/calendar/events",
    {
      method: "POST",
      body: {
        calendarId: shared,
        title,
        start: START,
        end: START + HOUR,
        allDay: false,
        timeZone: "UTC",
        ...fields,
      },
    }
  );

  expect(status).toBe(201);

  return body.event.eventId;
}

const change = (cookie: string, eventId: string, body: EventChange) =>
  call(cookie, `/api/calendar/events/${eventId}`, { method: "PUT", body });

const remove = (cookie: string, eventId: string) =>
  call(cookie, `/api/calendar/events/${eventId}?notify=false`, {
    method: "DELETE",
  });

const titles = async (cookie: string, from = START, to = START + HOUR) =>
  (await occurrences(cookie, from, to)).map((item) => item.title);

const setTeam = (members: { added?: object[]; removed?: string[] }) =>
  call(admin, `/api/admin/teams/${teamId}`, {
    method: "PATCH",
    body: { members },
  });

beforeAll(async () => {
  admin = await signIn();
  kate = await member("Kate");
  lee = await member("Lee");
  eve = await member("Eve");

  const people = await call<{ users: { id: string; role: string }[] }>(
    admin,
    "/api/admin/state"
  );

  const sam = people.body.users.find((user) => user.role === "admin");

  const made = await call<{ teamId: string }>(admin, "/api/admin/teams", {
    method: "POST",
    body: {
      name: "Product",
      slug: "product",
      description: null,
      everyone: false,
      members: [sam?.id, kate.userId, lee.userId].map((userId) => ({
        userId,
        permissions: [],
      })),
    },
  });

  expect(made.status).toBe(201);
  teamId = made.body.teamId;

  const on = await call(admin, `/api/admin/calendars/teams/${teamId}`, {
    method: "PUT",
    body: {},
  });

  expect(on.status).toBe(200);
  shared = (await teamCalendar(admin))?.id ?? "";
  expect(shared).not.toBe("");
});

describe("a team's calendar", () => {
  it("is turned on by those who may manage calendars", async () => {
    const path = `/api/admin/calendars/teams/${teamId}`;

    const answers = await Promise.all([
      call(kate.cookie, path),
      call(kate.cookie, path, { method: "PUT", body: {} }),
      call(kate.cookie, path, { method: "DELETE" }),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403]);

    // On already: the same one, with its color.
    const again = await call(admin, path, {
      method: "PUT",
      body: { color: "c7" },
    });

    expect(again.body).toMatchObject({ calendar: { color: "c7" } });
    expect(await teamCalendar(admin)).toMatchObject({
      id: shared,
      color: "c7",
    });
  });

  it("is everyone's on the team, and named as the team is", async () => {
    expect(await teamCalendar(kate.cookie)).toMatchObject({
      name: "Product",
      isDefault: false,
      hidden: false,
    });

    const eventId = await add(kate.cookie, "Sprint review");

    expect(await titles(lee.cookie)).toEqual(["Sprint review"]);
    expect(
      (await change(lee.cookie, eventId, { title: "Demo day" })).status
    ).toBe(200);
    expect(await titles(kate.cookie)).toEqual(["Demo day"]);

    const renamed = await call(admin, `/api/admin/teams/${teamId}`, {
      method: "PATCH",
      body: { name: "Product team" },
    });

    expect(renamed.status).toBe(200);
    expect((await teamCalendar(lee.cookie))?.name).toBe("Product team");
    expect((await remove(admin, eventId)).status).toBe(200);
  });

  it("is nobody else's", async () => {
    const eventId = await add(kate.cookie, "Payroll");

    expect(await teamCalendar(eve.cookie)).toBeUndefined();
    expect(await titles(eve.cookie)).toEqual([]);

    const answers = await Promise.all([
      call(eve.cookie, `/api/calendar/events/${eventId}`),
      change(eve.cookie, eventId, { title: "Mine" }),
      remove(eve.cookie, eventId),
      call(eve.cookie, `/api/calendar/calendars/${shared}`, {
        method: "PATCH",
        body: { hidden: true },
      }),
      call(eve.cookie, "/api/calendar/events", {
        method: "POST",
        body: {
          calendarId: shared,
          title: "Party",
          start: START,
          end: START + HOUR,
          allDay: false,
          timeZone: "UTC",
        },
      }),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([
      404, 404, 404, 404, 404,
    ]);

    // Off the team, they lose it at once.
    expect((await setTeam({ removed: [lee.userId] })).status).toBe(200);
    expect(await titles(lee.cookie)).toEqual([]);
    expect((await change(lee.cookie, eventId, { title: "x" })).status).toBe(
      404
    );

    await setTeam({ added: [{ userId: lee.userId, permissions: [] }] });
    expect(await titles(lee.cookie)).toEqual(["Payroll"]);
    await remove(kate.cookie, eventId);
  });

  it("is hidden for one person alone, and set up by none of them", async () => {
    const eventId = await add(kate.cookie, "Retro");
    const path = `/api/calendar/calendars/${shared}`;

    const hidden = await call(lee.cookie, path, {
      method: "PATCH",
      body: { hidden: true },
    });

    expect(hidden.body).toMatchObject({ calendar: { hidden: true } });
    expect(await titles(lee.cookie)).toEqual([]);
    expect(await titles(kate.cookie)).toEqual(["Retro"]);

    const refused = await Promise.all([
      call(kate.cookie, path, { method: "PATCH", body: { name: "Ours" } }),
      call(kate.cookie, path, { method: "DELETE" }),
      call(kate.cookie, `${path}/feed`, { method: "POST" }),
      call(kate.cookie, "/api/calendar/preferences", {
        method: "PUT",
        body: { defaultCalendarId: shared },
      }),
    ]);

    expect(refused.map((answer) => answer.status)).toEqual([
      403, 403, 403, 403,
    ]);

    await call(lee.cookie, path, { method: "PATCH", body: { hidden: false } });
    expect(await titles(lee.cookie)).toEqual(["Retro"]);
    await remove(kate.cookie, eventId);
  });

  it("makes no one busy", async () => {
    const eventId = await add(kate.cookie, "Kate's day off");

    const { body } = await call(
      admin,
      `/api/calendar/busy?from=${START}&to=${START + DAY}&people=${encodeURIComponent(kate.email)}`
    );

    expect(body).toMatchObject({ people: [{ busy: [] }] });
    await remove(kate.cookie, eventId);
  });

  it("keeps what's about a person off it", async () => {
    const invitation = await call(admin, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId: await defaultCalendar(admin),
        title: "A talk with me",
        start: START,
        end: START + HOUR,
        allDay: false,
        timeZone: "UTC",
      },
    });

    expect(invitation.status).toBe(201);
    const [event] = await occurrences(admin, START, START + HOUR);
    const eventId = event?.eventId ?? "";

    const booking = await call(admin, "/api/calendar/booking-types", {
      method: "POST",
      body: {
        slug: "talk",
        title: "Talk",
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
        calendarId: shared,
        mailboxId: null,
        enabled: true,
      },
    });

    expect(booking.status).toBe(403);

    // An event of one's own may move there and back.
    expect((await change(admin, eventId, { calendarId: shared })).status).toBe(
      200
    );
    expect(await titles(kate.cookie)).toEqual(["A talk with me"]);
    expect((await remove(kate.cookie, eventId)).status).toBe(200);
  });
});

describe("a team event's guests", () => {
  it("hear only from who may send, and stay when one of them changes it", async () => {
    const { mailboxId } = await ownMailbox(admin);

    const eventId = await add(admin, "Workshop", {
      guests: [{ address: kate.email }, { address: GUEST }],
      mailboxId,
      notify: false,
    });

    // Kate can't write from the administrator's address.
    const refused = await change(kate.cookie, eventId, {
      start: START + DAY,
      end: START + DAY + HOUR,
    });

    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain(
      "You can't send from admin@example.test"
    );
    expect(await titles(admin)).toEqual(["Workshop"]);

    // Nor does a calendar app, which can't ask.
    const token = await davToken(kate);
    const [file] = await objects(kate, token);

    const deleted = await davRequest("DELETE", file ?? "", {
      authorization: token,
    });

    expect(deleted.status).toBe(403);

    const quiet = await change(kate.cookie, eventId, {
      location: "Room 2",
      notify: false,
    });

    expect(quiet.status).toBe(200);
    const [event] = await occurrences(admin, START, START + HOUR);

    expect(event).toMatchObject({ location: "Room 2" });
    expect(event?.attendees.map((guest) => guest.address)).toEqual([
      kate.email,
      GUEST,
    ]);

    // The administrator's own change is told.
    const told = await change(admin, eventId, { location: "Room 3" });

    expect(told.status).toBe(200);
    await eventually(
      async () =>
        (await sentSubjects(admin, mailboxId)).includes(
          "Updated invitation: Workshop"
        ),
      "The guests heard of the change"
    );
    await remove(admin, eventId);
  });
});

/** A calendar app's sign-in as a person. */
async function davToken(person: Person) {
  const { accessToken } = await mcpAccessToken(person.cookie, {
    scope: "calendar.read calendar.write",
    resource: `${ORIGIN}/caldav`,
  });

  return `Bearer ${accessToken}`;
}

const collection = (person: Person, id = shared) =>
  `/caldav/calendars/${person.userId}/${id}/`;

/** The team calendar's files, as a person's app lists them. */
async function objects(person: Person, authorization: string) {
  const { text } = await davRequest("PROPFIND", collection(person), {
    authorization,
    body: propfind("<d:getetag/>"),
    headers: { depth: "1" },
  });

  return hrefs(text).slice(1);
}

describe("a team's calendar in calendar apps", () => {
  it("is listed beside the person's own, and takes their events", async () => {
    const token = await davToken(kate);

    const home = await davRequest(
      "PROPFIND",
      `/caldav/calendars/${kate.userId}/`,
      {
        authorization: token,
        body: propfind("<d:displayname/>"),
        headers: { depth: "1" },
      }
    );

    expect(hrefs(home.text)).toContain(collection(kate));
    expect(home.text).toContain("<d:displayname>Product team</d:displayname>");

    const put = await davRequest("PUT", `${collection(kate)}standup.ics`, {
      authorization: token,
      body: vevent({ uid: "standup", title: "Standup", start: START }),
    });

    expect(put.status).toBe(201);
    expect(await titles(lee.cookie)).toEqual(["Standup"]);

    // Moved to her own calendar: a PUT there takes it off the team's.
    const own = await defaultCalendar(kate.cookie);

    const moved = await davRequest(
      "PUT",
      `${collection(kate, own)}standup.ics`,
      {
        authorization: token,
        body: vevent({ uid: "standup", title: "Standup", start: START }),
      }
    );

    expect(moved.status).toBe(201);
    expect(await titles(lee.cookie)).toEqual([]);
    expect(await titles(kate.cookie)).toEqual(["Standup"]);

    // Neither renamed nor deleted from an app: it's the team's.
    const gone = await davRequest("DELETE", collection(kate), {
      authorization: token,
    });

    const eves = await davRequest("PROPFIND", collection(eve), {
      authorization: await davToken(eve),
      body: propfind("<d:displayname/>"),
      headers: { depth: "0" },
    });

    expect([gone.status, eves.status]).toEqual([403, 404]);
    expect(await teamCalendar(kate.cookie)).toBeDefined();
  });

  it("isn't where an invitation goes, and a guest's copy leaves the team's event", async () => {
    const token = await davToken(kate);
    const { mailboxId, address } = await ownMailbox(admin);

    const eventId = await add(admin, "Planning", {
      guests: [{ address: kate.email }],
      mailboxId,
      notify: false,
    });

    const [file] = await objects(kate, token);
    const name = decodeURIComponent(file?.split("/").at(-1) ?? "");
    const own = await defaultCalendar(kate.cookie);

    const copy = await davRequest("PUT", `${collection(kate, own)}${name}`, {
      authorization: token,
      body: vevent({
        uid: name.replace(/\.ics$/u, ""),
        title: "Planning",
        start: START,
        extra: [
          `ORGANIZER:mailto:${address}`,
          `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${kate.email}`,
        ],
      }),
    });

    expect(copy.status).toBe(201);
    expect(await titles(lee.cookie)).toEqual(["Planning"]);
    await remove(admin, eventId);
  });
});

describe("a team event's reminder", () => {
  it("comes to everyone who shows the calendar", async () => {
    const endpoints = new Map<string, string>();

    for (const [name, person] of Object.entries({ kate, lee, eve })) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- three of them
      endpoints.set(name, await addDevice(person.cookie, name));
    }

    const at = Date.UTC(2027, 6, 5, 9);

    await add(kate.cookie, "Launch", {
      start: at,
      end: at + HOUR,
      reminders: [10],
    });

    const sweep = async (time: number) => {
      internet.handle((request) =>
        request.target.hostname === "fcm.googleapis.com"
          ? new Response(null, { status: 201 })
          : undefined
      );

      await hooks.scheduled({ cron: REMINDER_CRON, scheduledTime: time });

      await eventually(
        () => Promise.resolve(internet.requests.length > 0),
        "Someone was reminded"
      );
      // The others' pushes go out with the first.
      await Bun.sleep(300);

      const reminded = [...endpoints].flatMap(([name, endpoint]) =>
        internet.requests.some((request) => request.url === endpoint)
          ? [name]
          : []
      );

      internet.clearRequests();

      return reminded;
    };

    expect(await sweep(at - 10 * 60_000 + 1000)).toEqual(["kate", "lee"]);

    await call(lee.cookie, `/api/calendar/calendars/${shared}`, {
      method: "PATCH",
      body: { hidden: true },
    });

    await add(kate.cookie, "Party", {
      start: at + DAY,
      end: at + DAY + HOUR,
      reminders: [10],
    });

    expect(await sweep(at + DAY - 10 * 60_000 + 1000)).toEqual(["kate"]);
  });
});

describe("turning a team's calendar off", () => {
  it("comes before deleting the team", async () => {
    const refused = await call(admin, `/api/admin/teams/${teamId}`, {
      method: "DELETE",
    });

    expect(refused.status).toBe(409);
    expect(await teamCalendar(lee.cookie)).toBeDefined();
  });

  it("takes its events with it, and leaves people's own", async () => {
    const before = await call<{ calendar: { events: number } }>(
      admin,
      `/api/admin/calendars/teams/${teamId}`
    );

    expect(before.body.calendar.events).toBe(2);

    // Someone's data deleted, what they added for the team stays.
    const erased = await call(
      admin,
      `/api/admin/calendars/people/${kate.userId}`,
      { method: "DELETE" }
    );

    expect(erased.status).toBe(200);
    const launch = Date.UTC(2027, 6, 5, 9);
    expect(await titles(admin, launch, launch + HOUR)).toEqual(["Launch"]);

    const off = await call(admin, `/api/admin/calendars/teams/${teamId}`, {
      method: "DELETE",
    });

    expect(off.status).toBe(200);
    expect(await titles(admin, launch, launch + HOUR)).toEqual([]);
    expect((await calendarsOf(admin)).map((item) => item.teamId)).toEqual([
      null,
    ]);
  });
});
