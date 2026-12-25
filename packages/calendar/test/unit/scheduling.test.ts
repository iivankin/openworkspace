import { describe, expect, it } from "bun:test";

import {
  mainAndOverrides,
  readCalendar,
  writeCalendar,
} from "../../worker/ics.ts";
import { declineMails, guestMails, replyMails } from "../../worker/itip.ts";
import type { ItipMail } from "../../worker/itip.ts";
import {
  accepted,
  answered,
  cancelled,
  replied,
  revised,
  updated,
} from "../../worker/scheduling.ts";
import type { EventRow } from "../../worker/schema.ts";
import {
  changedOccurrence,
  changedWhole,
  endedAt,
  expand,
  masterOf,
  NEW,
  seriesTimes,
  split,
  withoutOccurrence,
} from "../../worker/series.ts";
import type { Asked, Change, Rows } from "../../worker/series.ts";

/**
 * An organizer changes an event any way the app can, its guests answer it
 * and take days off, and every message between them goes through a real
 * file. Whatever the order, each guest's calendar has the event as the
 * organizer's does, and the organizer has each guest's answer.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FROM = Date.UTC(2027, 0, 1);
const TO = Date.UTC(2028, 0, 1);
const ORGANIZER = "org@acme.test";
const GUESTS = ["ann@partner.test", "ben@partner.test"];

/** Asked to single days, until all of it if ever. */
const CAT = "cat@partner.test";
const EVERYONE = [...GUESTS, CAT];

const RULES = [
  null,
  "FREQ=DAILY;COUNT=10",
  "FREQ=WEEKLY",
  "FREQ=WEEKLY;COUNT=12",
  "FREQ=WEEKLY;BYDAY=MO,TH",
  "FREQ=MONTHLY;BYDAY=2TU",
  "FREQ=DAILY;UNTIL=20270601T000000Z",
];

const ZONES = ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kolkata"];

/** The same choices for the same seed (mulberry32). */
function choices(seed: number) {
  let state = seed;

  const next = () => {
    state = Math.trunc(state + 0x6d_2b_79_f5);
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };

  const chance = (share: number) => next() < share;

  const pick = <Item>(items: readonly [Item, ...Item[]] | readonly Item[]) => {
    const item = items[Math.floor(next() * items.length)];

    if (item === undefined) throw new Error("Nothing to pick from");

    return item;
  };

  return { chance, pick };
}

let made = 0;

/** The rows as saved: new ones get their id. */
const saved = ({ before, after }: Change) =>
  ({
    before,
    after: after.map((row) => {
      if (row.id !== NEW) return row;
      made += 1;

      return { ...row, id: `evt_${made}` };
    }),
  }) satisfies Change;

/** What a message says once it's been written to a file and read back. */
function received(mail: ItipMail) {
  const file = readCalendar(
    writeCalendar(mail.events, { method: mail.method })
  );

  const { main, overrides } = mainAndOverrides(file?.events ?? []);

  if (!main) throw new Error("A message names an event");

  return { main, items: [main, ...overrides] as const };
}

/** A story of one event, told by its seed; what was done is in `log`. */
function story(seed: number) {
  const { chance, pick } = choices(seed);
  const log: string[] = [];
  /** The events Cat was asked to all of. */
  const whole = new Set<string>();
  const organizers = new Map<string, Rows>();

  const calendars = new Map(
    EVERYONE.map((guest) => [guest, new Map<string, Rows>()])
  );

  const calendarOf = (guest: string) => {
    const calendar = calendars.get(guest);

    if (!calendar) throw new Error(`${guest} has a calendar`);

    return calendar;
  };

  const reply = (guest: string, mails: readonly ItipMail[]) => {
    for (const mail of mails) {
      const { main } = received(mail);
      const rows = organizers.get(main.uid) ?? [];
      const after = replied(rows, main, guest);

      if (after) organizers.set(main.uid, saved({ before: rows, after }).after);
    }
  };

  const get = (guest: string, mail: ItipMail) => {
    const calendar = calendarOf(guest);
    const { main, items } = received(mail);
    const rows = calendar.get(main.uid) ?? [];

    if (mail.method === "CANCEL") {
      calendar.set(main.uid, cancelled(rows, main, ORGANIZER) ?? rows);

      return;
    }

    const now = updated(rows, items, ORGANIZER) ?? rows;

    const known = now.some(
      (row) => row.recurrenceId === (main.recurrenceId ?? 0)
    );

    // One they have may wait for an answer; one they don't is only on their calendar once accepted.
    if (known && chance(0.5)) {
      calendar.set(main.uid, now);

      return;
    }

    const answer = pick(["ACCEPTED", "TENTATIVE"] as const);

    const { after, row } = accepted(
      now,
      items,
      {
        organizer: { address: ORGANIZER, name: null, mailboxId: null },
        address: guest,
        name: guest,
        mailboxId: "mbx_guest",
        calendarId: "cal_guest",
      },
      answer
    );

    log.push(`  ${guest} answers ${answer}`);
    calendar.set(main.uid, saved({ before: rows, after }).after);
    reply(
      guest,
      replyMails({ id: guest, name: guest }, row, answer, masterOf(now))
    );
  };

  const change = (changes: readonly Change[]) => {
    for (const item of changes) {
      const done = saved(revised(item));
      const uid = (done.after[0] ?? done.before[0])?.uid ?? "";
      organizers.set(uid, done.after);

      for (const mail of guestMails("usr_org", done)) {
        for (const guest of mail.to) get(guest, mail);
      }
    }
  };

  const guestActs = (guest: string) => {
    const calendar = calendarOf(guest);

    for (const [uid, rows] of calendar) {
      const coming = expand(rows, FROM, TO).filter(
        ({ row }) => row.status !== "cancelled"
      );

      if (coming.length === 0 || chance(0.6)) continue;
      const { row, occurrence } = pick(coming.slice(0, 8));
      const actor = { id: guest, name: guest };

      if (occurrence !== null && masterOf(rows) && chance(0.3)) {
        const gone = answered(rows, occurrence, "ACCEPTED").find(
          (item) => item.recurrenceId === occurrence
        );

        log.push(`  ${guest} removes ${new Date(occurrence).toISOString()}`);
        calendar.set(uid, withoutOccurrence(rows, occurrence));
        reply(guest, declineMails(actor, gone ? [gone] : [], masterOf(rows)));
        continue;
      }

      const answer = pick(["ACCEPTED", "DECLINED", "TENTATIVE"] as const);

      // Asked to single days only, they answer that day.
      const one =
        occurrence !== null && (!masterOf(rows) || chance(0.5))
          ? occurrence
          : row.recurrenceId;

      const { after } = saved({
        before: rows,
        after: answered(rows, one, answer),
      });

      const answers = after.find((item) => item.recurrenceId === one) ?? row;
      log.push(`  ${guest} answers ${answer} to ${one}`);
      calendar.set(uid, after);
      reply(guest, replyMails(actor, answers, answer, masterOf(rows)));
    }
  };

  const allDay = chance(0.2);

  const start = Date.UTC(
    2027,
    pick([1, 2, 3, 4, 5]),
    pick([1, 9, 17, 28]),
    allDay ? 0 : pick([4, 9, 15, 22])
  );

  const event: EventRow = {
    id: NEW,
    calendarId: "cal",
    uid: "event",
    recurrenceId: 0,
    title: "Standup",
    description: "",
    location: "",
    startAt: start,
    endAt: start + (allDay ? DAY : HOUR),
    allDay,
    timeZone: allDay ? "UTC" : pick(ZONES),
    rrule: pick(RULES),
    exdates: [],
    removed: [],
    lastEndAt: null,
    status: "confirmed",
    busy: true,
    sequence: 0,
    reminders: [],
    organizer: { address: ORGANIZER, name: null, mailboxId: "mbx" },
    attendees: GUESTS.map((address) => ({
      address,
      name: null,
      status: "NEEDS-ACTION",
    })),
    replyMailboxId: null,
    replyAddress: null,
    davName: null,
    createdAt: 0,
    updatedAt: 0,
  };

  log.push(`${event.rrule} ${event.timeZone} ${new Date(start).toISOString()}`);
  change([{ before: [], after: [event] }]);

  /** One change by the organizer, as the app makes it on an occurrence it shows. */
  const organizerActs = () => {
    const [uid, rows] = pick([...organizers]);
    const master = masterOf(rows);

    const coming = expand(rows, FROM, TO).filter(
      ({ row }) => row.status !== "cancelled"
    );

    if (!master || coming.length === 0) return;
    const { row, start: at, end, occurrence } = pick(coming.slice(0, 10));

    const scope =
      occurrence === null ? "all" : pick(["this", "this", "following", "all"]);

    const following = scope === "following" && occurrence !== master.startAt;
    log.push(`${scope} ${new Date(at).toISOString()} of ${uid}`);

    if (chance(0.2)) {
      log.push("  deleted");

      change([
        {
          before: rows,
          after:
            occurrence !== null && scope === "this"
              ? withoutOccurrence(rows, occurrence)
              : occurrence !== null && following
                ? endedAt(rows, occurrence)
                : [],
        },
      ]);

      return;
    }

    const before = scope === "this" ? row : master;
    const flips = chance(0.1);
    const days = flips ? !row.allDay : row.allDay;

    const by = chance(0.5)
      ? pick([-26, -2, 1, 24, 48]) * (row.allDay ? 24 : 1) * HOUR
      : 0;

    const longer = chance(0.2) ? (days ? DAY : HOUR) : 0;
    const from = at + by;

    const times = flips
      ? days
        ? { start: from - (from % DAY), end: from - (from % DAY) + DAY }
        : { start: from + 10 * HOUR, end: from + 11 * HOUR }
      : { start: from, end: end + by + longer };

    const listed = (addresses: readonly string[]) =>
      addresses.map(
        (address) =>
          before.attendees.find((guest) => guest.address === address) ?? {
            address,
            name: null,
            status: "NEEDS-ACTION" as const,
          }
      );

    const had = before.attendees.map((guest) => guest.address);

    // Taken off all of it, a guest isn't asked to single days again.
    const wanted = () => {
      if (scope === "this") {
        const left = had.filter((address) => address === CAT || !chance(0.1));

        return occurrence === null || whole.has(uid) || !chance(0.4)
          ? left
          : left.includes(CAT)
            ? left.filter((address) => address !== CAT)
            : [...left, CAT];
      }

      if (!chance(0.5)) return had;

      if (scope === "all" && chance(0.4)) whole.add(uid);

      return (whole.has(uid) ? EVERYONE : GUESTS).filter(() => chance(0.6));
    };

    const zone = row.timeZone === "UTC" ? master.timeZone : row.timeZone;

    const asked: Asked = {
      calendarId: "cal",
      title: chance(0.3)
        ? pick(["Sync", "Демо; план, \\n", "Q".repeat(90)])
        : before.title,
      description: "",
      location: chance(0.2) ? pick(["Room 1", ""]) : before.location,
      startAt: times.start,
      endAt: times.end,
      allDay: days,
      timeZone: days ? "UTC" : zone,
      rrule: scope !== "this" && chance(0.25) ? pick(RULES) : master.rrule,
      status: before.status,
      busy: true,
      reminders: [],
      organizer: event.organizer,
      attendees: listed(wanted()),
    };

    log.push(
      `  ${JSON.stringify({ by: by / HOUR, longer: longer / HOUR, days, rrule: asked.rrule, guests: asked.attendees.map((guest) => guest.address.slice(0, 3)) })}`
    );

    const shown = {
      start: at,
      end,
      allDay: row.allDay,
      timeZone: row.timeZone,
    };

    const carried = (first?: number) => {
      const moved = seriesTimes(master, shown, { ...asked, ...times }, first);

      return { ...asked, startAt: moved.start, endAt: moved.end };
    };

    change(
      occurrence === null
        ? [{ before: rows, after: changedWhole(rows, asked) }]
        : scope === "this"
          ? [
              {
                before: rows,
                after: changedOccurrence(rows, occurrence, asked),
              },
            ]
          : following
            ? split(rows, occurrence, carried(occurrence), `${uid}+${made}`)
            : [{ before: rows, after: changedWhole(rows, carried()) }]
    );
  };

  /** What a guest has on, by the rows of either side. */
  const seenBy = (guest: string, rows: Rows, off: readonly number[]) =>
    expand(rows, FROM, TO)
      .filter(
        ({ row, occurrence }) =>
          row.status !== "cancelled" &&
          !(occurrence !== null && off.includes(occurrence))
      )
      .flatMap(({ row, start: at, end }) =>
        row.attendees
          .filter(({ address }) => address === guest)
          .map(({ status }) =>
            [
              new Date(at).toISOString(),
              (end - at) / HOUR,
              row.allDay,
              row.title,
              row.location,
              status,
            ].join(" ")
          )
      )
      .sort();

  const agree = () => {
    for (const [uid, rows] of organizers) {
      const crooked = rows.filter(
        (row) =>
          row.endAt <= row.startAt ||
          (row.allDay && (row.startAt % DAY !== 0 || row.endAt % DAY !== 0))
      );

      expect(crooked, log.join("\n")).toEqual([]);

      for (const guest of EVERYONE) {
        const theirs = calendarOf(guest).get(uid) ?? [];

        // What they took off is off, unless they were asked to it again and said yes.
        const off = (masterOf(theirs)?.removed ?? []).filter(
          (day) => !theirs.some((row) => row.recurrenceId === day)
        );

        expect(
          seenBy(guest, theirs, []),
          `${guest}\n${log.join("\n")}`
        ).toEqual(seenBy(guest, rows, off));
      }
    }
  };

  agree();

  for (let step = 0; step < 5; step += 1) {
    for (const guest of EVERYONE) guestActs(guest);
    agree();
    organizerActs();
    agree();
  }
}

describe("an organizer and their guests", () => {
  it.each([1, 21, 41, 61, 81, 101, 121, 141, 161, 181])(
    "have the same event and the same answers, whatever each does (20 stories from %d)",
    (first) => {
      for (let seed = first; seed < first + 20; seed += 1) story(seed);
    }
  );
});
