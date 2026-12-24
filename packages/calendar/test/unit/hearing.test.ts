import { describe, expect, it } from "bun:test";

import { removalNews } from "../../worker/hearing.ts";
import type { EventRow } from "../../worker/schema.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Monday, 7 December 2026, 9:00. */
const START = Date.UTC(2026, 11, 7, 9);
const ENDS = START + 4 * DAY + HOUR;

const guest = (address: string, status: "ACCEPTED" | "DECLINED") => ({
  address,
  name: null,
  status,
});

/** Five days of someone else's meeting, accepted. */
const invited: EventRow = {
  id: "evt_series",
  calendarId: "cal",
  uid: "standup",
  recurrenceId: 0,
  title: "Standup",
  description: "",
  location: "",
  startAt: START,
  endAt: START + HOUR,
  allDay: false,
  timeZone: "UTC",
  rrule: "FREQ=DAILY;COUNT=5",
  exdates: [],
  removed: [],
  lastEndAt: ENDS,
  status: "confirmed",
  busy: true,
  sequence: 0,
  reminders: [],
  organizer: { address: "carol", name: null, mailboxId: null },
  attendees: [guest("me", "ACCEPTED")],
  replyMailboxId: "mbx",
  replyAddress: "me",
  davName: null,
  createdAt: 0,
  updatedAt: 0,
};

/** The same, the person's own, with a guest. */
const own: EventRow = {
  ...invited,
  organizer: { address: "me", name: null, mailboxId: "mbx" },
  attendees: [guest("ann", "ACCEPTED")],
  replyMailboxId: null,
  replyAddress: null,
};

/** Tuesday's own row. */
const tuesday = (series: EventRow, change: Partial<EventRow>) => ({
  ...series,
  id: "evt_tuesday",
  recurrenceId: START + DAY,
  startAt: START + DAY,
  endAt: START + DAY + HOUR,
  rrule: null,
  ...change,
});

type Hears = "organizer" | "guests" | null;

describe("who hears that Tuesday's event, or all of its series, is taken off", () => {
  it.each<[string, readonly [EventRow, EventRow?], Hears, Hears]>([
    ["an invitation", [invited], "organizer", "organizer"],
    [
      "declined already",
      [{ ...invited, attendees: [guest("me", "DECLINED")] }],
      null,
      null,
    ],
    ["called off", [{ ...invited, status: "cancelled" }], null, null],
    [
      "one that came to no mailbox to answer from",
      [{ ...invited, replyMailboxId: null }],
      null,
      null,
    ],
    [
      "Tuesday declined, the series accepted",
      [tuesday(invited, { attendees: [guest("me", "DECLINED")] }), invited],
      null,
      "organizer",
    ],
    [
      "Tuesday accepted, the series declined",
      [
        tuesday(invited, {}),
        { ...invited, attendees: [guest("me", "DECLINED")] },
      ],
      "organizer",
      null,
    ],
    ["the person's own", [own], "guests", "guests"],
    ["with no guests", [{ ...own, attendees: [] }], null, null],
    [
      "a guest on Tuesday only",
      [tuesday(own, {}), { ...own, attendees: [] }],
      "guests",
      "guests",
    ],
    [
      "guests invited from nowhere",
      [
        {
          ...own,
          organizer: { address: "me", name: null, mailboxId: null },
        },
      ],
      null,
      null,
    ],
  ])("%s", (_, [row, series], one, all) => {
    expect(removalNews(row, START + DAY + HOUR, series)).toEqual({
      this: { hears: one, until: START + DAY + HOUR },
      all: { hears: all, until: ENDS },
    });
  });
});
