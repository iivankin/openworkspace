/** The editor's Repeat choices, and how a rule reads in words. */
import type { Occurrence } from "../shared/api";
import {
  formatRule,
  indexOfWeekday,
  parseRule,
  weekdays,
} from "../shared/recurrence";
import type { RecurrenceRule } from "../shared/recurrence";
import { weekdayOf } from "./dates";

export const repeatPresets = [
  "none",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "monthlyNth",
  "yearly",
] as const;

export type RepeatPreset = (typeof repeatPresets)[number] | "custom";

/** The preset a select's value names; any other is "custom" (the rule the event has). */
export const presetFrom = (value: string) =>
  repeatPresets.find((preset) => preset === value) ?? "custom";

const dayNames = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const ordinals = ["first", "second", "third", "fourth", "fifth"];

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

/** The start day's place in its month: the 2nd Tuesday is "2TU", a last one "-1TU". */
function nthOf(day: number) {
  const date = new Date(day);
  const nth = Math.ceil(date.getUTCDate() / 7);

  const length = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)
  ).getUTCDate();

  const code = weekdays[weekdayOf(day)] ?? "MO";

  return nth === 5 || date.getUTCDate() + 7 > length
    ? { code: `-1${code}`, text: `last ${dayNames[weekdayOf(day)]}` }
    : {
        code: `${nth}${code}`,
        text: `${ordinals[nth - 1]} ${dayNames[weekdayOf(day)]}`,
      };
}

const base: RecurrenceRule = {
  freq: "DAILY",
  interval: 1,
  byDay: [],
  byMonthDay: [],
  byMonth: [],
  count: null,
  until: null,
  weekStart: 0,
};

/** The RRULE a preset makes for an event starting on `day` (a wall midnight). */
export function ruleOf(
  preset: RepeatPreset,
  day: number,
  current: string | null
) {
  switch (preset) {
    case "none": {
      return null;
    }

    case "custom": {
      return current;
    }

    case "daily": {
      return formatRule(base);
    }

    case "weekdays": {
      return formatRule({
        ...base,
        freq: "WEEKLY",
        byDay: ["MO", "TU", "WE", "TH", "FR"],
      });
    }

    case "weekly": {
      return formatRule({
        ...base,
        freq: "WEEKLY",
        byDay: [weekdays[weekdayOf(day)] ?? "MO"],
      });
    }

    case "monthly": {
      return formatRule({
        ...base,
        freq: "MONTHLY",
        byMonthDay: [new Date(day).getUTCDate()],
      });
    }

    case "monthlyNth": {
      return formatRule({ ...base, freq: "MONTHLY", byDay: [nthOf(day).code] });
    }

    case "yearly": {
      return formatRule({ ...base, freq: "YEARLY" });
    }

    default: {
      return preset satisfies never;
    }
  }
}

/** The preset an event's rule is, or "custom" for one the presets don't make. */
export function presetOf(rrule: string | null, day: number) {
  if (rrule === null) return "none";

  return (
    repeatPresets.find((preset) => ruleOf(preset, day, null) === rrule) ??
    "custom"
  );
}

/** The Repeat field's choices for an event starting on `day`. */
export function repeatOptions(day: number, occurrence: Occurrence | null) {
  const rrule = occurrence?.rrule ?? null;

  const options: (readonly [string, string])[] = [
    ["none", "Doesn't repeat"],
    ["daily", "Every day"],
    ["weekdays", "Every weekday (Monday to Friday)"],
    ["weekly", `Every week on ${dayNames[weekdayOf(day)]}`],
    ["monthly", `Every month on day ${new Date(day).getUTCDate()}`],
    ["monthlyNth", `Every month on the ${nthOf(day).text}`],
    [
      "yearly",
      `Every year on ${monthNames[new Date(day).getUTCMonth()]} ${new Date(day).getUTCDate()}`,
    ],
  ];

  if (occurrence && rrule !== null && presetOf(rrule, day) === "custom") {
    options.push(["custom", describeRule({ ...occurrence, rrule })]);
  }

  return options;
}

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
    ? `last ${name}`
    : `${ordinals[nth - 1] ?? `${nth}th`} ${name}`;
}

/** The last day of a rule, as the event's own zone has it. */
const untilText = (until: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium" }).format(
    until
  );

/** "Every 2 weeks on Monday and Wednesday, 10 times", for the event's details. */
export function describeRule({
  rrule,
  allDay,
  timeZone,
}: {
  readonly rrule: string;
  readonly allDay: boolean;
  readonly timeZone: string;
}) {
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

  if (rule.byDay.length > 0) parts.push(`on ${list(rule.byDay.map(dayText))}`);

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
    text += `, until ${untilText(rule.until, allDay ? "UTC" : timeZone)}`;
  }

  return text;
}
