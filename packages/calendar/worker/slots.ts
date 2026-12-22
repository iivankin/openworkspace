import {
  DAY_MS,
  isoDate,
  parseIsoDate,
  wallClock,
  zonedToUtc,
} from "../shared/time.ts";

/**
 * The start times a booking page offers: the host's hours in their zone,
 * minus their busy time padded by the buffers, no sooner than the notice
 * and no further than the horizon, and no more bookings in a day than the
 * cap. A pure function of its input, so the page and the booking (which
 * checks the slot again inside the same write) agree.
 */

/** "09:00"–"17:00" on the host's wall clock. */
export type Hours = { readonly start: string; readonly end: string };

export type Availability = {
  /** The host's zone, in which `weekly` and `overrides` are read. */
  readonly timeZone: string;
  /** Monday first: seven lists of hours. */
  readonly weekly: readonly (readonly Hours[])[];
  /** A day's own hours ("2026-12-24"); none means the day is off. */
  readonly overrides: Readonly<Record<string, readonly Hours[]>>;
};

export type SlotRules = {
  readonly duration: number;
  /** How far apart the start times are, in minutes. */
  readonly interval: number;
  readonly bufferBefore: number;
  readonly bufferAfter: number;
  /** Minutes from now before the first bookable start. */
  readonly notice: number;
  /** Days ahead a guest may book. */
  readonly horizon: number;
  /** Bookings a day at most; null for no limit. */
  readonly dailyCap: number | null;
};

export type SlotInput = {
  readonly availability: Availability;
  readonly rules: SlotRules;
  /** The host's busy time, as instants. */
  readonly busy: readonly { readonly start: number; readonly end: number }[];
  /** Bookings already made, by the host's day ("2026-12-24"). */
  readonly bookedPerDay: Readonly<Record<string, number>>;
  readonly now: number;
  readonly from: number;
  readonly to: number;
};

const minutesOf = (value: string) => {
  const match = /^([01]\d|2[0-4]):([0-5]\d)$/u.exec(value);

  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** Hours that read as a time range on the clock ("09:00" before "17:00"). */
export function validHours(hours: Hours) {
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);

  return start !== null && end !== null && start < end && end <= 24 * 60;
}

/** The host's day ("2026-12-24") an instant falls on. */
export function hostDay(ms: number, timeZone: string) {
  const clock = wallClock(ms, timeZone);

  return isoDate(Date.UTC(clock.year, clock.month - 1, clock.day));
}

export function availableSlots(input: SlotInput) {
  const { availability, rules, busy } = input;
  const { timeZone } = availability;
  const earliest = Math.max(input.from, input.now + rules.notice * 60_000);
  const latest = Math.min(input.to, input.now + rules.horizon * DAY_MS);
  const slots: number[] = [];

  if (earliest >= latest || rules.duration <= 0 || rules.interval <= 0) {
    return slots;
  }

  const firstDay = parseIsoDate(hostDay(earliest, timeZone)) ?? 0;
  const lastDay = parseIsoDate(hostDay(latest, timeZone)) ?? 0;
  const sortedBusy = [...busy].sort((a, b) => a.start - b.start);

  // Each day is converted on its own, so a DST change moves no hours.
  for (let day = firstDay; day <= lastDay; day += DAY_MS) {
    const date = isoDate(day);
    const weekday = (new Date(day).getUTCDay() + 6) % 7;

    const hours =
      availability.overrides[date] ?? availability.weekly[weekday] ?? [];

    const booked = input.bookedPerDay[date] ?? 0;

    if (rules.dailyCap !== null && booked >= rules.dailyCap) continue;
    const { year, month, day: dom } = wallClock(day, "UTC");

    for (const window of hours) {
      const open = minutesOf(window.start);
      const close = minutesOf(window.end);

      if (open === null || close === null) continue;

      for (
        let minute = open;
        minute + rules.duration <= close;
        minute += rules.interval
      ) {
        const start = zonedToUtc(
          {
            year,
            month,
            day: dom,
            hour: Math.floor(minute / 60),
            minute: minute % 60,
            second: 0,
          },
          timeZone
        );

        const end = start + rules.duration * 60_000;

        if (start < earliest || start >= latest) continue;
        const padStart = start - rules.bufferBefore * 60_000;
        const padEnd = end + rules.bufferAfter * 60_000;

        const clash = sortedBusy.some(
          (block) => block.start < padEnd && block.end > padStart
        );

        if (clash) continue;
        slots.push(start);
      }
    }
  }

  return [...new Set(slots)].sort((a, b) => a - b);
}

/** Whether a guest may book `start`: one of the slots, checked again when they book. */
export function slotOpen(input: Omit<SlotInput, "from" | "to">, start: number) {
  return availableSlots({ ...input, from: start, to: start + 1 }).includes(
    start
  );
}
