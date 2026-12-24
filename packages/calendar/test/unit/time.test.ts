import { describe, expect, it } from "bun:test";

import { parseInstant } from "../../shared/time.ts";

describe("parseInstant", () => {
  it.each([
    ["2026-12-08T14:00:00+01:00", "Asia/Tokyo", "2026-12-08T13:00:00.000Z"],
    ["2026-12-08T14:00-0330", "Asia/Tokyo", "2026-12-08T17:30:00.000Z"],
    ["2026-12-08T14:00:00Z", "Asia/Tokyo", "2026-12-08T14:00:00.000Z"],
    ["2026-12-08T14:00:00.000Z", "Asia/Tokyo", "2026-12-08T14:00:00.000Z"],
    ["2026-12-08T14:00:00", "Asia/Tokyo", "2026-12-08T05:00:00.000Z"],
    ["2026-12-08T14:00", "Asia/Tokyo", "2026-12-08T05:00:00.000Z"],
    ["2026-12-08 14:00", "Asia/Tokyo", "2026-12-08T05:00:00.000Z"],
    // Its offset is the day's, not today's.
    ["2026-07-08T14:00:00", "Europe/Berlin", "2026-07-08T12:00:00.000Z"],
    ["2026-12-08T14:00:00", "Europe/Berlin", "2026-12-08T13:00:00.000Z"],
    ["2026-12-08", "America/New_York", "2026-12-08T05:00:00.000Z"],
  ])("%s in %s", (value, zone, expected) => {
    expect(new Date(parseInstant(value, zone) ?? 0).toISOString()).toBe(
      expected
    );
  });

  it.each(["", "tomorrow", "2026-13-08T14:00:00", "2026-12-08T25:00:00"])(
    "“%s” is none",
    (value) => {
      expect(parseInstant(value, "UTC")).toBeNull();
    }
  );
});
