import { DAY_MS } from "../shared/time.ts";

/** What a reminder says of when its event is. */

/** "in 10 minutes", "now", "in 1 hour". */
export function lead(minutes: number) {
  if (minutes <= 0) return "Now";

  if (minutes < 60) return `In ${minutes} minute${minutes === 1 ? "" : "s"}`;

  if (minutes % 1440 === 0) {
    const days = minutes / 1440;

    return `In ${days} day${days === 1 ? "" : "s"}`;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;

    return `In ${hours} hour${hours === 1 ? "" : "s"}`;
  }

  return `In ${minutes} minutes`;
}

/** For an all-day event: "Today", "Tomorrow", "In 3 days". */
export function dayLead(ms: number) {
  // Days until midnight of its day: 6 p.m. the evening before is tomorrow.
  const days = Math.ceil(ms / DAY_MS);

  if (days <= 0) return "Today";

  return days === 1 ? "Tomorrow" : `In ${days} days`;
}
