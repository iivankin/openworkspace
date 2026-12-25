import { expect, test } from "bun:test";

import { describeRule } from "../../shared/rule-text.ts";

test("a day's place in its month", () => {
  const cases: [string, string][] = [
    ["FREQ=MONTHLY;BYDAY=-1FR", "Every month on the last Friday"],
    [
      "FREQ=MONTHLY;BYDAY=1MO,3WE",
      "Every month on the first Monday and the third Wednesday",
    ],
    ["FREQ=WEEKLY;BYDAY=MO,WE", "Every week on Monday and Wednesday"],
    [
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      "Every month on the last weekday",
    ],
    [
      "FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=1",
      "Every month on the first weekend day",
    ],
    [
      "FREQ=MONTHLY;BYDAY=TU,TH;BYSETPOS=2,-2",
      "Every month on the second Tuesday or Thursday and the second last Tuesday or Thursday",
    ],
  ];

  for (const [rrule, expected] of cases) {
    expect(describeRule({ rrule, allDay: false, timeZone: "UTC" })).toBe(
      expected
    );
  }
});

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
