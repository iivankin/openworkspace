import { expect, test } from "bun:test";

import {
  HOUR_PX,
  inAllDayRow,
  placeDay,
  stackWeek,
  upNext,
} from "../../app/dates.ts";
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
      [at("a", 0, 24, { allDay: true }), at("b", 10, 40), at("c", 23, 24)],
      ["c"],
    ],
  ];

  for (const [name, events, keys] of cases) {
    expect([name, [...upNext(events, 12 * HOUR, "UTC")]]).toEqual([name, keys]);
  }
});

test("a week's all-day events keep one row through their days", () => {
  const day = 24 * HOUR;
  const days = [0, 1, 2, 3, 4, 5, 6].map((n) => n * day);

  const bar = (item: string, from: number, to: number) => ({
    item,
    start: from * day,
    end: to * day,
    bar: true,
  });

  const timed = (item: string, on: number, hour: number) => ({
    item,
    start: on * day + hour * HOUR,
    end: on * day + (hour + 1) * HOUR,
    bar: false,
  });

  expect(
    stackWeek(days, [
      timed("late", 1, 15),
      timed("early", 1, 9),
      timed("alone", 4, 9),
      bar("offsite", 1, 3),
      bar("holiday", -2, 2),
      bar("sprint", 2, 9),
      bar("one day", 4, 5),
    ])
  ).toEqual([
    ["holiday"],
    ["holiday", "offsite", "early", "late"],
    ["sprint", "offsite"],
    ["sprint"],
    ["sprint", "one day", "alone"],
    ["sprint"],
    ["sprint"],
  ]);

  // A timed event takes the row a bar beside it left free.
  expect(
    stackWeek(days, [bar("a", 0, 2), bar("b", 1, 4), timed("c", 2, 9)]).slice(
      0,
      5
    )
  ).toEqual([["a"], ["a", "b"], ["c", "b"], [null, "b"], []]);
});

test("a bar across its days, or a block in their hours", () => {
  const cases: [string, ReturnType<typeof at>, boolean][] = [
    ["an all-day event", at("a", 0, 24, { allDay: true }), true],
    ["an hour", at("a", 9, 10), false],
    ["a night's work", at("a", 23, 27), false],
    ["until midnight", at("a", 20, 24), false],
    ["midnight to midnight", at("a", 0, 24), false],
    ["a day and a night", at("a", 9, 40), true],
    ["exactly a day, from noon", at("a", 12, 36), true],
  ];

  for (const [name, event, bar] of cases) {
    expect([name, inAllDayRow(event, event)]).toEqual([name, bar]);
  }
});

test("a day's events side by side, in minutes of its column", () => {
  type Shown = [
    item: string,
    top: number,
    height: number,
    column: number,
    columns: number,
  ];

  const minutes = (px: number) => Math.round((px / HOUR_PX) * 60);

  // Hours of the day in, minutes from its midnight out.
  const cases: [string, [string, number, number][], Shown[]][] = [
    ["one", [["a", 9, 10]], [["a", 540, 60, 0, 1]]],
    [
      "two at once",
      [
        ["a", 9, 10],
        ["b", 9.5, 11],
      ],
      [
        ["a", 540, 60, 0, 2],
        ["b", 570, 90, 1, 2],
      ],
    ],
    ["a short one is readable", [["a", 9, 9.25]], [["a", 540, 20, 0, 1]]],
    [
      "quarters one after another share a column",
      [
        ["a", 9, 9.25],
        ["b", 9.25, 9.5],
        ["c", 9.5, 10],
      ],
      [
        ["a", 540, 15, 0, 1],
        ["b", 555, 15, 0, 1],
        ["c", 570, 30, 0, 1],
      ],
    ],
    [
      "the evening before's, and one into the next day",
      [
        ["a", -1, 2],
        ["b", 23, 27],
      ],
      [
        ["a", 0, 120, 0, 1],
        ["b", 1380, 60, 0, 1],
      ],
    ],
  ];

  for (const [name, events, expected] of cases) {
    const { placed } = placeDay(
      events.map(([item, start, end]) => ({
        item,
        start: start * HOUR,
        end: end * HOUR,
      })),
      0
    );

    expect([
      name,
      placed.map(({ item, top, height, column, columns }) => [
        item,
        minutes(top),
        minutes(height),
        column,
        columns,
      ]),
    ]).toEqual([name, expected]);
  }
});
