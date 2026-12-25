/** How a repeat rule reads in words: on screen, and in the mail to guests. */
import { indexOfWeekday, parseRule } from "./recurrence.ts";

export const dayNames = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export const ordinals = ["first", "second", "third", "fourth", "fifth"];

const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const list = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function dayText(entry: string) {
  const match = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/u.exec(entry);

  if (!match) return entry;

  const name = dayNames[indexOfWeekday(match[2])] ?? entry;

  if (match[1] === undefined) return name;
  const nth = Number(match[1]);

  return nth === -1
    ? `the last ${name}`
    : `the ${ordinals[nth - 1] ?? `${nth}th`} ${name}`;
}

/** The days a rule names together: "weekday", "weekend day", "day". */
const dayGroups = new Map([
  ["FR,MO,TH,TU,WE", "weekday"],
  ["SA,SU", "weekend day"],
  ["FR,MO,SA,SU,TH,TU,WE", "day"],
]);

/** "the last weekday", for the days BYSETPOS picks of BYDAY's. */
function placedText(byDay: readonly string[], places: readonly number[]) {
  const group =
    dayGroups.get([...byDay].sort().join(",")) ??
    new Intl.ListFormat("en", { type: "disjunction" }).format(
      byDay.map(dayText)
    );

  return list(
    places.map((place) =>
      place === -1
        ? `the last ${group}`
        : place < 0
          ? `the ${ordinals[-place - 1] ?? `${-place}th`} last ${group}`
          : `the ${ordinals[place - 1] ?? `${place}th`} ${group}`
    )
  );
}

/** The last day of a rule, as the event's own zone has it. */
const untilText = (until: number, timeZone: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium" }).format(
    until
  );

/** "Every 2 weeks on Monday and Wednesday, 10 times", its last day as `locale` writes it. */
export function describeRule(
  {
    rrule,
    allDay,
    timeZone,
  }: {
    readonly rrule: string;
    readonly allDay: boolean;
    readonly timeZone: string;
  },
  locale?: string
) {
  const parsed = parseRule(rrule);

  if ("error" in parsed) return "Repeats";
  const { rule } = parsed;

  const unit = {
    DAILY: "day",
    WEEKLY: "week",
    MONTHLY: "month",
    YEARLY: "year",
  }[rule.freq];

  const every =
    rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;

  const parts = [every];

  if (rule.byDay.length > 0) {
    parts.push(
      `on ${rule.bySetPos.length > 0 ? placedText(rule.byDay, rule.bySetPos) : list(rule.byDay.map(dayText))}`
    );
  }

  if (rule.byMonthDay.length > 0) {
    parts.push(`on day ${list(rule.byMonthDay.map(String))}`);
  }

  if (rule.byMonth.length > 0) {
    parts.push(
      `in ${list(rule.byMonth.map((month) => monthNames[month - 1] ?? String(month)))}`
    );
  }

  let text = parts.join(" ");

  if (rule.count !== null) {
    text += rule.count === 1 ? ", once" : `, ${rule.count} times`;
  }

  if (rule.until !== null) {
    text += `, until ${untilText(rule.until, allDay ? "UTC" : timeZone, locale)}`;
  }

  return text;
}
