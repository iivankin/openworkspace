import { describe, expect, it } from "bun:test";

import { initials } from "../../app/mail/format.ts";

describe("initials", () => {
  it.each([
    ["Kate Morgan", "KM"],
    ["kate anne morgan", "KM"],
    ["Kate", "K"],
    ["kate@demo.example", "K"],
    ["Kate Morgan (Sales Team)", "KM"],
    ["Kate Morgan +2", "KM"],
    ['"Kate Morgan"', "KM"],
    ["🎉 Kate Morgan", "KM"],
    ["Иван Петров", "ИП"],
    ["(Sales)", "S"],
    ["+381 11 555", "15"],
    ["", "?"],
    ["***", "?"],
  ])("%s → %s", (name, letters) => {
    expect(initials(name)).toBe(letters);
  });
});
