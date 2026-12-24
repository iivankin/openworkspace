import { expect, test } from "bun:test";

import { guestList } from "../../app/guests.ts";

const guest = (address: string, name: string | null = null) => ({
  address,
  name,
});

test("the guests a typed or pasted list names", () => {
  const cases: [string, ReturnType<typeof guest>[]][] = [
    ["", []],
    [" , ; ", []],
    [
      "a@x.com, b@x.com;c@x.com d@x.com\ne@x.com",
      "abcde".split("").map((name) => guest(`${name}@x.com`)),
    ],
    ["Kate Morgan <kate@x.com>", [guest("kate@x.com", "Kate Morgan")]],
    [
      '"Morgan, Kate" <kate@x.com>, Sam <sam@x.com>',
      [guest("kate@x.com", "Morgan, Kate"), guest("sam@x.com", "Sam")],
    ],
    ["a@x.com Sam <sam@x.com>", [guest("a@x.com"), guest("sam@x.com", "Sam")]],
    ["<a@x.com>", [guest("a@x.com")]],
    ["a@x.com <a@x.com>", [guest("a@x.com")]],
    ["a@x.com, Ann <A@x.com>", [guest("A@x.com", "Ann")]],
    ["not-an-address", [guest("not-an-address")]],
  ];

  for (const [value, expected] of cases) {
    expect([value, guestList(value)]).toEqual([value, expected]);
  }
});
