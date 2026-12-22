import { describe, expect, it } from "bun:test";

import { availableSlots } from "../../worker/slots.ts";
import type { SlotInput } from "../../worker/slots.ts";

const at = (iso: string) => Date.parse(iso);

/** Times as the host's clock in Berlin shows them, "Mon 09:00". */
const berlin = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    weekday: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);

const nineToFive = [{ start: "09:00", end: "17:00" }];

const base: SlotInput = {
  availability: {
    timeZone: "Europe/Berlin",
    // Monday to Friday.
    weekly: [
      nineToFive,
      nineToFive,
      nineToFive,
      nineToFive,
      nineToFive,
      [],
      [],
    ],
    overrides: {},
  },
  rules: {
    duration: 60,
    interval: 60,
    bufferBefore: 0,
    bufferAfter: 0,
    notice: 0,
    horizon: 60,
    dailyCap: null,
  },
  busy: [],
  bookedPerDay: {},
  // Sunday, December 6, 2026, noon in Berlin.
  now: at("2026-12-06T11:00:00Z"),
  // Monday, December 7, in Berlin.
  from: at("2026-12-06T23:00:00Z"),
  to: at("2026-12-07T23:00:00Z"),
};

const slots = (change: (input: SlotInput) => SlotInput) =>
  availableSlots(change(base)).map(berlin);

describe("booking slots", () => {
  it("offers the host's hours on the hour", () => {
    expect(slots((input) => input)).toEqual([
      "Mon 07, 09:00",
      "Mon 07, 10:00",
      "Mon 07, 11:00",
      "Mon 07, 12:00",
      "Mon 07, 13:00",
      "Mon 07, 14:00",
      "Mon 07, 15:00",
      "Mon 07, 16:00",
    ]);
  });

  it("leaves out busy time, padded by the buffers", () => {
    expect(
      slots((input) => ({
        ...input,
        // 12:00–13:00 Berlin.
        busy: [
          {
            start: at("2026-12-07T11:00:00Z"),
            end: at("2026-12-07T12:00:00Z"),
          },
        ],
        rules: { ...input.rules, bufferBefore: 15, bufferAfter: 15 },
      }))
    ).toEqual([
      "Mon 07, 09:00",
      "Mon 07, 10:00",
      "Mon 07, 14:00",
      "Mon 07, 15:00",
      "Mon 07, 16:00",
    ]);
  });

  it("starts every half hour with a shorter interval", () => {
    expect(
      slots((input) => ({
        ...input,
        availability: {
          ...input.availability,
          overrides: { "2026-12-07": [{ start: "09:00", end: "10:30" }] },
        },
        rules: { ...input.rules, duration: 30, interval: 30 },
      }))
    ).toEqual(["Mon 07, 09:00", "Mon 07, 09:30", "Mon 07, 10:00"]);
  });

  it("keeps the notice", () => {
    expect(
      slots((input) => ({
        ...input,
        // Monday 10:20 Berlin, two hours' notice.
        now: at("2026-12-07T09:20:00Z"),
        rules: { ...input.rules, notice: 120 },
      }))
    ).toEqual([
      "Mon 07, 13:00",
      "Mon 07, 14:00",
      "Mon 07, 15:00",
      "Mon 07, 16:00",
    ]);
  });

  it("stops at the horizon", () => {
    expect(
      slots((input) => ({
        ...input,
        to: at("2026-12-09T23:00:00Z"),
        // One day ahead of Sunday noon: Monday only, until noon.
        rules: { ...input.rules, horizon: 1 },
      }))
    ).toEqual(["Mon 07, 09:00", "Mon 07, 10:00", "Mon 07, 11:00"]);
  });

  it("offers nothing on a full day", () => {
    expect(
      slots((input) => ({
        ...input,
        bookedPerDay: { "2026-12-07": 2 },
        rules: { ...input.rules, dailyCap: 2 },
      }))
    ).toEqual([]);
  });

  it("offers nothing on a day off", () => {
    expect(
      slots((input) => ({
        ...input,
        availability: {
          ...input.availability,
          overrides: { "2026-12-07": [] },
        },
      }))
    ).toEqual([]);
  });

  it("keeps the hours on the day clocks change", () => {
    expect(
      availableSlots({
        ...base,
        availability: {
          ...base.availability,
          weekly: [[], [], [], [], [], [], [{ start: "09:00", end: "11:00" }]],
        },
        now: at("2026-03-20T00:00:00Z"),
        // Sunday, March 29, 2026: Berlin moves to summer time at 02:00.
        from: at("2026-03-28T23:00:00Z"),
        to: at("2026-03-29T22:00:00Z"),
      }).map((ms) => new Date(ms).toISOString())
    ).toEqual(["2026-03-29T07:00:00.000Z", "2026-03-29T08:00:00.000Z"]);
  });
});
