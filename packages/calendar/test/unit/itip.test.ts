import { expect, test } from "bun:test";

import { when } from "../../worker/itip.ts";

test("a mail names the year of an event that isn't in this one", () => {
  const now = Date.UTC(2026, 11, 20);
  const utc = (...at: [number, number, number, number?]) => Date.UTC(...at);

  const cases: [number, number, boolean, string][] = [
    [
      utc(2026, 11, 22, 9),
      utc(2026, 11, 22, 10),
      false,
      "Tue, Dec 22, 09:00 – 10:00 UTC",
    ],
    [
      utc(2027, 10, 17, 9),
      utc(2027, 10, 17, 10),
      false,
      "Wed, Nov 17, 2027, 09:00 – 10:00 UTC",
    ],
    [
      utc(2026, 11, 22, 22),
      utc(2026, 11, 23, 1),
      false,
      "Tue, Dec 22, 22:00 – Wed, Dec 23, 01:00 UTC",
    ],
    [utc(2026, 11, 31), utc(2027, 0, 1), true, "Thu, Dec 31 (all day)"],
    [
      utc(2026, 11, 30),
      utc(2027, 0, 3),
      true,
      "Wed, Dec 30, 2026 – Sat, Jan 2, 2027 (all day)",
    ],
  ];

  for (const [start, end, allDay, expected] of cases) {
    expect(when({ start, end, allDay, timeZone: "UTC" }, now)).toBe(expected);
  }
});
