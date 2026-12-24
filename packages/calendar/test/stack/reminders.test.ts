import { beforeAll, describe, expect, it } from "bun:test";

import {
  hooks,
  internet,
  poll,
  useFreshWorkspace,
  worker,
} from "@open-workspace/core/testing";

import type { EventChange } from "../../shared/api.ts";
import { REMINDER_CRON } from "../../shared/module.ts";
import { call, DAY, defaultCalendar, ORIGIN, signIn } from "./helpers.ts";

useFreshWorkspace();

let cookie = "";
let calendarId = "";
const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;

/** A browser's subscription keys: a real P-256 key, so a push can be encrypted for it. */
async function browserKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );

  const publicKey = await crypto.subtle.exportKey("raw", pair.publicKey);

  return {
    p256dh: Buffer.from(publicKey).toString("base64url"),
    auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
      "base64url"
    ),
  };
}

beforeAll(async () => {
  cookie = await signIn();
  calendarId = await defaultCalendar(cookie);

  const device = await worker.fetch(`${ORIGIN}/api/push/subscriptions`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ endpoint, keys: await browserKeys() }),
  });

  expect(device.status).toBe(200);
  await device.arrayBuffer();
});

/** The minute job at `time`; whether the device got a push. */
async function sweepAt(time: number) {
  internet.handle((request) =>
    request.target.href === endpoint
      ? new Response(null, { status: 201 })
      : undefined
  );

  const { background } = await hooks.scheduled({
    cron: REMINDER_CRON,
    scheduledTime: time,
  });

  expect(background).toEqual([]);

  const pushed = await poll(
    () =>
      Promise.resolve(
        internet.requests.some((request) => request.url === endpoint)
      ),
    Boolean,
    { timeout: 3000, interval: 100 }
  );

  internet.clearRequests();

  return pushed;
}

describe("a reminder", () => {
  it("for an all-day event comes at its time of the day where the person is", async () => {
    const picked = await call(cookie, "/api/calendar/preferences", {
      method: "PUT",
      body: { timeZone: "Asia/Tokyo" },
    });

    expect(picked.status).toBe(200);

    const day = Date.UTC(2027, 5, 10);

    const created = await call(cookie, "/api/calendar/events", {
      method: "POST",
      body: {
        calendarId,
        title: "Holiday",
        start: day,
        end: day + DAY,
        allDay: true,
        timeZone: "UTC",
        // At midnight, and at 10:00 on the day.
        reminders: [0, -600],
      },
    });

    expect(created.status).toBe(201);

    // Midnight in Tokyo is 15:00 UTC the day before.
    const tokyoMidnight = day - 9 * 3_600_000;

    expect(await sweepAt(tokyoMidnight - 60_000)).toBe(false);
    expect(await sweepAt(tokyoMidnight + 30_000)).toBe(true);
    // Not again at midnight UTC.
    expect(await sweepAt(day + 30_000)).toBe(false);
    expect(await sweepAt(tokyoMidnight + 10 * 3_600_000 + 30_000)).toBe(true);
  });

  it("doesn't come for a repeat at the time it was moved from, or once its own is off", async () => {
    const first = Date.UTC(2027, 8, 6, 9);
    const second = first + DAY;

    const series = {
      calendarId,
      title: "Sync",
      start: first,
      end: first + 3_600_000,
      allDay: false,
      timeZone: "UTC",
      rrule: "FREQ=DAILY;COUNT=3",
      reminders: [0],
    };

    const created = await call<{ event: { eventId: string } }>(
      cookie,
      "/api/calendar/events",
      { method: "POST", body: series }
    );

    expect(created.status).toBe(201);

    const change = (occurrence: number, fields: Partial<EventChange>) =>
      call(cookie, `/api/calendar/events/${created.body.event.eventId}`, {
        method: "PUT",
        body: {
          ...series,
          start: occurrence,
          end: occurrence + 3_600_000,
          rrule: null,
          scope: "this",
          occurrence,
          ...fields,
        },
      });

    // The first goes two months on; the second loses its reminder.
    const later = first + 60 * DAY;

    expect(
      (await change(first, { start: later, end: later + 3_600_000 })).status
    ).toBe(200);
    expect((await change(second, { reminders: [] })).status).toBe(200);

    expect(await sweepAt(first + 30_000)).toBe(false);
    expect(await sweepAt(second + 30_000)).toBe(false);
    // The third is as the series has it.
    expect(await sweepAt(second + DAY + 30_000)).toBe(true);
  });
});
