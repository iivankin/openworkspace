import { expect, test } from "bun:test";

import { parseShortDate } from "../../app/ui/short-date.ts";

const today = "2026-12-25";

test.each([
  ["5/6/27", "2027-05-06"],
  ["5/6", "2027-05-06"],
  ["12/20", "2026-12-20"],
  ["1/2", "2027-01-02"],
  ["5-6-2027", "2027-05-06"],
  ["May 6", "2027-05-06"],
  ["6 may", "2027-05-06"],
  ["Sept 9th, 2028", "2028-09-09"],
  ["Dec. 31", "2026-12-31"],
  ["2/29", null],
  ["2/29/28", "2028-02-29"],
  ["13/5", null],
  ["ma 6", null],
  ["May", null],
  ["May 32", null],
  ["5", null],
  ["5/6-27", null],
  ["tomorrow", null],
  ["", null],
])("%p typed as a date is %p", (text, date) => {
  expect(parseShortDate(text, { dayFirst: false, today })).toBe(date);
});

test.each([
  ["5/6/27", "2027-06-05"],
  ["6.5.", "2027-05-06"],
  ["24.12", "2026-12-24"],
])("%p, the day first, is %p", (text, date) => {
  expect(parseShortDate(text, { dayFirst: true, today })).toBe(date);
});
