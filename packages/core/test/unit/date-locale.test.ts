import { expect, test } from "bun:test";

import { dateLocaleFor } from "../../app/ui/date-locale.ts";

test.each([
  ["ru-RU", false, "Friday 25 December at 15:05"],
  ["de", false, "Friday 25 December at 15:05"],
  ["hi-IN", true, "Friday 25 December at 3:05 pm"],
])("dates on a %p device are in English, by its clock", (own, twelve, text) => {
  const format = new Intl.DateTimeFormat(dateLocaleFor(own, twelve), {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "numeric",
    minute: "2-digit",
  });

  expect(format.format(new Date(2026, 11, 25, 15, 5))).toBe(text);
});

test.each(["en-US", "en-GB", "en"])("a device in %p keeps its own", (own) => {
  expect(dateLocaleFor(own, true)).toBeUndefined();
});
