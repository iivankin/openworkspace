import { describe, expect, it } from "bun:test";

import { dayLead } from "../../worker/reminder-text.ts";

const HOUR = 3_600_000;

describe("dayLead", () => {
  it.each([
    ["at midnight, as the day begins", -30_000, "Today"],
    ["at midnight exactly", 0, "Today"],
    ["6 p.m. the evening before", 6 * HOUR, "Tomorrow"],
    ["9 a.m. the day before", 15 * HOUR, "Tomorrow"],
    ["a day before", 24 * HOUR, "Tomorrow"],
    ["11 p.m. two evenings before", 25 * HOUR, "In 2 days"],
    ["a week before", 7 * 24 * HOUR, "In 7 days"],
  ])("%s", (_, ms, expected) => {
    expect(dayLead(ms)).toBe(expected);
  });
});
