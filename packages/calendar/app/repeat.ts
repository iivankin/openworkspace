/** The editor's Repeat choices, and how a rule reads in words. */
import { dateLocale } from "@open-workspace/core/ui/date-locale";

import type { Occurrence } from "../shared/api";
import { formatRule, weekdays } from "../shared/recurrence";
import type { RecurrenceRule } from "../shared/recurrence";
import { dayNames, describeRule, ordinals } from "../shared/rule-text";
import { weekdayOf } from "./dates";

const yearDay = new Intl.DateTimeFormat(dateLocale, {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
});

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
  bySetPos: [],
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
    ["yearly", `Every year on ${yearDay.format(day)}`],
  ];

  if (occurrence && rrule !== null && presetOf(rrule, day) === "custom") {
    options.push([
      "custom",
      describeRule({ ...occurrence, rrule }, dateLocale),
    ]);
  }

  return options;
}
