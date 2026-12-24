import { describe, expect, it } from "bun:test";

import { noticesOf } from "../../worker/notices.ts";
import { revised } from "../../worker/scheduling.ts";
import type { EventRow } from "../../worker/schema.ts";
import {
  changedOccurrence,
  changedWhole,
  endedAt,
  split,
  withoutOccurrence,
} from "../../worker/series.ts";
import type { Rows } from "../../worker/series.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Monday, 7 December 2026, 9:00. */
const START = Date.UTC(2026, 11, 7, 9);

const guests = (...names: string[]) =>
  names.map((name) => ({
    address: name,
    name: null,
    status: "NEEDS-ACTION" as const,
  }));

const series: EventRow = {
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
  lastEndAt: null,
  status: "confirmed",
  busy: true,
  sequence: 0,
  reminders: [],
  organizer: { address: "me", name: null, mailboxId: "mbx" },
  attendees: guests("ann", "ben"),
  replyMailboxId: null,
  replyAddress: null,
  davName: null,
  createdAt: 0,
  updatedAt: 0,
};

/** The n-th day's own row: Tuesday is 1. */
const occurrence = (day: number, change: Partial<EventRow>) =>
  ({
    ...series,
    id: `evt_${day}`,
    recurrenceId: START + day * DAY,
    rrule: null,
    startAt: START + day * DAY,
    endAt: START + day * DAY + HOUR,
    ...change,
  }) satisfies EventRow;

/** "CANCEL ann, ben: series -2": the rows by day, and the days the series leaves out. */
const told = (before: Rows, after: Rows) =>
  noticesOf({ before, after }).map(({ method, updated, rows, guests: to }) => {
    const named = rows.map((row) =>
      row.recurrenceId === 0
        ? [
            "series",
            ...row.exdates.map((start) => `-${(start - START) / DAY}`),
          ].join(" ")
        : `day ${(row.recurrenceId - START) / DAY}`
    );

    const what =
      method === "CANCEL" ? "cancelled" : updated ? "updated" : "invited";

    return `${to.map((guest) => guest.address).join(", ")} ${what}: ${named.join(", ")}`;
  });

const late = occurrence(1, { startAt: START + DAY + HOUR });
const withoutBen = occurrence(1, { attendees: guests("ann") });
const withCat = occurrence(1, { attendees: guests("ann", "ben", "cat") });
const onlyCat = occurrence(1, { attendees: guests("cat") });
const dayOnly = occurrence(3, { attendees: guests("cat") });
const lone = { ...series, attendees: [] };

describe("whom a change is news to", () => {
  it.each<[string, Rows, Rows, string[]]>([
    ["made", [], [series], ["ann, ben invited: series"]],
    ["the same again", [series, late], [series, late], []],
    [
      "only its reminders and an answer changed",
      [series],
      [
        {
          ...series,
          reminders: [10],
          attendees: [
            { address: "ann", name: null, status: "ACCEPTED" },
            ...guests("ben"),
          ],
        },
      ],
      [],
    ],
    [
      "renamed, with a changed occurrence",
      [series, late],
      changedWhole([series, late], { ...series, title: "Daily" }),
      ["ann, ben updated: series, day 1"],
    ],
    [
      "renamed, with an occurrence only one more guest is on",
      [series, withCat],
      changedWhole([series, withCat], { ...series, title: "Daily" }),
      ["ann, ben updated: series, day 1", "cat updated: day 1"],
    ],
    [
      "renamed, with an occurrence a guest was taken off",
      [series, withoutBen],
      changedWhole([series, withoutBen], { ...series, title: "Daily" }),
      ["ann updated: series, day 1", "ben updated: series -1"],
    ],
    [
      "a guest swapped for another",
      [series, late],
      changedWhole([series, late], {
        ...series,
        attendees: guests("ann", "cat"),
      }),
      [
        "ben cancelled: series",
        "ann updated: series, day 1",
        "cat invited: series, day 1",
      ],
    ],
    [
      "one occurrence moved",
      [series],
      changedOccurrence([series], START + DAY, late),
      ["ann, ben updated: day 1"],
    ],
    [
      "a guest taken off one occurrence",
      [series],
      changedOccurrence([series], START + DAY, withoutBen),
      ["ben cancelled: day 1", "ann updated: day 1"],
    ],
    [
      "a guest added to one occurrence",
      [series],
      changedOccurrence([series], START + DAY, withCat),
      ["ann, ben updated: day 1", "cat invited: day 1"],
    ],
    [
      "one occurrence deleted",
      [series],
      withoutOccurrence([series], START + 2 * DAY),
      ["ann, ben cancelled: day 2"],
    ],
    [
      "a changed occurrence deleted, with a guest of its own",
      [series, withCat],
      withoutOccurrence([series, withCat], START + DAY),
      ["ann, ben, cat cancelled: day 1"],
    ],
    [
      "ended before a changed occurrence",
      [series, late, dayOnly],
      endedAt([series, late, dayOnly], START + 2 * DAY),
      ["cat cancelled: day 3", "ann, ben updated: series, day 1"],
    ],
    [
      "a guest of the series left on one occurrence",
      [series],
      [{ ...series, attendees: guests("ann") }, late],
      [
        "ben cancelled: series",
        "ann updated: series, day 1",
        "ben updated: day 1",
      ],
    ],
    [
      "deleted, with guests of only some occurrences",
      [series, onlyCat, dayOnly],
      [],
      [
        "ann, ben cancelled: series",
        // One message each: calendars read a single event out of one.
        "cat cancelled: day 1",
        "cat cancelled: day 3",
      ],
    ],
    [
      "one of two occurrences a guest is on deleted",
      [lone, onlyCat, dayOnly],
      withoutOccurrence([lone, onlyCat, dayOnly], START + DAY),
      ["cat cancelled: day 1"],
    ],
  ])("%s", (_name, before, after, expected) => {
    expect(told(before, after).sort()).toEqual([...expected].sort());
  });

  it.each<[string, Rows, Rows, string[]]>([
    [
      "left on an occurrence that didn't change",
      [series, late],
      [{ ...series, attendees: guests("ann") }, late],
      [
        "ben cancelled: series",
        "ann updated: series, day 1",
        "ben updated: day 1",
      ],
    ],
    [
      "asked from another mailbox",
      [series],
      [
        {
          ...series,
          organizer: { address: "team", name: null, mailboxId: "mbx_2" },
        },
      ],
      ["ann, ben updated: series"],
    ],
    [
      "a day left out that the series was never on",
      [series],
      withoutOccurrence([series], START + 40 * DAY),
      [],
    ],
  ])("%s", (_name, before, after, expected) => {
    expect(told(before, after).sort()).toEqual([...expected].sort());
  });

  // [series, changed occurrence] before, and after.
  it.each<[string, [number, number], Partial<EventRow>, [number, number]]>([
    [
      "only a reminder, counted up by the app",
      [0, 3],
      { reminders: [5], sequence: 7 },
      [0, 3],
    ],
    ["renamed", [0, 3], { title: "Daily" }, [1, 3]],
    // Level with the cancellation ben gets, so asked again he takes it.
    ["ben taken off", [0, 3], { attendees: guests("ann") }, [4, 4]],
    ["cat added", [0, 3], { attendees: guests("ann", "ben", "cat") }, [0, 3]],
  ])("SEQUENCE: %s", (_name, [own, other], to, expected) => {
    const master = { ...series, sequence: own };
    const changed = { ...late, sequence: other };

    const { after } = revised({
      before: [master, changed],
      after: [{ ...master, ...to }, changed],
    });

    expect(after.map((row) => row.sequence)).toEqual(expected);
  });

  it("asks guests anew to a series that goes on from an occurrence", () => {
    const accepted = {
      ...series,
      attendees: [{ address: "ann", name: null, status: "ACCEPTED" as const }],
    };

    const [ended, next] = split([accepted], START + 2 * DAY, accepted, "next");

    expect(ended?.after[0]?.attendees[0]?.status).toBe("ACCEPTED");
    expect(next?.after[0]?.attendees[0]?.status).toBe("NEEDS-ACTION");
  });

  it("keeps who invites to an occurrence of a series without guests", () => {
    const alone = { ...series, organizer: null, attendees: [] };

    const after = changedWhole([alone, onlyCat], { ...alone, title: "Daily" });

    expect(after.map((row) => row.organizer?.mailboxId ?? null)).toEqual([
      null,
      "mbx",
    ]);
    expect(told([alone, onlyCat], after)).toEqual(["cat updated: day 1"]);
  });

  it("cancels past the SEQUENCE of a changed occurrence ahead of its series", () => {
    const [notice] = noticesOf({
      before: [series, { ...late, sequence: 4 }],
      after: [],
    });

    expect(notice?.rows.map((row) => row.sequence)).toEqual([5]);
  });
});
