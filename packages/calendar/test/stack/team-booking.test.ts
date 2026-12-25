import { beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { required } from "@open-workspace/core/shared";
import {
  hooks,
  internet,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import type {
  Calendar,
  SharedBookingType,
  TeamBooking,
  TeamBookingType,
  TeamBookingTypeInput,
} from "../../shared/api.ts";
import { HOST_ADDRESS, REMINDER_CRON } from "../../shared/module.ts";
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

/** A team's booking pages: any free host takes the meeting, or all of them have it together. */

useFreshWorkspace();

type Person = Awaited<ReturnType<typeof member>>;

let admin = "";
let adminId = "";
let kate: Person;
let lee: Person;
let eve: Person;
let teamId = "";
let inbox = "";

const GUEST = "grace@example.net";

/** The days ahead, at midnight UTC: each test has its own. */
const dayAhead = (days: number) =>
  Math.floor(Date.now() / DAY) * DAY + days * DAY;

const pagesPath = () => `/api/admin/calendars/teams/${teamId}/booking-types`;

const pageInput = (
  slug: string,
  fields: Partial<TeamBookingTypeInput> = {}
) => {
  const input: TeamBookingTypeInput = {
    slug,
    title: "Call",
    description: "",
    location: "",
    duration: 60,
    interval: 60,
    bufferBefore: 0,
    bufferAfter: 0,
    notice: 0,
    horizon: 60,
    dailyCap: null,
    weekly: Array.from({ length: 7 }, () => [{ start: "09:00", end: "13:00" }]),
    overrides: {},
    timeZone: "UTC",
    mailboxId: null,
    enabled: true,
    hosting: "any",
    hostIds: [kate.userId, lee.userId],
    ...fields,
  };

  return input;
};

const createPage = (input: TeamBookingTypeInput, cookie = admin) =>
  call<{ type: TeamBookingType; error?: { message: string } }>(
    cookie,
    pagesPath(),
    { method: "POST", body: input }
  );

const savePage = (id: string, input: TeamBookingTypeInput) =>
  call<{ type: TeamBookingType }>(admin, `${pagesPath()}/${id}`, {
    method: "PUT",
    body: input,
  });

/** The hours the public page offers on a day; `query` adds to its address. */
async function offered(slug: string, day: number, query = "") {
  const response = await worker.fetch(
    `${ORIGIN}/book/customer-care/${slug}?date=${new Date(day).toISOString().slice(0, 10)}&tz=UTC${query}`
  );

  expect(response.status).toBe(200);
  const html = await response.text();

  const slots = [
    ...html.matchAll(/slot=(\d+)|name="slot" value="(\d+)"/gu),
  ].map((match) => Number(match[1] ?? match[2]));

  return slots.flatMap((start) =>
    start >= day && start < day + DAY ? [(start - day) / HOUR] : []
  );
}

let visitors = 0;

/** Books as a guest; where they land, or null when the time is taken. */
async function book(slug: string, start: number, email = "") {
  visitors += 1;

  const response = await worker.fetch(`${ORIGIN}/book/customer-care/${slug}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "cf-connecting-ip": `198.51.100.${visitors}`,
    },
    body: new URLSearchParams({
      slot: String(start),
      name: "Grace",
      email: email || `grace${visitors}@example.net`,
      notes: "",
      website: "",
    }).toString(),
    redirect: "manual",
  });

  await response.arrayBuffer();

  return response.status === 303 ? response.headers.get("location") : null;
}

/** The meetings with guests a person has on a day, on any calendar they see. */
const meetings = async (cookie: string, day: number) =>
  (await occurrences(cookie, day, day + DAY))
    .filter((item) => item.booking !== null)
    .map((item) => (item.start - day) / HOUR)
    .sort((a, b) => a - b);

/** Puts something on a person's own calendar. */
async function takeTime(cookie: string, start: number, hours: number) {
  const { status } = await call(cookie, "/api/calendar/events", {
    method: "POST",
    body: {
      calendarId: await defaultCalendar(cookie),
      title: "Busy",
      start,
      end: start + hours * HOUR,
      allDay: false,
      timeZone: "UTC",
    },
  });

  expect(status).toBe(201);
}

const teamCalendar = async (cookie: string) =>
  (
    await call<{ calendars: Calendar[] }>(cookie, "/api/calendar/calendars")
  ).body.calendars.find((calendar) => calendar.teamId === teamId);

beforeAll(async () => {
  admin = await signIn();
  kate = await member("Kate Morgan");
  lee = await member("Lee Wong");
  eve = await member("Eve");

  const people = await call<{ users: { id: string; role: string }[] }>(
    admin,
    "/api/admin/state"
  );

  adminId = required(
    people.body.users.find((user) => user.role === "admin"),
    "the administrator"
  ).id;

  const made = await call<{ teamId: string }>(admin, "/api/admin/teams", {
    method: "POST",
    body: {
      name: "Customer care",
      slug: "customer-care",
      description: null,
      everyone: false,
      members: [
        // Only the administrator may send from the team's address.
        { userId: adminId, permissions: ["send_mail"] },
        { userId: kate.userId, permissions: [] },
        { userId: lee.userId, permissions: [] },
      ],
    },
  });

  expect(made.status).toBe(201);
  teamId = made.body.teamId;

  const address = await call<{ mailboxId: string }>(
    admin,
    "/api/admin/mailboxes",
    {
      method: "POST",
      body: {
        address: "support@example.test",
        displayName: "Customer care",
        ownerUserId: null,
        teamId,
        delivery: "inbox",
        listPosting: "workspace",
      },
    }
  );

  expect(JSON.stringify(address.body)).toContain('"ok":true');
  inbox = address.body.mailboxId;
});

describe("a team's booking pages", () => {
  it("are set up by who manages calendars, from the team's people and addresses", async () => {
    const { status, body } = await call<TeamBooking>(admin, pagesPath());

    expect(status).toBe(200);
    expect(body.types).toEqual([]);
    expect(body.people.map((person) => person.name)).toEqual([
      "Admin",
      "Kate Morgan",
      "Lee Wong",
    ]);
    expect(body.senders).toEqual([
      { mailboxId: inbox, address: "support@example.test" },
    ]);

    const own = await ownMailbox(admin);

    const refused = await Promise.all([
      // Members don't set them up, though they're on the team.
      createPage(pageInput("mine"), kate.cookie),
      // Someone who isn't on the team can't host.
      createPage(pageInput("strangers", { hostIds: [eve.userId] })),
      // Nor is a person's address the team's.
      createPage(
        pageInput("other-sender", {
          mailboxId: own.mailboxId,
        })
      ),
    ]);

    expect(refused.map((answer) => answer.status)).toEqual([403, 400, 400]);
  });

  it("have one link of their own, which the team's people can share", async () => {
    const made = await createPage(pageInput("intro"));

    expect(made.status).toBe(201);
    expect(made.body.type.url).toEndWith("/book/customer-care/intro");
    expect((await createPage(pageInput("intro"))).status).toBe(409);

    const listed = async (cookie: string) =>
      (
        await call<{ teams: SharedBookingType[] }>(
          cookie,
          "/api/calendar/booking-types"
        )
      ).body.teams.map((page) => [page.team, page.title]);

    expect(await listed(kate.cookie)).toEqual([["Customer care", "Call"]]);
    expect(await listed(eve.cookie)).toEqual([]);

    const index = await worker.fetch(`${ORIGIN}/book/customer-care`);
    expect(await index.text()).toContain("Customer care");

    // A person of the same name gets a link of their own.
    const namesake = await member("Customer Care");

    expect(
      (
        await call<{ handle: string }>(
          namesake.cookie,
          "/api/calendar/booking-types"
        )
      ).body.handle
    ).toBe("customer-care-2");

    // Off, it's nobody's to see or share.
    await savePage(made.body.type.id, pageInput("intro", { enabled: false }));
    expect(await listed(kate.cookie)).toEqual([]);
    expect(
      (await worker.fetch(`${ORIGIN}/book/customer-care/intro`)).status
    ).toBe(404);
  });
});

describe("a page any free host takes", () => {
  it("offers a time while someone is free, and shares the meetings out", async () => {
    const day = dayAhead(5);
    await createPage(pageInput("any"));
    await takeTime(kate.cookie, day + 9 * HOUR, 2);
    await takeTime(lee.cookie, day + 10 * HOUR, 2);

    // At 10 both are busy.
    expect(await offered("any", day)).toEqual([9, 11, 12]);

    // At 9 only Lee is free, so the next, when both are, is Kate's.
    expect(await book("any", day + 9 * HOUR)).not.toBeNull();
    expect(await book("any", day + 12 * HOUR)).not.toBeNull();
    expect(await meetings(lee.cookie, day)).toEqual([9]);
    expect(await meetings(kate.cookie, day)).toEqual([12]);
    // On their own calendars, not the rest of the team's.
    expect(await meetings(admin, day)).toEqual([]);

    // Three at once for a time two can take: two meetings, one each.
    const next = day + DAY;

    const answers = await Promise.all(
      [1, 2, 3].map(() => book("any", next + 9 * HOUR))
    );

    expect(answers.filter((answer) => answer !== null)).toHaveLength(2);
    expect(await meetings(lee.cookie, next)).toEqual([9]);
    expect(await meetings(kate.cookie, next)).toEqual([9]);
    expect(await offered("any", next)).toEqual([10, 11, 12]);
  });

  it("moves with the host it was booked with", async () => {
    const day = dayAhead(8);
    // Only Kate is free at 9, only Lee at 11.
    await takeTime(lee.cookie, day + 9 * HOUR, 1);
    await takeTime(kate.cookie, day + 11 * HOUR, 1);

    const manage = required(
      await book("any", day + 9 * HOUR),
      "Kate's meeting"
    );

    const page = await (await worker.fetch(`${ORIGIN}${manage}`)).text();
    expect(page).toContain("Kate Morgan");
    expect(page).not.toContain("Lee Wong");

    const token = required(/\/manage\/([^?]+)/u.exec(manage)?.[1], "its token");

    expect(await offered("any", day)).toEqual([10, 11, 12]);
    expect(
      await offered("any", day, `&reschedule=${encodeURIComponent(token)}`)
    ).toEqual([9, 10, 12]);

    const move = async (hour: number) => {
      visitors += 1;

      const response = await worker.fetch(
        `${ORIGIN}/book/manage/${token}/move`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "cf-connecting-ip": `198.51.100.${visitors}`,
          },
          body: `slot=${day + hour * HOUR}`,
          redirect: "manual",
        }
      );

      await response.arrayBuffer();

      return response.status;
    };

    expect(await move(11)).toBe(200);
    expect(await move(12)).toBe(303);
    expect(await meetings(kate.cookie, day)).toEqual([12]);
  });

  it("emails the guest from the team's address, whoever hosts", async () => {
    const day = dayAhead(9);
    await createPage(pageInput("mailed", { title: "Demo", mailboxId: inbox }));

    const manage = required(await book("mailed", day + 9 * HOUR, GUEST), "it");

    const about = async (word: string) =>
      (await sentSubjects(admin, inbox)).some((subject) =>
        subject.startsWith(`${word}: Demo`)
      );

    // Neither host may send from it; the administrator may.
    await eventually(() => about("Booked"), "The guest is told");

    const response = await worker.fetch(
      `${ORIGIN}${manage.replace(/\?.*$/u, "")}/cancel`,
      { method: "POST", redirect: "manual" }
    );

    expect(response.status).toBe(303);
    await eventually(() => about("Cancelled"), "The guest is told again");
  });

  it("emails the guest from the host's own address when asked to", async () => {
    const day = dayAhead(10);
    await createPage(
      pageInput("own", {
        title: "Chat",
        mailboxId: HOST_ADDRESS,
        hostIds: [adminId],
      })
    );
    expect(await book("own", day + 9 * HOUR, GUEST)).not.toBeNull();
    const { mailboxId } = await ownMailbox(admin);

    await eventually(
      async () =>
        (await sentSubjects(admin, mailboxId)).some((subject) =>
          subject.startsWith("Booked: Chat")
        ),
      "The guest is told"
    );
  });
});

describe("a page all hosts take together", () => {
  const day = dayAhead(12);
  let pageId = "";
  let eventId = "";
  const devices = new Map<string, string>();

  /** Who got a push since the last time, of those with a browser. */
  const told = async () => {
    await eventually(
      () => Promise.resolve(internet.requests.length > 0),
      "Someone was told"
    );
    // The others' pushes go out with the first.
    await Bun.sleep(300);

    const names = [...devices].flatMap(([name, endpoint]) =>
      internet.requests.some((request) => request.url === endpoint)
        ? [name]
        : []
    );

    internet.clearRequests();

    return names;
  };

  beforeEach(() => {
    internet.handle((request) =>
      request.target.hostname === "fcm.googleapis.com"
        ? new Response(null, { status: 201 })
        : undefined
    );
  });

  it("offers only times all are free, and puts one meeting on the team's calendar", async () => {
    for (const [name, cookie] of Object.entries({
      admin,
      kate: kate.cookie,
      lee: lee.cookie,
    })) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- three of them
      devices.set(name, await addDevice(cookie, name));
    }

    expect(await teamCalendar(admin)).toBeUndefined();

    const made = await createPage(
      pageInput("panel", { title: "Interview", hosting: "all" })
    );

    pageId = made.body.type.id;
    // Its meetings go there, so it's on now.
    expect(await teamCalendar(admin)).toBeDefined();

    await takeTime(kate.cookie, day + 9 * HOUR, 1);
    await takeTime(lee.cookie, day + 10 * HOUR, 1);
    expect(await offered("panel", day)).toEqual([11, 12]);

    const answers = await Promise.all(
      [1, 2].map(() => book("panel", day + 11 * HOUR))
    );

    const manage = required(
      answers.find((answer) => answer !== null),
      "one of them got it"
    );

    expect(answers.filter((answer) => answer !== null)).toHaveLength(1);
    expect(await told()).toEqual(["kate", "lee"]);

    const page = await (await worker.fetch(`${ORIGIN}${manage}`)).text();
    expect(page).toContain("Interview with Customer care");
    expect(page).toContain("Kate Morgan");
    expect(page).toContain("Lee Wong");

    // One event, which the whole team sees.
    const event = (await occurrences(admin, day, day + DAY)).find(
      (item) => item.booking !== null
    );

    eventId = required(event, "the meeting").eventId;
    expect(event?.calendarId).toBe((await teamCalendar(admin))?.id ?? "");
    expect(await meetings(kate.cookie, day)).toEqual([11]);
  });

  it("makes its hosts busy, and no one else on the team", async () => {
    // Neither takes another meeting then.
    expect(await offered("any", day)).toEqual([9, 10, 12]);

    const { body } = await call<{
      people: { address: string; busy: { start: number }[] }[];
    }>(
      admin,
      `/api/calendar/busy?from=${day + 11 * HOUR}&to=${day + 12 * HOUR}&people=${encodeURIComponent(`${kate.email},${lee.email},admin@example.test`)}`
    );

    expect(
      Object.fromEntries(
        body.people.map((person) => [person.address, person.busy.length])
      )
    ).toEqual({
      [kate.email]: 1,
      [lee.email]: 1,
      "admin@example.test": 0,
    });
  });

  it("reminds its hosts alone", async () => {
    await hooks.scheduled({
      cron: REMINDER_CRON,
      scheduledTime: day + 11 * HOUR - 10 * 60_000 + 1000,
    });
    expect(await told()).toEqual(["kate", "lee"]);
  });

  it("keeps the meeting with the team until it's cancelled", async () => {
    const ownCalendar = await defaultCalendar(kate.cookie);

    const refused = await Promise.all([
      call(kate.cookie, `/api/calendar/events/${eventId}`, {
        method: "PUT",
        body: { calendarId: ownCalendar },
      }),
      call(admin, `${pagesPath()}/${pageId}`, { method: "DELETE" }),
      call(admin, `/api/admin/calendars/teams/${teamId}`, { method: "DELETE" }),
    ]);

    expect(refused.map((answer) => answer.status)).toEqual([403, 409, 409]);

    // Switched to any host, the page no longer holds the calendar; the guest still coming does.
    await savePage(pageId, pageInput("panel", { title: "Interview" }));
    expect(
      (
        await call(admin, `/api/admin/calendars/teams/${teamId}`, {
          method: "DELETE",
        })
      ).status
    ).toBe(409);

    // Lee cancels: Kate hears of it.
    const cancelled = await call(
      lee.cookie,
      `/api/calendar/events/${eventId}`,
      { method: "DELETE" }
    );

    expect(cancelled.status).toBe(200);
    expect(await told()).toEqual(["kate"]);
    expect(await meetings(kate.cookie, day)).toEqual([]);
    expect(await offered("panel", day)).toEqual([9, 10, 11, 12]);

    const deleted = await Promise.all([
      call(admin, `${pagesPath()}/${pageId}`, { method: "DELETE" }),
      call(admin, `/api/admin/calendars/teams/${teamId}`, { method: "DELETE" }),
    ]);

    expect(deleted.map((answer) => answer.status)).toEqual([200, 200]);
  });
});

describe("a host who leaves the team", () => {
  it("isn't booked any more", async () => {
    const day = dayAhead(14);
    await takeTime(kate.cookie, day + 9 * HOUR, 4);
    expect(await offered("any", day)).toEqual([9, 10, 11, 12]);

    const left = await call(admin, `/api/admin/teams/${teamId}`, {
      method: "PATCH",
      body: { members: { removed: [lee.userId] } },
    });

    expect(left.status).toBe(200);
    expect(await offered("any", day)).toEqual([]);
  });
});
