const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const pad = (n: number, length = 2) => String(n).padStart(length, "0");

/** The month (from 1) that "Dec", "dec." or "december" names; 0 for none. */
const monthOf = (name: string) =>
  name.length < 3
    ? 0
    : monthNames.findIndex((month) =>
        month.startsWith(name.toLowerCase().replace(/^sept$/u, "sep"))
      ) + 1;

/** The day, month and year (null when left out) a short date gives; null for anything else. */
function partsOf(text: string, dayFirst: boolean) {
  const numbers =
    /^(\d{1,2})([./-])(\d{1,2})(?:\2(\d{4}|\d{2})?)?$/u.exec(text) ?? null;

  if (numbers) {
    const [, first, , second, year] = numbers;

    return {
      day: Number(dayFirst ? first : second),
      month: Number(dayFirst ? second : first),
      year,
    };
  }

  const words =
    /^(?:(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?|([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?)(?:,?\s+(\d{4}|\d{2}))?$/iu.exec(
      text
    );

  return words
    ? {
        day: Number(words[1] ?? words[4]),
        month: monthOf(words[2] ?? words[3] ?? ""),
        year: words[5],
      }
    : null;
}

/**
 * A date typed the short way, as "2026-05-06": "5/6/26", "5/6", "6 May" or
 * "May 6, 2026". Without a year it's this one's or the next's, whichever is
 * nearer to `today`. Null for anything else.
 */
export function parseShortDate(
  text: string,
  { dayFirst, today }: { dayFirst: boolean; today: string }
) {
  const typed = partsOf(text.trim(), dayFirst);

  if (!typed) return null;

  const dateIn = (year: number) => {
    const date = new Date(Date.UTC(year, typed.month - 1, typed.day));

    return date.getUTCMonth() === typed.month - 1 &&
      date.getUTCDate() === typed.day
      ? date.getTime()
      : null;
  };

  const now = Date.parse(today);
  const thisYear = new Date(now).getUTCFullYear();

  const [found = null] = (
    typed.year === undefined
      ? [thisYear, thisYear + 1]
      : [Number(typed.year.length === 2 ? `20${typed.year}` : typed.year)]
  )
    .flatMap((year) => dateIn(year) ?? [])
    .sort((a, b) => Math.abs(a - now) - Math.abs(b - now));

  if (found === null) return null;
  const date = new Date(found);

  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}
