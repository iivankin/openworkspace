import { expect, test } from "bun:test";

import { upNext } from "../../app/dates.ts";
import { HOUR, occurrence } from "../play/calendar.fixture.ts";

const at = (
  title: string,
  start: number,
  end: number,
  more: Partial<ReturnType<typeof occurrence>> = {}
) =>
  occurrence({
    title,
    key: title,
    start: start * HOUR,
    end: end * HOUR,
    ...more,
  });

test("what's on now or starts next", () => {
  // At 12:00 in UTC.
  const cases: [string, ReturnType<typeof at>[], string[]][] = [
    ["nothing", [], []],
    ["over at noon", [at("a", 11, 12)], []],
    ["the next, not the one after", [at("b", 15, 16), at("a", 13, 14)], ["a"]],
    ["two at once", [at("a", 13, 14), at("b", 13, 15)], ["a", "b"]],
    [
      "all that's on, not what follows",
      [at("a", 11, 13), at("b", 12, 14), at("c", 13, 14)],
      ["a", "b"],
    ],
    [
      "not declined, unanswered, maybe or cancelled",
      [
        at("a", 13, 14, { answer: "DECLINED" }),
        at("b", 13, 14, { answer: "NEEDS-ACTION" }),
        at("c", 13, 14, { answer: "TENTATIVE" }),
        at("d", 13, 14, { status: "cancelled" }),
        at("e", 14, 15, { answer: "ACCEPTED" }),
      ],
      ["e"],
    ],
    [
      "not what takes days",
      [at("a", 0, 24, { allDay: true }), at("b", 10, 30), at("c", 23, 24)],
      ["c"],
    ],
  ];

  for (const [name, events, keys] of cases) {
    expect([name, [...upNext(events, 12 * HOUR, "UTC")]]).toEqual([name, keys]);
  }
});
