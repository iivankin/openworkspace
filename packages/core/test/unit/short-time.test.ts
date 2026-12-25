import { expect, test } from "bun:test";

import { parseShortTime } from "../../app/ui/short-time.ts";

test.each([
  ["3pm", "15:00"],
  ["3 PM", "15:00"],
  ["8am", "08:00"],
  ["12am", "00:00"],
  ["12 p.m.", "12:00"],
  ["330p", "15:30"],
  ["15", "15:00"],
  ["9", "09:00"],
  ["930", "09:30"],
  ["1530", "15:30"],
  ["9.15", "09:15"],
  ["3.30 pm", "15:30"],
  ["0", "00:00"],
  [" 2359 ", "23:59"],
  // The field reads these itself.
  ["15:30", null],
  ["3:15pm", null],
  // Not times.
  ["", null],
  ["24", null],
  ["13pm", null],
  ["0am", null],
  ["1575", null],
  ["9.5", null],
  ["12345", null],
  ["noon", null],
])("%p typed as a time is %p", (text, time) => {
  expect(parseShortTime(text)).toBe(time);
});
