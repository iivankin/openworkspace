import { createId } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { teamMembership, teams, users } from "@open-workspace/core/schema";
import { and, asc, eq } from "drizzle-orm";

import { defaultBusy, defaultReminders } from "../shared/module.ts";
import { DAY_MS } from "../shared/time.ts";
import { saveTeamType } from "./booking-types.ts";
import { newUid } from "./events.ts";
import { sendingMailboxes, teamMailboxes } from "./mail.ts";
import { bookings, bookingTypes, calendars, events } from "./schema.ts";
import { lastEnd } from "./series.ts";
import { setUp } from "./store.ts";
import { saveTeamCalendar } from "./team-calendars.ts";

/**
 * The demo's week, as the landing page's preview shows it: a standup, a
 * call, a design review with guests, focus time, an interview booked from
 * the booking page, launch day, and the team's shared calendar. Made once,
 * when the demo opens.
 */
export async function seedCalendarDemo(env: Env, db: Database, userId: string) {
  const prefs = await setUp(db, userId);

  const [existing] = await db
    .select({ id: events.id })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(eq(calendars.ownerUserId, userId))
    .limit(1);

  if (existing) return;

  const [person] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId));

  const calendarId = prefs.defaultCalendarId ?? "";

  const [team] = await db
    .select({ id: teams.id })
    .from(teams)
    .innerJoin(teamMembership, eq(teamMembership.teamId, teams.id))
    .where(and(eq(teamMembership.userId, userId), eq(teams.everyone, false)))
    .orderBy(asc(teams.name))
    .limit(1);

  const teamCalendarId = team && (await saveTeamCalendar(db, team.id)).id;

  const mailbox = (await sendingMailboxes(env, userId)).find(
    (sender) => sender.personal
  );

  const organizer = mailbox
    ? {
        address: mailbox.address,
        name: person?.name ?? null,
        mailboxId: mailbox.mailboxId,
      }
    : null;

  const domain =
    (person?.email ?? "demo.example").split("@")[1] ?? "demo.example";

  const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;

  const at = (day: number, hour: number, minute = 0) =>
    monday + day * DAY_MS + (hour * 60 + minute) * 60_000;

  const now = Date.now();

  const event = (fields: {
    title: string;
    start: number;
    end: number;
    calendar?: string;
    allDay?: boolean;
    rrule?: string;
    location?: string;
    guests?: string[];
    description?: string;
  }) => {
    const values = {
      startAt: fields.start,
      endAt: fields.end,
      allDay: fields.allDay ?? false,
      timeZone: "UTC",
      rrule: fields.rrule ?? null,
    };

    return {
      ...values,
      id: createId("evt"),
      calendarId: fields.calendar ?? calendarId,
      uid: newUid(env),
      title: fields.title,
      description: fields.description ?? "",
      location: fields.location ?? "",
      lastEndAt: lastEnd(values),
      busy: defaultBusy(fields.allDay ?? false),
      reminders: defaultReminders(fields.allDay ?? false),
      organizer: fields.guests ? organizer : null,
      attendees: (fields.guests ?? []).map((name, index) => ({
        address: `${name.toLowerCase().split(" ")[0]}@${domain}`,
        name,
        status: index === 0 ? ("ACCEPTED" as const) : ("NEEDS-ACTION" as const),
      })),
      updatedAt: now,
    };
  };

  // The booking is still to come: the next weekday after today.
  let interviewDay = today + DAY_MS;

  while ([0, 6].includes(new Date(interviewDay).getUTCDay())) {
    interviewDay += DAY_MS;
  }

  const interviewAt = interviewDay + 14 * 3_600_000;

  const interview = event({
    title: "Interview with Priya Raman",
    start: interviewAt,
    end: interviewAt + 3_600_000,
    location: "https://meet.example/priya",
    description: "Booked from your page.",
  });

  const week = [
    event({
      title: "Standup",
      start: at(0, 10),
      end: at(0, 10, 15),
      rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH",
      location: "Room 2",
    }),
    event({
      title: "Planning",
      start: at(0, 14),
      end: at(0, 15, 30),
      guests: ["Kate Morgan", "Elena Petrova"],
    }),
    event({
      title: "Call with Noah Williams",
      start: at(1, 13, 30),
      end: at(1, 14, 15),
      calendar: teamCalendarId,
      location: "Phone",
    }),
    event({
      title: "Design review",
      start: at(1, 16),
      end: at(1, 17),
      guests: ["Elena Petrova", "Rafael Costa", "Kate Morgan"],
    }),
    event({ title: "Focus time", start: at(2, 11), end: at(2, 13) }),
    interview,
    event({
      title: "Launch day",
      start: at(4, 0),
      end: at(5, 0),
      allDay: true,
    }),
  ];

  const hours = [{ start: "10:00", end: "17:00" }];
  const typeId = createId("btype");

  // All at once, so a failure leaves nothing half made; one row a statement,
  // as D1 binds at most 100 values and an event has 20.
  await db.batch([
    db.insert(bookingTypes).values({
      id: typeId,
      userId,
      slug: "30min",
      title: "30 minutes",
      description: "A short call to get to know each other.",
      location: "https://meet.example/30",
      duration: 30,
      interval: 30,
      bufferBefore: 0,
      bufferAfter: 10,
      notice: 120,
      horizon: 30,
      weekly: [hours, hours, hours, hours, hours, [], []],
      timeZone: "UTC",
      calendarId,
      mailboxId: mailbox?.mailboxId ?? null,
    }),
    ...week.map((row) => db.insert(events).values(row)),
    db.insert(bookings).values({
      id: createId("bkg"),
      typeId,
      hostUserId: userId,
      eventId: interview.id,
      guestName: "Priya Raman",
      guestEmail: "priya@example.net",
      startAt: interview.startAt,
      endAt: interview.endAt,
    }),
  ]);

  // Its people take calls from customers, whoever's free.
  if (team) {
    const [inbox] = await teamMailboxes(env, team.id);

    await saveTeamType(env, team.id, null, {
      slug: "call",
      title: "Call with our team",
      description: "Tell us what you need, and one of us will call you.",
      location: "https://meet.example/care",
      duration: 30,
      interval: 30,
      bufferBefore: 0,
      bufferAfter: 0,
      notice: 120,
      horizon: 30,
      dailyCap: null,
      weekly: [hours, hours, hours, hours, hours, [], []],
      overrides: {},
      timeZone: "UTC",
      mailboxId: inbox?.mailboxId ?? null,
      enabled: true,
      hosting: "any",
      hostIds: null,
    });
  }
}
