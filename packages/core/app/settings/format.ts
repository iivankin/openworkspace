/** Plain-words readings of what the account endpoints return. */

/** A browser and system from a User-Agent, and whether it's a phone or tablet. */
import { dateLocale } from "../ui/date-locale.ts";

export function sessionDevice(userAgent: string | null) {
  if (!userAgent) return { label: "Unknown device", mobile: false };
  const mobile = /Android|iPhone|iPad|Mobile/u.test(userAgent);

  const browser = /Edg(?:e|A|iOS)?\//u.test(userAgent)
    ? "Edge"
    : /(?:Chrome|CriOS)\//u.test(userAgent)
      ? "Chrome"
      : /(?:Firefox|FxiOS)\//u.test(userAgent)
        ? "Firefox"
        : /Safari\//u.test(userAgent)
          ? "Safari"
          : "Browser";

  const platform = /iPhone/u.test(userAgent)
    ? "iPhone"
    : /iPad/u.test(userAgent)
      ? "iPad"
      : /Android/u.test(userAgent)
        ? "Android"
        : /Windows/u.test(userAgent)
          ? "Windows"
          : /Macintosh|Mac OS X/u.test(userAgent)
            ? "macOS"
            : /Linux/u.test(userAgent)
              ? "Linux"
              : "unknown OS";

  return { label: `${browser} on ${platform}`, mobile };
}

// In English, like the page around them.
const regionNames =
  "DisplayNames" in Intl
    ? new Intl.DisplayNames("en", { type: "region" })
    : null;

function countryName(country: string) {
  const code = country.toUpperCase();

  // Cloudflare uses these non-ISO country codes for Tor and unknown origins.
  if (code === "T1") return "Tor";

  if (code === "XX") return "Unknown location";

  try {
    return regionNames?.of(code) ?? country;
  } catch {
    return country;
  }
}

/** "Lisbon, Lisbon, PT" → "Lisbon, Lisbon, Portugal". */
export function sessionLocation(location: string | null) {
  if (!location) return "Location unavailable";
  const parts = location.split(", ").filter(Boolean);
  const country = parts.at(-1);

  if (country?.length === 2) parts[parts.length - 1] = countryName(country);

  return parts.join(", ");
}

/** A date short enough for one line on a phone: the year only when it isn't this one (as of `now`, epoch milliseconds). */
export function shortDate(value: string, now: number, { time = true } = {}) {
  const date = new Date(value);

  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
  };

  const thisYear = new Date(now).getFullYear();

  if (date.getFullYear() !== thisYear) options.year = "numeric";

  if (time) {
    options.hour = "numeric";
    options.minute = "2-digit";
  }

  return new Intl.DateTimeFormat(dateLocale, options).format(date);
}

const fullDateFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const fullDate = (value: string) =>
  fullDateFormat.format(new Date(value));
