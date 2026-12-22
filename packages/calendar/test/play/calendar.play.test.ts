/**
 * The calendar's screen: the week as the API gives it, an event read first
 * and then edited, a new event's checks and the server's refusals, and the
 * phone's day. The Worker's rules are the stack tests'; these fake its answers.
 */
import { expect, test } from "bun:test";

import { playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  calendarApi,
  FakeCalendar,
  HOUR,
  occurrence,
} from "./calendar.fixture.ts";

const { role, label } = HtmlLocator;
const { and, attr, inside, text } = Locator;

// The test clock starts at the epoch: Thursday 1 January 1970, in UTC.
const standup = occurrence({
  title: "Standup",
  start: 10 * HOUR,
  end: 10.5 * HOUR,
  location: "Room 4",
});

const dialog = (name: string | RegExp) => role("dialog", { name });

test("shows the week's events, and an event's details before editing it", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: /^Dec 29 – Jan 4/u }))
        .toExist();
      yield* play.click(role("button", { name: /^Standup/u }));

      const details = dialog("Standup");
      yield* play.expect(details).toExist();
      yield* play.expect(inside(details, text("Room 4"))).toExist();
      expect(browser.url()).toContain("dialog=event");

      yield* play.click(inside(details, role("button", { name: "Edit" })));
      const editor = dialog("Edit event");
      yield* play.expect(editor).toExist();
      yield* play.expect(inside(editor, label("Title"))).toHaveValue("Standup");
      yield* play.type(inside(editor, label("Title")), "Daily standup");
      yield* play.click(inside(editor, role("button", { name: "Save" })));

      yield* play.expect(editor).toBeAbsent();
      yield* play.expect(text("Event saved")).toExist();
      yield* play.expect(role("button", { name: /^Daily standup/u })).toExist();
      expect(
        api.bodies("PUT", `/api/calendar/events/${standup.eventId}`)
      ).toMatchObject([
        { title: "Daily standup", start: 10 * HOUR, end: 10.5 * HOUR },
      ]);
    })
  );
});

test("editing an event made in another zone keeps it repeating there", () => {
  // Every Monday and Thursday at 05:00 in New York: 10:00 here, in UTC.
  const call = occurrence({
    title: "Call with New York",
    start: 10 * HOUR,
    end: 11 * HOUR,
    timeZone: "America/New_York",
    rrule: "FREQ=WEEKLY;BYDAY=MO,TH",
    occurrence: 10 * HOUR,
  });

  const calendar = new FakeCalendar([call]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Call with New York/u }));
      yield* play.click(
        inside(dialog("Call with New York"), role("button", { name: "Edit" }))
      );

      const editor = dialog("Edit event");
      yield* play.expect(editor).toExist();
      yield* play.type(inside(editor, label("Title")), "Call with NYC");
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();

      expect(
        api.bodies("PUT", `/api/calendar/events/${call.eventId}`)
      ).toMatchObject([
        {
          title: "Call with NYC",
          timeZone: "America/New_York",
          rrule: "FREQ=WEEKLY;BYDAY=MO,TH",
        },
      ]);
    })
  );
});

test("an invitation to a series is answered for one event or all of them", () => {
  const organizer = {
    address: "carol@partner.example",
    name: "Carol",
    mailboxId: null,
  };

  const me = { address: "sam@example.com", name: null };

  // Today's of a daily invitation.
  const sync = occurrence({
    eventId: "evt_sync",
    key: `evt_sync:${10 * HOUR}`,
    title: "Sync",
    start: 10 * HOUR,
    end: 11 * HOUR,
    rrule: "FREQ=DAILY",
    occurrence: 10 * HOUR,
    organizer,
    attendees: [{ ...me, status: "ACCEPTED" }],
    answer: "ACCEPTED",
  });

  const calendar = new FakeCalendar([sync]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Sync/u }));

      const details = dialog("Sync");
      const answerFor = inside(details, role("group", { name: "Answer for" }));
      yield* play
        .expect(inside(answerFor, role("button", { name: "Every event" })))
        .toHaveAttribute("aria-pressed", "true");

      yield* play.click(
        inside(answerFor, role("button", { name: "This event" }))
      );
      yield* play.click(inside(details, role("button", { name: "No" })));
      yield* play
        .expect(text("You told the organizer you're not going"))
        .toExist();

      expect(
        api.bodies("POST", "/api/calendar/events/evt_sync/answer")
      ).toEqual([{ answer: "DECLINED", scope: "this", occurrence: 10 * HOUR }]);

      // Removed one occurrence or all of it: when it ends is the organizer's.
      yield* play.click(inside(details, role("button", { name: "Remove" })));
      const removing = role("dialog", { name: "Remove “Sync”?" });
      yield* play.click(
        inside(removing, role("combobox", { name: "Which events" }))
      );
      yield* play
        .expect(role("option", { name: "Every event in the series" }))
        .toExist();
      yield* play
        .expect(role("option", { name: "This and the events after it" }))
        .toBeAbsent();
    })
  );
});

test("one event of a series keeps the series' calendar and rule; the whole series can change them", () => {
  const run = occurrence({
    eventId: "evt_run",
    key: `evt_run:${10 * HOUR}`,
    title: "Run",
    start: 10 * HOUR,
    end: 11 * HOUR,
    rrule: "FREQ=DAILY",
    occurrence: 10 * HOUR,
  });

  const calendar = new FakeCalendar([run]);

  calendar.calendars = [
    ...calendar.calendars,
    {
      id: "cal_side",
      name: "Side",
      color: "c2",
      hidden: false,
      isDefault: false,
      feed: false,
    },
  ];

  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Run/u }));
      yield* play.click(
        inside(dialog("Run"), role("button", { name: "Edit" }))
      );

      const editor = dialog("Edit event");
      const picker = inside(editor, role("combobox", { name: "Calendar" }));
      const repeat = inside(editor, role("combobox", { name: "Repeat" }));
      yield* play.expect(picker).toHaveAttribute("data-disabled", "");
      yield* play.expect(repeat).toHaveAttribute("data-disabled", "");

      yield* play.click(
        inside(editor, role("combobox", { name: "Apply the changes to" }))
      );
      yield* play.click(role("option", { name: "Every event in the series" }));
      yield* play.expect(and(picker, attr("data-disabled"))).toBeAbsent();
      yield* play.expect(and(repeat, attr("data-disabled"))).toBeAbsent();

      yield* play.click(picker);
      yield* play.click(role("option", { name: "Side" }));
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();

      expect(api.bodies("PUT", "/api/calendar/events/evt_run")).toMatchObject([
        { calendarId: "cal_side", scope: "all" },
      ]);
    })
  );
});

test("a new event needs a title", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Event" }));
      const editor = dialog("New event");
      yield* play.expect(editor).toExist();
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play
        .expect(inside(editor, text("Give the event a title")))
        .toExist();
      expect(api.requests("POST", "/api/calendar/events")).toHaveLength(0);

      yield* play.type(inside(editor, label("Title")), "Lunch");
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      yield* play.expect(text("Event added")).toExist();
      yield* play.expect(role("button", { name: /^Lunch/u })).toExist();
    })
  );
});

/** Opens a new event's editor and checks for its Guests field. */
const guestsField = (calendar: FakeCalendar, shown: boolean) =>
  playApp(
    { url: "/calendar", api: calendarApi(sam, calendar.fakes()) },
    (play) =>
      Effect.gen(function* () {
        yield* play.click(role("button", { name: "Event" }));
        const editor = dialog("New event");
        yield* play.expect(inside(editor, label("Title"))).toExist();
        const guests = play.expect(inside(editor, label("Guests")));
        yield* shown ? guests.toExist() : guests.toBeAbsent();
      })
  );

test("without an address to send from (no mail), an event has no guests", () =>
  guestsField(new FakeCalendar(), false));

test("with an address to send from, guests can be invited", () => {
  const calendar = new FakeCalendar();
  calendar.senders = [
    { mailboxId: "mbx_sam", address: "sam@example.com", name: "Sam" },
  ];

  return guestsField(calendar, true);
});

test("keeps the editor open with the server's reason when saving fails", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  api.answer({
    events: {
      create: () => ({
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "You can't add events to this calendar",
        },
      }),
    },
  });

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Event" }));
      const editor = dialog("New event");
      yield* play.expect(editor).toExist();
      yield* play.type(inside(editor, label("Title")), "Lunch");
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play
        .expect(inside(editor, text("You can't add events to this calendar")))
        .toExist();
      yield* play.expect(inside(editor, label("Title"))).toHaveValue("Lunch");
    })
  );
});

test("the phone shows one day, without the calendars beside it", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api, phone: true }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(role("button", { name: /^Standup/u })).toExist();
      yield* play
        .expect(
          inside(
            role("group", { name: "View" }),
            role("button", { name: "Day" })
          )
        )
        .toHaveAttribute("aria-pressed", "true");
      yield* play
        .expect(role("complementary", { name: "Calendars" }))
        .toBeAbsent();
    })
  );
});

test("the choice about appointments in mail is there only with mail", () => {
  const calendar = new FakeCalendar();
  const choice = role("switch", { name: "Appointments in mail" });

  return playApp(
    { url: "/settings/calendar", api: calendarApi(sam, calendar.fakes()) },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(choice).toExist();
        calendar.preferences = { ...calendar.preferences, mailEvents: null };
        // Any save brings back the preferences.
        yield* play.click(role("button", { name: "Sunday" }));
        yield* play.expect(choice).toBeAbsent();
      })
  );
});

test("an invitation with more guests than an own event takes keeps its calendar settings editable", () => {
  const me = { address: "sam@example.com", name: null };

  const allHands = occurrence({
    title: "All hands",
    start: 10 * HOUR,
    end: 11 * HOUR,
    description: "x".repeat(20_000),
    organizer: {
      address: "carol@partner.example",
      name: "Carol",
      mailboxId: null,
    },
    attendees: [
      { ...me, status: "ACCEPTED" },
      ...Array.from({ length: 79 }, (_, index) => ({
        address: `guest${index}@partner`,
        name: null,
        status: "ACCEPTED" as const,
      })),
    ],
    answer: "ACCEPTED",
  });

  const calendar = new FakeCalendar([allHands]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^All hands/u }));
      yield* play.click(
        inside(dialog("All hands"), role("button", { name: "Edit" }))
      );
      const editor = role("dialog", { name: /Edit/u });
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();

      const [sent] = api.bodies("PUT", "/api/calendar/events/evt_all_hands");

      // Null keeps what the organizer wrote.
      expect(sent).toMatchObject({
        calendarId: "cal_main",
        reminders: [10],
        guests: null,
        description: null,
      });
    })
  );
});
