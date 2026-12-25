import { describe, expect, test } from "bun:test";

import { icsParts, readIcsFile } from "../../import/calendar/ics.ts";
import { rruleOf } from "../../import/calendar/microsoft.ts";

const HOUR = 3_600_000;
const noEnd = { type: "noEnd" };

describe("Microsoft's recurrences", () => {
  test.each<[string, Parameters<typeof rruleOf>, string]>([
    [
      "every other day, ten times",
      [
        {
          pattern: { type: "daily", interval: 2 },
          range: { type: "numbered", numberOfOccurrences: 10 },
        },
        0,
      ],
      "RRULE:FREQ=DAILY;INTERVAL=2;COUNT=10",
    ],
    [
      "weekly, its last day ending where the series is, west of UTC",
      [
        {
          pattern: {
            type: "weekly",
            interval: 1,
            daysOfWeek: ["monday", "thursday"],
            firstDayOfWeek: "sunday",
          },
          range: { type: "endDate", endDate: "2027-06-30" },
        },
        -7 * HOUR,
      ],
      "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH;WKST=SU;UNTIL=20270701T065959Z",
    ],
    [
      "monthly on a day",
      [
        {
          pattern: { type: "absoluteMonthly", interval: 3, dayOfMonth: 15 },
          range: noEnd,
        },
        0,
      ],
      "RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15",
    ],
    [
      "the last weekday of a month",
      [
        {
          pattern: {
            type: "relativeMonthly",
            interval: 1,
            daysOfWeek: ["monday", "tuesday", "wednesday"],
            index: "last",
          },
          range: noEnd,
        },
        0,
      ],
      "RRULE:FREQ=MONTHLY;INTERVAL=1;BYDAY=MO,TU,WE;BYSETPOS=-1",
    ],
    [
      "yearly on a date",
      [
        {
          pattern: {
            type: "absoluteYearly",
            interval: 1,
            month: 12,
            dayOfMonth: 24,
          },
          range: noEnd,
        },
        0,
      ],
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=12;BYMONTHDAY=24",
    ],
    [
      "yearly on the second Sunday of May",
      [
        {
          pattern: {
            type: "relativeYearly",
            interval: 1,
            month: 5,
            daysOfWeek: ["sunday"],
            index: "second",
          },
          range: noEnd,
        },
        0,
      ],
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=5;BYDAY=SU;BYSETPOS=2",
    ],
  ])("%s", (_, input, rule) => {
    expect(rruleOf(...input)).toBe(rule);
  });
});

describe(".ics files", () => {
  test("are taken apart without tasks and attachments, their zones in every part", () => {
    const file = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "X-WR-CALNAME:Work\\, and a na",
      " me on two lines",
      "BEGIN:VTIMEZONE",
      "TZID:Office",
      "BEGIN:STANDARD",
      "TZOFFSETTO:+0100",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:1",
      "ATTACH;ENCODING=BASE64;VALUE=BINARY:AAAA",
      " BBBB",
      "BEGIN:VALARM",
      "TRIGGER:-PT5M",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VTODO",
      "UID:task",
      "END:VTODO",
      "END:VCALENDAR",
      "",
    ].join("\r\n");

    const frame = [
      "VERSION:2.0",
      "BEGIN:VTIMEZONE",
      "TZID:Office",
      "BEGIN:STANDARD",
      "TZOFFSETTO:+0100",
      "END:STANDARD",
      "END:VTIMEZONE",
    ];

    const event = [
      "BEGIN:VEVENT",
      "UID:1",
      "BEGIN:VALARM",
      "TRIGGER:-PT5M",
      "END:VALARM",
      "END:VEVENT",
    ];

    expect(readIcsFile(file)).toEqual([
      { name: "Work, and a name on two lines", frame, events: [event] },
    ]);

    const parts = icsParts({
      name: null,
      frame,
      events: Array.from({ length: 501 }, () => event),
    });

    expect(parts.map((part) => part.split("BEGIN:VEVENT").length - 1)).toEqual([
      500, 1,
    ]);
    expect(parts[1]).toBe(
      ["BEGIN:VCALENDAR", ...frame, ...event, "END:VCALENDAR", ""].join("\r\n")
    );
  });

  test.each([
    ["a web page", "<!doctype html><p>Sign in</p>"],
    ["an empty file", ""],
    ["a contact", "BEGIN:VCARD\r\nEND:VCARD\r\n"],
  ])("isn't one: %s", (_, text) => {
    expect(readIcsFile(text)).toBeNull();
  });
});
