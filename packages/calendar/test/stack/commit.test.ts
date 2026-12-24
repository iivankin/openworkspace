import { beforeAll, describe, expect, it } from "bun:test";

import { env, useFreshWorkspace } from "@open-workspace/core/testing";

import {
  call,
  DAY,
  defaultCalendar,
  HOUR,
  occurrences,
  ownMailbox,
  sentSubjects,
  signIn,
} from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";
let mailboxId = "";

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);
  ({ mailboxId } = await ownMailbox(cookie));
});

const eventOf = (title: string, start: number) => ({
  calendarId,
  title,
  start,
  end: start + HOUR,
  allDay: false,
  timeZone: "UTC",
  mailboxId,
  guests: [{ address: "ann@partner.example" }],
});

async function create(input: ReturnType<typeof eventOf> & { rrule?: string }) {
  const { status, body } = await call<{ event: { eventId: string } }>(
    cookie,
    "/api/calendar/events",
    { method: "POST", body: input }
  );

  expect(status).toBe(201);

  return body.event.eventId;
}

describe("saving events", () => {
  it("keeps every one of several changes made at the same moment", async () => {
    const start = Date.UTC(2029, 1, 5, 9);
    const fields = eventOf("Daily", start);
    const eventId = await create({ ...fields, rrule: "FREQ=DAILY;COUNT=4" });

    const days = [0, 1, 2, 3];

    const answers = await Promise.all(
      days.map((day) =>
        call(cookie, `/api/calendar/events/${eventId}`, {
          method: "PUT",
          body: {
            ...fields,
            title: `Daily ${day}`,
            start: start + day * DAY,
            end: start + day * DAY + HOUR,
            scope: "this",
            occurrence: start + day * DAY,
          },
        })
      )
    );

    expect(answers.map((answer) => answer.status)).toEqual([
      200, 200, 200, 200,
    ]);
    expect(
      (await occurrences(cookie, start - HOUR, start + 4 * DAY)).map(
        (item) => item.title
      )
    ).toEqual(["Daily 0", "Daily 1", "Daily 2", "Daily 3"]);
  });

  it("leaves nothing of a series deleted while an occurrence of it changes", async () => {
    const start = Date.UTC(2029, 2, 5, 9);
    const fields = eventOf("Doomed", start);
    const eventId = await create({ ...fields, rrule: "FREQ=DAILY;COUNT=4" });

    const [removed] = await Promise.all([
      call(cookie, `/api/calendar/events/${eventId}?scope=all`, {
        method: "DELETE",
      }),
      ...[1, 2].map((day) =>
        call(cookie, `/api/calendar/events/${eventId}`, {
          method: "PUT",
          body: {
            ...fields,
            start: start + day * DAY + HOUR,
            end: start + day * DAY + 2 * HOUR,
            scope: "this",
            occurrence: start + day * DAY,
          },
        })
      ),
    ]);

    expect(removed.status).toBe(200);
    expect(await occurrences(cookie, start - HOUR, start + 5 * DAY)).toEqual(
      []
    );
  });

  it("tells guests an event is off only while it's still to come", async () => {
    const past = await create(eventOf("Last week", Date.now() - 7 * DAY));
    const coming = await create(eventOf("Next week", Date.now() + 7 * DAY));

    for (const eventId of [past, coming]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
      const removed = await call(cookie, `/api/calendar/events/${eventId}`, {
        method: "DELETE",
      });

      expect(removed.status).toBe(200);
    }

    const sent = await sentSubjects(cookie, mailboxId);
    expect(sent).toContain("Cancelled: Next week");
    expect(sent).not.toContain("Cancelled: Last week");
  });

  it("refuses a change guests would hear of from a mailbox the person lost", async () => {
    const start = Date.UTC(2029, 3, 9, 9);
    const fields = eventOf("Handover", start);
    const eventId = await create(fields);

    const change = (notify: boolean) =>
      call<{ error?: { message: string } }>(
        cookie,
        `/api/calendar/events/${eventId}`,
        { method: "PUT", body: { ...fields, title: "Moved on", notify } }
      );

    const titles = async () =>
      (await occurrences(cookie, start - HOUR, start + DAY)).map(
        (item) => item.title
      );

    // The address is someone else's from now on.
    const invited = await call<{ accessLink: { userId: string } }>(
      cookie,
      "/api/admin/invitations",
      { method: "POST", body: { name: "Lee", email: "lee@example.test" } }
    );

    await env.DB.prepare(
      "UPDATE mailboxes SET owner_user_id = ?, is_primary = 0 WHERE id = ?"
    )
      .bind(invited.body.accessLink.userId, mailboxId)
      .run();

    const refused = await change(true);

    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("You can't send from");
    expect(await titles()).toEqual(["Handover"]);

    // Without emailing them it's the person's to change.
    expect((await change(false)).status).toBe(200);
    expect(await titles()).toEqual(["Moved on"]);
  });
});
