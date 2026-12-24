/**
 * The calendar's screen: the week as the API gives it, an event read first
 * and then edited, a new event's checks and the server's refusals, and the
 * phone's day. The Worker's rules are the stack tests'; these fake its answers.
 */
import { expect, test } from "bun:test";

import { follow, playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  calendarApi,
  FakeCalendar,
  HOUR,
  occurrence,
  removal,
} from "./calendar.fixture.ts";

const { role, label } = HtmlLocator;
const { and, attr, inside, tag, text } = Locator;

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
        .expect(role("heading", { name: /^Dec 29, 1969\s–\sJan 4, 1970$/u }))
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

test("web addresses in an event's description and place open as links", () => {
  const sync = occurrence({
    title: "Sync",
    start: 10 * HOUR,
    end: 11 * HOUR,
    location: "Teams (https://teams.example/j/1)",
    description: "Join: https://teams.example/meet?id=2.\nAgenda below.",
  });

  const api = calendarApi(sam, new FakeCalendar([sync]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Sync/u }));
      const details = dialog("Sync");

      for (const url of [
        "https://teams.example/j/1",
        "https://teams.example/meet?id=2",
      ]) {
        yield* play
          .expect(
            inside(details, and(role("link", { name: url }), attr("href", url)))
          )
          .toExist();
      }
    })
  );
});

test("an event made all-day and back keeps its times", () => {
  const review = occurrence({
    title: "Review",
    start: 14 * HOUR,
    end: 15.5 * HOUR,
  });

  const api = calendarApi(sam, new FakeCalendar([review]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Review/u }));
      yield* play.click(
        inside(dialog("Review"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      const allDay = inside(editor, role("switch", { name: "All day" }));
      yield* play.click(allDay);
      yield* play.click(allDay);
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${review.eventId}`)
      ).toMatchObject([{ allDay: false, start: 14 * HOUR, end: 15.5 * HOUR }]);
    })
  );
});

test("a list of events says when one from the evening before ends", () => {
  const party = occurrence({
    title: "Party",
    start: -2 * HOUR,
    end: 2 * HOUR,
  });

  const api = calendarApi(sam, new FakeCalendar([party]).fakes());

  return playApp({ url: "/calendar?view=agenda", api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("button", { name: /^Until 2:00\sAM\s*Party/u }))
        .toExist();

      // In the month, each day says its own part of it.
      yield* play.click(role("button", { name: "Month" }));

      for (const name of [/^Party, 10:00\sPM$/u, /^Party, Until 2:00\sAM$/u]) {
        yield* play.expect(role("button", { name })).toExist();
      }
    })
  );
});

test("a list of events gives one that goes on for days its start alone", () => {
  const events = [
    occurrence({ title: "Camp", start: 18 * HOUR, end: 60 * HOUR }),
    occurrence({
      eventId: "evt_night",
      key: "evt_night",
      title: "Night shift",
      start: 22 * HOUR,
      end: 26 * HOUR,
    }),
  ];

  const api = calendarApi(sam, new FakeCalendar(events).fakes());

  return playApp({ url: "/calendar?view=agenda", api }, (play) =>
    Effect.gen(function* () {
      for (const name of [
        /^From 6:00\sPM\s*Camp/u,
        /^All day\s*Camp/u,
        /^Until 12:00\sPM\s*Camp/u,
        /^10:00\sPM – 2:00\sAM\s*Night shift/u,
      ]) {
        yield* play.expect(role("button", { name })).toExist();
      }
    })
  );
});

test("a new event needs a title", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "New event" }));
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

test("a new event made all-day has no reminder until one is picked", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "New event" }));
      const editor = dialog("New event");
      yield* play.type(inside(editor, label("Title")), "Birthday");
      yield* play.click(inside(editor, role("switch", { name: "All day" })));
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      expect(api.bodies("POST", "/api/calendar/events")).toMatchObject([
        { title: "Birthday", allDay: true, reminders: [] },
      ]);
    })
  );
});

test.each(["monday", "sunday"] as const)(
  "the editor's date picker starts its weeks on the chosen %s",
  (weekStart) => {
    const calendar = new FakeCalendar();
    calendar.preferences = { ...calendar.preferences, weekStart };

    return playApp(
      { url: "/calendar", api: calendarApi(sam, calendar.fakes()) },
      (play) =>
        Effect.gen(function* () {
          yield* play.click(role("button", { name: "New event" }));
          yield* play.click(role("button", { name: "Choose the start date" }));

          const picker = role("dialog", { name: "Start" });
          yield* play
            .expect(inside(picker, tag("thead")))
            .toHaveText(
              weekStart === "monday" ? "MoTuWeThFrSaSu" : "SuMoTuWeThFrSa"
            );
        })
    );
  }
);

test("an event until midnight made all-day takes its own day alone", () => {
  const show = occurrence({
    title: "Show",
    start: 22 * HOUR,
    end: 24 * HOUR,
  });

  const api = calendarApi(sam, new FakeCalendar([show]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Show/u }));
      yield* play.click(
        inside(dialog("Show"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      yield* play.click(inside(editor, role("switch", { name: "All day" })));
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${show.eventId}`)
      ).toMatchObject([{ allDay: true, start: 0, end: 24 * HOUR }]);
    })
  );
});

test("removing an invitation says the organizer hears of it only when they do, for the events picked", () => {
  const invitation = {
    organizer: {
      address: "carol@partner.example",
      name: "Carol",
      mailboxId: null,
    },
    answer: "ACCEPTED" as const,
  };

  const silent = occurrence({
    ...invitation,
    title: "Quiet one",
    start: 8 * HOUR,
    end: 9 * HOUR,
  });

  // This one declined, its series not.
  const series = occurrence({
    ...invitation,
    title: "Weekly",
    start: 10 * HOUR,
    end: 11 * HOUR,
    rrule: "FREQ=WEEKLY",
    occurrence: 10 * HOUR,
    answer: "DECLINED",
    removal: {
      this: { hears: null, until: 11 * HOUR },
      all: { hears: "organizer", until: null },
    },
  });

  const api = calendarApi(sam, new FakeCalendar([silent, series]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const open = (title: string) =>
        Effect.gen(function* () {
          yield* play.click(
            role("button", { name: new RegExp(`^${title}`, "u") })
          );
          yield* play.click(
            inside(dialog(title), role("button", { name: "Remove" }))
          );
          const asked = dialog(`Remove “${title}”?`);
          yield* play.expect(asked).toExist();

          return asked;
        });

      const hears = text("the organizer hears you're not going");

      const quiet = yield* open("Quiet one");
      yield* play.expect(inside(quiet, hears)).toBeAbsent();
      yield* play.click(inside(quiet, role("button", { name: "Cancel" })));
      yield* play.expect(quiet).toBeAbsent();

      const weekly = yield* open("Weekly");
      yield* play.expect(inside(weekly, hears)).toBeAbsent();
      yield* play.click(
        inside(weekly, role("combobox", { name: "Which events" }))
      );
      yield* play.click(role("option", { name: "Every event in the series" }));
      yield* play.expect(inside(weekly, hears)).toExist();
    })
  );
});

/** Opens a new event's editor and checks for its Guests field. */
const guestsField = (calendar: FakeCalendar, shown: boolean) =>
  playApp(
    { url: "/calendar", api: calendarApi(sam, calendar.fakes()) },
    (play) =>
      Effect.gen(function* () {
        yield* play.click(role("button", { name: "New event" }));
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
      yield* play.click(role("button", { name: "New event" }));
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

test("deleting an event offers to email its guests only while it's to come", () => {
  const fields = {
    organizer: {
      address: "sam@example.com",
      name: "Sam",
      mailboxId: "mbx_sam",
    },
    attendees: [
      {
        address: "ann@partner.example",
        name: null,
        status: "ACCEPTED" as const,
      },
    ],
  };

  const past = occurrence({
    ...fields,
    title: "Past sync",
    start: HOUR,
    end: 2 * HOUR,
    removal: removal("guests", 2 * HOUR),
  });

  const coming = occurrence({
    ...fields,
    title: "Next sync",
    start: 10 * HOUR,
    end: 11 * HOUR,
    removal: removal("guests", 11 * HOUR),
  });

  const api = calendarApi(sam, new FakeCalendar([past, coming]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const email = role("switch", {
        name: "Email the guests that it's cancelled",
      });

      yield* play.expect(role("button", { name: /^Past sync/u })).toExist();
      yield* TestClock.adjust("3 hours");

      for (const [title, offered] of [
        ["Past sync", false],
        ["Next sync", true],
      ] as const) {
        yield* play.click(
          role("button", { name: new RegExp(`^${title}`, "u") })
        );
        yield* play.click(
          inside(dialog(title), role("button", { name: "Delete" }))
        );

        const asked = dialog(`Delete “${title}”?`);
        yield* play.expect(asked).toExist();

        if (offered) yield* play.expect(inside(asked, email)).toExist();
        else yield* play.expect(inside(asked, email)).toBeAbsent();
        yield* play.click(inside(asked, role("button", { name: "Cancel" })));
        yield* play.expect(asked).toBeAbsent();
      }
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

test("a day picked in the month beside keeps the week; from the month it opens", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const side = role("complementary", { name: "Calendars" });

      const pick = (day: RegExp) =>
        play.click(inside(side, role("button", { name: day })));

      yield* play.click(inside(side, role("button", { name: "Later month" })));
      yield* pick(/February 18/u);
      yield* play
        .expect(role("heading", { name: /^Feb 16\s–\s22, 1970$/u }))
        .toExist();

      yield* play.click(role("button", { name: "Month" }));
      yield* pick(/February 20/u);
      yield* play
        .expect(role("heading", { name: "Friday, February 20" }))
        .toExist();
    })
  );
});

test("booking pages and settings open in the calendar's place, and lead back to it", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());

  return playApp({ url: "/calendar?view=month", api }, (play, browser) =>
    Effect.gen(function* () {
      const side = role("complementary", { name: "Calendars" });
      const month = role("heading", { name: "January 1970", level: 1 });

      yield* play.expect(month).toExist();

      for (const name of ["Set up a booking page", "Calendar settings"]) {
        yield* follow(play, inside(side, role("link", { name })));
        yield* play.expect(month).toBeAbsent();
        yield* play.expect(side).toExist();
        expect(browser.url()).toContain("/calendar?");
      }

      // Its dialogs open over it.
      yield* play.click(role("button", { name: "New calendar" }));
      yield* play.expect(dialog("New calendar")).toExist();
      yield* play.click(
        inside(dialog("New calendar"), role("button", { name: "Cancel" }))
      );

      yield* follow(play, role("link", { name: "Back to calendar" }));
      yield* play.expect(month).toExist();
    })
  );
});

test("the phone's day goes to another day of its week", () => {
  const api = calendarApi(sam, new FakeCalendar([standup]).fakes());

  return playApp({ url: "/calendar", api, phone: true }, (play) =>
    Effect.gen(function* () {
      const week = role("navigation", { name: "Days of the week" });

      yield* play.click(
        inside(week, role("button", { name: "Friday, January 2" }))
      );
      yield* play
        .expect(role("heading", { name: "Friday, January 2" }))
        .toExist();
      yield* play.expect(role("button", { name: /^Standup/u })).toBeAbsent();
    })
  );
});

test("a calendar's dialog opened by its address starts from the calendar, each time", () => {
  const calendar = new FakeCalendar();

  return playApp(
    {
      url: "/settings/calendar?dialog=calendar:cal_main",
      api: calendarApi(sam, calendar.fakes()),
    },
    (play) =>
      Effect.gen(function* () {
        const editor = dialog("Edit calendar");
        const name = inside(editor, label("Name"));
        yield* play.expect(name).toHaveValue("Calendar");
        yield* play.type(name, "Something else");
        yield* play.click(inside(editor, role("button", { name: "Cancel" })));
        yield* play.expect(editor).toBeAbsent();

        yield* play.click(role("button", { name: "Edit Calendar" }));
        yield* play.expect(name).toHaveValue("Calendar");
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

test("a refresh that fails keeps the calendar on screen, and says so", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(role("button", { name: /^Standup/u })).toExist();

      // The connection drops right after an event is saved.
      const answering = api.intercept((sent) =>
        sent.method === "GET" && sent.path.startsWith("/api/calendar/")
          ? "network"
          : undefined
      );

      yield* play.click(role("button", { name: "New event" }));
      const editor = dialog("New event");
      yield* play.type(inside(editor, label("Title")), "Lunch");
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      yield* play.expect(role("button", { name: /^Standup/u })).toExist();
      yield* play.expect(text("Couldn’t refresh the events.")).toExist();

      answering();
      yield* play.click(role("button", { name: "Retry" }));
      yield* play.expect(text("Couldn’t refresh the events.")).toBeAbsent();
      yield* play.expect(role("button", { name: /^Lunch/u })).toExist();
    })
  );
});

test("a calendar that couldn't be loaded is asked for again", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  const answering = api.intercept((sent) =>
    sent.path === "/api/calendar/calendars" ? "network" : undefined
  );

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(text("Couldn't load your calendar")).toExist();

      answering();
      yield* play.click(role("button", { name: "Retry" }));
      yield* play.expect(role("button", { name: /^Standup/u })).toExist();
    })
  );
});
