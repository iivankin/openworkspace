import { expect, test } from "bun:test";

import { describeRule } from "../../app/repeat.ts";

test("a rule's last day is the event's own, wherever it is read", () => {
  const cases: [string, boolean, string, string][] = [
    // 10 p.m. on the 14th in New York is the 15th in UTC.
    [
      "FREQ=DAILY;UNTIL=20270115T030000Z",
      false,
      "America/New_York",
      "Every day, until Jan 14, 2027",
    ],
    [
      "FREQ=DAILY;UNTIL=20270114T220000Z",
      false,
      "Asia/Tokyo",
      "Every day, until Jan 15, 2027",
    ],
    // All-day events have days, not instants.
    [
      "FREQ=WEEKLY;UNTIL=20270115T000000Z",
      true,
      "America/New_York",
      "Every week, until Jan 15, 2027",
    ],
  ];

  for (const [rrule, allDay, timeZone, expected] of cases) {
    expect(describeRule({ rrule, allDay, timeZone })).toBe(expected);
  }
});
