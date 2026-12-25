import { describe, expect, it } from "bun:test";

import {
  formatRule,
  lastStart,
  parseRule,
  shiftRule,
  startsBetween,
} from "../../shared/recurrence.ts";
import { wallClock, zonedToUtc } from "../../shared/time.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

/** The first `n` starts of a series, as UTC ISO strings. */
function firstStarts(
  rrule: string,
  start: string,
  timeZone: string,
  n: number
) {
  const parsed = parseRule(rrule);

  if ("error" in parsed) throw new Error(parsed.error);

  return startsBetween(
    { start: at(start), timeZone, rule: parsed.rule },
    0,
    at("2040-01-01T00:00:00Z")
  )
    .slice(0, n)
    .map(iso);
}

describe("wall-clock times in a zone", () => {
  it.each([
    // An ordinary winter and summer time in Berlin.
    [
      { year: 2026, month: 1, day: 15, hour: 9, minute: 0, second: 0 },
      "Europe/Berlin",
      "2026-01-15T08:00:00.000Z",
    ],
    [
      { year: 2026, month: 7, day: 15, hour: 9, minute: 0, second: 0 },
      "Europe/Berlin",
      "2026-07-15T07:00:00.000Z",
    ],
    // 02:30 on March 29, 2026 never happens in Berlin: it moves forward an hour.
    [
      { year: 2026, month: 3, day: 29, hour: 2, minute: 30, second: 0 },
      "Europe/Berlin",
      "2026-03-29T01:30:00.000Z",
    ],
    // 02:30 on October 25, 2026 happens twice in Berlin: the first one.
    [
      { year: 2026, month: 10, day: 25, hour: 2, minute: 30, second: 0 },
      "Europe/Berlin",
      "2026-10-25T00:30:00.000Z",
    ],
    // New York's spring gap (March 8, 2026).
    [
      { year: 2026, month: 3, day: 8, hour: 2, minute: 15, second: 0 },
      "America/New_York",
      "2026-03-08T07:15:00.000Z",
    ],
    // A zone half an hour off.
    [
      { year: 2026, month: 5, day: 1, hour: 12, minute: 0, second: 0 },
      "Asia/Kolkata",
      "2026-05-01T06:30:00.000Z",
    ],
    [
      { year: 2026, month: 5, day: 1, hour: 0, minute: 0, second: 0 },
      "UTC",
      "2026-05-01T00:00:00.000Z",
    ],
  ] as const)("%o in %s is %s", (clock, zone, expected) => {
    expect(iso(zonedToUtc(clock, zone))).toBe(expected);
  });
});

describe("reading and writing rules", () => {
  it.each([
    ["FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=WEEKLY;BYDAY=MO,WE"],
    ["RRULE:freq=daily;interval=2;count=5", "FREQ=DAILY;INTERVAL=2;COUNT=5"],
    ["FREQ=MONTHLY;BYDAY=-1FR", "FREQ=MONTHLY;BYDAY=-1FR"],
    [
      "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29",
      "FREQ=YEARLY;BYMONTHDAY=29;BYMONTH=2",
    ],
    ["FREQ=DAILY;UNTIL=20261231", "FREQ=DAILY;UNTIL=20261231T235959Z"],
    ["FREQ=WEEKLY;WKST=SU;BYDAY=TU", "FREQ=WEEKLY;BYDAY=TU"],
    ["FREQ=DAILY;INTERVAL=1", "FREQ=DAILY"],
    [
      "FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR",
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
    ],
  ])("%s reads as %s", (input, expected) => {
    const parsed = parseRule(input);

    expect("rule" in parsed ? formatRule(parsed.rule) : parsed.error).toBe(
      expected
    );
  });

  it.each([
    ["", "The rule has no FREQ"],
    ["FREQ=HOURLY", "FREQ=HOURLY isn't supported"],
    ["FREQ=MONTHLY;BYSETPOS=0;BYDAY=MO", "BYSETPOS isn't a list of places"],
    ["FREQ=YEARLY;BYWEEKNO=20", "BYWEEKNO isn't supported"],
    [
      "FREQ=WEEKLY;BYDAY=2MO",
      "A weekday with a number needs a monthly or yearly rule",
    ],
    [
      "FREQ=DAILY;COUNT=3;UNTIL=20261231T000000Z",
      "A rule can't have both COUNT and UNTIL",
    ],
    ["FREQ=DAILY;INTERVAL=0", "INTERVAL must be from 1 to 999"],
    ["FREQ=DAILY;COUNT=9999", "COUNT must be from 1 to 5000"],
    ["FREQ=MONTHLY;BYMONTHDAY=32", "BYMONTHDAY isn't a list of days"],
    ["FREQ=YEARLY;BYMONTH=13", "BYMONTH isn't a list of months"],
    ["FREQ=WEEKLY;BYDAY=XX", "BYDAY isn't a list of weekdays"],
    ["FREQ=DAILY;UNTIL=tomorrow", "UNTIL isn't a date"],
    ["FREQ", "“FREQ” isn't a rule part"],
  ])("%s is refused: %s", (input, expected) => {
    const parsed = parseRule(input);

    expect("error" in parsed ? parsed.error : formatRule(parsed.rule)).toBe(
      expected
    );
  });
});

describe("a series' starts", () => {
  it.each([
    // A daily 9:00 in Berlin keeps 9:00 across the spring change (March 29).
    [
      "FREQ=DAILY;COUNT=3",
      "2026-03-28T08:00:00Z",
      "Europe/Berlin",
      [
        "2026-03-28T08:00:00.000Z",
        "2026-03-29T07:00:00.000Z",
        "2026-03-30T07:00:00.000Z",
      ],
    ],
    // Mondays and Wednesdays from a Wednesday (2026-12-02).
    [
      "FREQ=WEEKLY;BYDAY=MO,WE",
      "2026-12-02T10:00:00Z",
      "UTC",
      [
        "2026-12-02T10:00:00.000Z",
        "2026-12-07T10:00:00.000Z",
        "2026-12-09T10:00:00.000Z",
        "2026-12-14T10:00:00.000Z",
      ],
    ],
    // The last weekday of the month: January 2027 ends on a Sunday.
    [
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      "2026-12-31T10:00:00Z",
      "UTC",
      [
        "2026-12-31T10:00:00.000Z",
        "2027-01-29T10:00:00.000Z",
        "2027-02-26T10:00:00.000Z",
        "2027-03-31T10:00:00.000Z",
      ],
    ],
    // Every other week on Tuesday.
    [
      "FREQ=WEEKLY;INTERVAL=2",
      "2026-12-01T10:00:00Z",
      "UTC",
      [
        "2026-12-01T10:00:00.000Z",
        "2026-12-15T10:00:00.000Z",
        "2026-12-29T10:00:00.000Z",
      ],
    ],
    // Every other week from Sunday on, and the same days with weeks from Monday.
    [
      "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,WE",
      "2026-12-06T10:00:00Z",
      "UTC",
      [
        "2026-12-06T10:00:00.000Z",
        "2026-12-09T10:00:00.000Z",
        "2026-12-20T10:00:00.000Z",
        "2026-12-23T10:00:00.000Z",
      ],
    ],
    [
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,WE",
      "2026-12-06T10:00:00Z",
      "UTC",
      [
        "2026-12-06T10:00:00.000Z",
        "2026-12-16T10:00:00.000Z",
        "2026-12-20T10:00:00.000Z",
        "2026-12-30T10:00:00.000Z",
      ],
    ],
    // The last Friday of each month.
    [
      "FREQ=MONTHLY;BYDAY=-1FR",
      "2026-01-30T15:00:00Z",
      "UTC",
      [
        "2026-01-30T15:00:00.000Z",
        "2026-02-27T15:00:00.000Z",
        "2026-03-27T15:00:00.000Z",
      ],
    ],
    // The second Tuesday.
    [
      "FREQ=MONTHLY;BYDAY=2TU",
      "2026-12-08T09:00:00Z",
      "UTC",
      [
        "2026-12-08T09:00:00.000Z",
        "2027-01-12T09:00:00.000Z",
        "2027-02-09T09:00:00.000Z",
      ],
    ],
    // The 31st skips months that don't have one.
    [
      "FREQ=MONTHLY",
      "2026-01-31T12:00:00Z",
      "UTC",
      [
        "2026-01-31T12:00:00.000Z",
        "2026-03-31T12:00:00.000Z",
        "2026-05-31T12:00:00.000Z",
      ],
    ],
    // The last day of each month.
    [
      "FREQ=MONTHLY;BYMONTHDAY=-1",
      "2026-01-31T12:00:00Z",
      "UTC",
      [
        "2026-01-31T12:00:00.000Z",
        "2026-02-28T12:00:00.000Z",
        "2026-03-31T12:00:00.000Z",
      ],
    ],
    // February 29 every leap year.
    [
      "FREQ=YEARLY",
      "2028-02-29T00:00:00Z",
      "UTC",
      [
        "2028-02-29T00:00:00.000Z",
        "2032-02-29T00:00:00.000Z",
        "2036-02-29T00:00:00.000Z",
      ],
    ],
    // Thanksgiving: the fourth Thursday of November.
    [
      "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH",
      "2026-11-26T17:00:00Z",
      "UTC",
      [
        "2026-11-26T17:00:00.000Z",
        "2027-11-25T17:00:00.000Z",
        "2028-11-23T17:00:00.000Z",
      ],
    ],
    // UNTIL stops it, inclusive.
    [
      "FREQ=DAILY;UNTIL=20261203T100000Z",
      "2026-12-01T10:00:00Z",
      "UTC",
      [
        "2026-12-01T10:00:00.000Z",
        "2026-12-02T10:00:00.000Z",
        "2026-12-03T10:00:00.000Z",
      ],
    ],
    // Weekdays only, from a Friday.
    [
      "FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR",
      "2026-12-04T08:00:00Z",
      "UTC",
      [
        "2026-12-04T08:00:00.000Z",
        "2026-12-07T08:00:00.000Z",
        "2026-12-08T08:00:00.000Z",
      ],
    ],
    // A start the rule wouldn't make is still the first occurrence.
    [
      "FREQ=WEEKLY;BYDAY=MO",
      "2026-12-02T10:00:00Z",
      "UTC",
      [
        "2026-12-02T10:00:00.000Z",
        "2026-12-07T10:00:00.000Z",
        "2026-12-14T10:00:00.000Z",
      ],
    ],
    // New York's 18:00 weekly stays 18:00 when clocks go back (Nov 1, 2026).
    [
      "FREQ=WEEKLY",
      "2026-10-25T22:00:00Z",
      "America/New_York",
      [
        "2026-10-25T22:00:00.000Z",
        "2026-11-01T23:00:00.000Z",
        "2026-11-08T23:00:00.000Z",
      ],
    ],
  ] as const)("%s from %s (%s)", (rrule, start, zone, expected) => {
    expect(firstStarts(rrule, start, zone, expected.length)).toEqual([
      ...expected,
    ]);
  });

  it("a rule that can never match ends", () => {
    expect(
      firstStarts(
        "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30",
        "2026-01-30T10:00:00Z",
        "UTC",
        5
      )
    ).toEqual(["2026-01-30T10:00:00.000Z"]);
  });
});

describe("a long-running series' starts in a range", () => {
  // Started years back: the range is reached without walking from DTSTART,
  // and lands on the same grid.
  it.each([
    [
      "FREQ=DAILY;INTERVAL=3",
      "2012-01-01T08:00:00Z",
      "Europe/Berlin",
      ["2027-03-25T00:00:00Z", "2027-04-05T00:00:00Z"],
      [
        "2027-03-25T08:00:00.000Z",
        "2027-03-28T07:00:00.000Z",
        "2027-03-31T07:00:00.000Z",
        "2027-04-03T07:00:00.000Z",
      ],
    ],
    [
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH",
      "2015-01-05T08:00:00Z",
      "Europe/Berlin",
      ["2027-03-22T00:00:00Z", "2027-04-12T00:00:00Z"],
      ["2027-03-29T07:00:00.000Z", "2027-04-01T07:00:00.000Z"],
    ],
    [
      "FREQ=MONTHLY;BYDAY=-1FR",
      "2010-06-25T16:00:00Z",
      "America/New_York",
      ["2027-01-01T00:00:00Z", "2027-04-01T00:00:00Z"],
      [
        "2027-01-29T17:00:00.000Z",
        "2027-02-26T17:00:00.000Z",
        "2027-03-26T16:00:00.000Z",
      ],
    ],
    [
      "FREQ=MONTHLY;INTERVAL=5;BYMONTHDAY=31",
      "2011-01-31T10:00:00Z",
      "UTC",
      ["2027-01-01T00:00:00Z", "2029-01-01T00:00:00Z"],
      ["2028-07-31T10:00:00.000Z", "2028-12-31T10:00:00.000Z"],
    ],
    [
      "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29",
      "2000-02-29T12:00:00Z",
      "UTC",
      ["2026-01-01T00:00:00Z", "2033-01-01T00:00:00Z"],
      ["2028-02-29T12:00:00.000Z", "2032-02-29T12:00:00.000Z"],
    ],
    // Up to its first start, and before it: none.
    [
      "FREQ=WEEKLY;COUNT=5",
      "2027-05-03T09:00:00Z",
      "UTC",
      ["2027-04-01T00:00:00Z", "2027-05-03T09:00:00Z"],
      [],
    ],
    [
      "FREQ=DAILY",
      "2027-05-03T09:00:00Z",
      "UTC",
      ["2027-03-01T00:00:00Z", "2027-04-01T00:00:00Z"],
      [],
    ],
  ])("%s from %s", (rrule, start, timeZone, [from, to], expected) => {
    const parsed = parseRule(rrule);

    if ("error" in parsed) throw new Error(parsed.error);

    expect(
      startsBetween(
        { start: at(start), timeZone, rule: parsed.rule },
        at(from ?? ""),
        at(to ?? "")
      ).map(iso)
    ).toEqual(expected);
  });
});

describe("a series' last start", () => {
  it.each([
    ["FREQ=DAILY", "2027-01-01T09:00:00Z", null],
    ["FREQ=DAILY;COUNT=3", "2027-01-01T09:00:00Z", "2027-01-03T09:00:00.000Z"],
    [
      "FREQ=WEEKLY;UNTIL=20270120T000000Z",
      "2027-01-01T09:00:00Z",
      "2027-01-15T09:00:00.000Z",
    ],
    // Rarer than the days first looked at before UNTIL.
    [
      "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;UNTIL=20350101T000000Z",
      "2028-02-29T09:00:00Z",
      "2032-02-29T09:00:00.000Z",
    ],
    // Ends before it repeats: the start alone.
    [
      "FREQ=MONTHLY;UNTIL=20270115T000000Z",
      "2027-01-01T09:00:00Z",
      "2027-01-01T09:00:00.000Z",
    ],
    // Millions of days off: found from its end, not counted up to.
    [
      "FREQ=DAILY;UNTIL=99991230T120000Z",
      "2027-01-01T09:00:00Z",
      "9999-12-30T09:00:00.000Z",
    ],
  ] as const)("%s from %s is %s", (rrule, start, expected) => {
    const parsed = parseRule(rrule);

    if ("error" in parsed) throw new Error(parsed.error);

    const last = lastStart({
      start: at(start),
      timeZone: "UTC",
      rule: parsed.rule,
    });

    expect(last === null ? null : iso(last)).toBe(expected);
  });
});

describe("a rule whose series moves to another day", () => {
  it.each([
    // Tuesday 8 December to Wednesday the 9th.
    [
      "FREQ=WEEKLY;BYDAY=TU",
      "2026-12-08",
      "2026-12-09",
      "FREQ=WEEKLY;BYDAY=WE",
    ],
    [
      "FREQ=MONTHLY;BYDAY=2TU",
      "2026-12-08",
      "2026-12-09",
      "FREQ=MONTHLY;BYDAY=2WE",
    ],
    [
      "FREQ=MONTHLY;BYDAY=-1TU",
      "2026-12-29",
      "2026-12-30",
      "FREQ=MONTHLY;BYDAY=-1WE",
    ],
    [
      "FREQ=MONTHLY;BYMONTHDAY=15",
      "2026-12-15",
      "2026-12-16",
      "FREQ=MONTHLY;BYMONTHDAY=16",
    ],
    [
      "FREQ=MONTHLY;BYMONTHDAY=-1",
      "2026-12-31",
      "2026-12-30",
      "FREQ=MONTHLY;BYMONTHDAY=-2",
    ],
    [
      "FREQ=YEARLY;BYMONTHDAY=31;BYMONTH=12",
      "2026-12-31",
      "2027-01-01",
      "FREQ=YEARLY;BYMONTHDAY=1;BYMONTH=1",
    ],
    // Several days, one that isn't the start's, and the same day: as they are.
    [
      "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      "2026-12-11",
      "2026-12-12",
      "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    ],
    [
      "FREQ=WEEKLY;BYDAY=FR",
      "2026-12-08",
      "2026-12-09",
      "FREQ=WEEKLY;BYDAY=FR",
    ],
    [
      "FREQ=WEEKLY;BYDAY=TU",
      "2026-12-08",
      "2026-12-08",
      "FREQ=WEEKLY;BYDAY=TU",
    ],
  ] as const)("%s from %s to %s is %s", (rrule, from, to, expected) => {
    const parsed = parseRule(rrule);

    if ("error" in parsed) throw new Error(parsed.error);

    expect(
      formatRule(
        shiftRule(
          parsed.rule,
          wallClock(at(`${from}T09:00:00Z`), "UTC"),
          wallClock(at(`${to}T09:00:00Z`), "UTC")
        )
      )
    ).toBe(expected);
  });
});
