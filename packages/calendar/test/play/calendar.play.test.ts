/**
 * The calendar's screen: the week as the API gives it, an event read first
 * and then edited, a new event's checks and the server's refusals, and the
 * phone's day. The Worker's rules are the stack tests'; these fake its answers.
 */
import { expect, test } from "bun:test";

import {
  demoDirectory,
  noWebhooks,
  stateOf,
  upToDate,
} from "@open-workspace/core/testing/play/admin";
import {
  back,
  follow,
  goto,
  playApp,
} from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { ModuleSeeds } from "@open-workspace/core/ui/module-seeds";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  HtmlLocator,
  HtmlPlay,
  TestMediaQueries,
} from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { homeScreenQuery } from "../../app/calendar-dialogs.ts";
import { InviteCard } from "../../app/invite-card.ts";
import { MailEventCard } from "../../app/mail-event-card.ts";
import { TodayPanel } from "../../app/today-panel.ts";
import type {
  Calendar,
  CalendarPerson,
  Invitation,
  TeamCalendar,
} from "../../shared/api.ts";
import {
  calendarApi,
  DAY,
  FakeCalendar,
  HOUR,
  occurrence,
  removal,
} from "./calendar.fixture.ts";

const { role, label } = HtmlLocator;
const { and, attr, inside, not, tag, text } = Locator;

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
        // Only what was changed: what it was changed to meanwhile stays.
      ).toEqual([
        {
          title: "Daily standup",
          scope: "all",
          occurrence: null,
          notify: true,
        },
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
        // Its times, zone and rule aren't sent, so they stay.
      ).toEqual([
        {
          title: "Call with NYC",
          scope: "this",
          occurrence: 10 * HOUR,
          notify: true,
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

  // Another day's, which the organizer moved: it waits for its own answer.
  const moved = occurrence({
    ...sync,
    eventId: "evt_retro",
    key: "evt_retro",
    title: "Retro",
    start: 13 * HOUR,
    end: 14 * HOUR,
    occurrence: 12 * HOUR,
    answer: "NEEDS-ACTION",
    apart: true,
  });

  const calendar = new FakeCalendar([sync, moved]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Retro/u }));
      yield* play
        .expect(inside(dialog("Retro"), role("radio", { name: "This event" })))
        .toHaveAttribute("aria-checked", "true");
      yield* play.click(
        inside(dialog("Retro"), role("button", { name: "Close" }))
      );

      yield* play.click(role("button", { name: /^Sync/u }));

      const details = dialog("Sync");

      const answerFor = inside(
        details,
        role("radiogroup", { name: "Answer for" })
      );

      yield* play
        .expect(inside(answerFor, role("radio", { name: "Every event" })))
        .toHaveAttribute("aria-checked", "true");

      yield* play.click(
        inside(answerFor, role("radio", { name: "This event" }))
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
      teamId: null,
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
      ).toEqual([{ scope: "all", occurrence: null, notify: true }]);
    })
  );
});

test("an event over several days made all-day and back keeps its last day", () => {
  const trip = occurrence({
    title: "Trip",
    start: 0,
    end: 72 * HOUR,
    allDay: true,
  });

  const api = calendarApi(sam, new FakeCalendar([trip]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Trip/u }));
      yield* play.click(
        inside(dialog("Trip"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      yield* play.click(inside(editor, role("switch", { name: "All day" })));
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      // 9:00 on the first day to 10:00 on the last.
      expect(
        api.bodies("PUT", `/api/calendar/events/${trip.eventId}`)
      ).toMatchObject([{ allDay: false, start: 9 * HOUR, end: 58 * HOUR }]);
    })
  );
});

test("an all-day event given a time gets it in the person's zone", () => {
  const holiday = occurrence({
    title: "Holiday",
    start: 0,
    end: DAY,
    allDay: true,
    rrule: "FREQ=WEEKLY;BYDAY=TH",
    occurrence: 0,
  });

  const calendar = new FakeCalendar([holiday]);
  calendar.preferences = {
    ...calendar.preferences,
    timeZone: "Europe/Belgrade",
  };
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Holiday/u }));
      yield* play.click(
        inside(dialog("Holiday"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      yield* play.click(inside(editor, role("switch", { name: "All day" })));
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${holiday.eventId}`)
      ).toMatchObject([{ allDay: false, timeZone: "Europe/Belgrade" }]);
    })
  );
});

test("a start or end that can't be read is asked for, and the event keeps its length after", () => {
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
      const save = inside(editor, role("button", { name: "Save" }));
      const starts = inside(editor, label("Starts"));
      const ends = inside(editor, label("Ends"));

      yield* play.focus(starts);
      yield* play.type(starts, "whenever");
      yield* play.blur(starts);
      // At once, as what was typed is gone from the field.
      yield* play
        .expect(inside(editor, text("That date or time can't be read")))
        .toExist();
      yield* play.click(save);
      yield* play.expect(starts).toHaveAttribute("aria-invalid", "true");
      yield* play.expect(and(ends, attr("aria-invalid"))).toBeAbsent();

      yield* play.focus(starts);
      yield* play.type(starts, "1/2/1970");
      yield* play.blur(starts);
      yield* play.click(save);
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${review.eventId}`)
      ).toMatchObject([{ start: 38 * HOUR, end: 39.5 * HOUR }]);
    })
  );
});

test("an event that ends as it starts can be saved with its times left alone", () => {
  const landing = occurrence({
    title: "Landing",
    start: 14 * HOUR,
    end: 14 * HOUR,
  });

  const api = calendarApi(sam, new FakeCalendar([landing]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Landing/u }));
      yield* play.click(
        inside(dialog("Landing"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      yield* play.type(inside(editor, label("Title")), "Touchdown");
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${landing.eventId}`)
      ).toEqual([
        { title: "Touchdown", scope: "all", occurrence: null, notify: true },
      ]);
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

test("a new event says it invites its guests only while they're emailed", () => {
  const calendar = new FakeCalendar();
  calendar.senders = [
    { mailboxId: "mbx_sam", address: "sam@example.com", name: "Sam" },
  ];

  return playApp(
    { url: "/calendar", api: calendarApi(sam, calendar.fakes()) },
    (play) =>
      Effect.gen(function* () {
        yield* play.click(role("button", { name: "New event" }));
        const editor = dialog("New event");
        const promise = inside(editor, text("They get an invitation"));
        yield* play.type(
          inside(editor, label("Guests")),
          "ann@partner.example"
        );
        yield* play.expect(promise).toExist();
        yield* play.click(
          inside(editor, role("switch", { name: "Email the invitations" }))
        );
        yield* play.expect(promise).toBeAbsent();
        yield* play
          .expect(inside(editor, role("button", { name: "Add event" })))
          .toExist();
      })
  );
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

test("an event deleted elsewhere keeps its editor open, with what was typed", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  api.answer({
    events: {
      update: () => {
        calendar.events = [];

        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Event not found" },
        };
      },
    },
  });

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Standup/u }));
      yield* play.click(
        inside(dialog("Standup"), role("button", { name: "Edit" }))
      );

      const editor = dialog("Edit event");
      const title = inside(editor, label("Title"));
      yield* play.type(title, "Daily standup");
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(role("button", { name: /^Standup/u })).toBeAbsent();
      yield* play
        .expect(inside(editor, text("This event was deleted")))
        .toExist();
      yield* play.expect(title).toHaveValue("Daily standup");
    })
  );
});

test("an event added to a hidden calendar shows it again", () => {
  const calendar = new FakeCalendar();
  calendar.calendars = calendar.calendars.map((item) => ({
    ...item,
    hidden: true,
  }));
  const api = calendarApi(sam, calendar.fakes());

  api.answer({
    calendars: {
      update: ({ payload }) => {
        const [first] = calendar.calendars;

        if (first === undefined) throw new Error("There is a calendar");
        const shown = { ...first, hidden: payload.hidden ?? first.hidden };
        calendar.calendars = [shown];

        return { ok: true, calendar: shown };
      },
    },
  });

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const shows = role("checkbox", { name: "Show Calendar" });
      yield* play.expect(shows).toExist();
      yield* play.click(role("button", { name: "New event" }));
      const editor = dialog("New event");
      yield* play.type(inside(editor, label("Title")), "Lunch");
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      yield* play.expect(shows).toBeChecked();
    })
  );
});

test("Back from a day opened in the month is the month", () =>
  playApp(
    {
      url: "/calendar?view=month",
      api: calendarApi(sam, new FakeCalendar().fakes()),
    },
    (play) =>
      Effect.gen(function* () {
        const day = role("button", { name: "Tuesday, January 6" });
        const side = role("complementary", { name: "Calendars" });

        yield* play.click(and(day, not(inside(side, day))));
        yield* play.click(role("button", { name: "Next day" }));
        yield* play
          .expect(role("heading", { name: "Wednesday, January 7" }))
          .toExist();
        yield* back;
        yield* play
          .expect(role("heading", { name: "January 1970", level: 1 }))
          .toExist();
      })
  ));

test("an invitation that only just came is asked for again until it's taken in", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());
  let state: Invitation["state"] = "arriving";

  api.answer({
    invitations: {
      get: () => ({
        ok: true,
        invitation: {
          method: "REQUEST",
          title: "Quarterly review",
          location: "",
          start: 10 * HOUR,
          end: 11 * HOUR,
          allDay: false,
          timeZone: "UTC",
          rrule: null,
          organizer: { address: "carol@partner.example", name: "Carol" },
          attendees: [],
          answer: null,
          eventId: null,
          conflicts: [],
          state,
          over: false,
          canAnswer: state === "open",
        },
      }),
    },
  });

  return playApp({ url: "/calendar", api }, () =>
    Effect.gen(function* () {
      const card = yield* HtmlPlay.make(InviteCard, {
        mailboxId: "mbx_sam",
        messageId: "msg_1",
      });

      const accept = role("button", { name: "Accept" });
      yield* card.expect(text("It just came")).toExist();
      yield* card.expect(accept).toBeAbsent();

      state = "open";
      yield* TestClock.adjust("3 seconds");
      yield* TestHost.settle;
      yield* card.expect(accept).toExist();
      yield* card.expect(text("It just came")).toBeAbsent();
    }).pipe(Effect.provide(ModuleSeeds.layer))
  );
});

test("an appointment in a message that only just came shows once it's read", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());
  let read = false;

  api.answer({
    mailEvents: {
      get: ({ query }) => ({
        ok: true,
        arriving: !read && query.receivedAt === "1970-01-01T00:00:00.000Z",
        event: read
          ? {
              title: "Dentist",
              location: "",
              allDay: false,
              start: 10 * HOUR,
              end: 11 * HOUR,
              timeZone: "UTC",
              eventId: null,
            }
          : null,
      }),
    },
  });

  return playApp({ url: "/calendar", api }, () =>
    Effect.gen(function* () {
      const card = yield* HtmlPlay.make(MailEventCard, {
        mailboxId: "mbx_sam",
        messageId: "msg_1",
        receivedAt: "1970-01-01T00:00:00.000Z",
      });

      const add = role("button", { name: "Add to calendar" });
      yield* TestHost.settle;
      yield* card.expect(add).toBeAbsent();

      read = true;
      yield* TestClock.adjust("3 seconds");
      yield* TestHost.settle;
      yield* card.expect(add).toExist();
    }).pipe(Effect.provide(ModuleSeeds.layer))
  );
});

test("Home shows tomorrow too once nothing at an hour is left today", () => {
  const holiday = occurrence({
    title: "Holiday",
    start: 0,
    end: 2 * DAY,
    allDay: true,
  });

  const lunch = occurrence({
    title: "Lunch",
    start: DAY + 12 * HOUR,
    end: DAY + 13 * HOUR,
  });

  const api = calendarApi(
    sam,
    new FakeCalendar([holiday, standup, lunch]).fakes()
  );

  return playApp({ url: "/calendar", api }, () =>
    Effect.gen(function* () {
      const morning = yield* HtmlPlay.make(TodayPanel, { now: 9 * HOUR });
      yield* morning.expect(role("link", { name: /Standup/u })).toExist();
      yield* morning.expect(role("link", { name: /Lunch/u })).toBeAbsent();

      const evening = yield* HtmlPlay.make(TodayPanel, { now: 18 * HOUR });
      yield* evening.expect(text("Tomorrow:")).toExist();
      yield* evening.expect(role("link", { name: /Lunch/u })).toExist();
      // Once, though it goes on through tomorrow.
      yield* evening.expect(role("link", { name: /Holiday/u })).toHaveCount(1);
      yield* evening.expect(role("link", { name: /Standup/u })).toBeAbsent();
    }).pipe(Effect.provide(ModuleSeeds.layer))
  );
});

test("every weekday, picked for a Saturday, starts on the Monday", () => {
  const api = calendarApi(sam, new FakeCalendar().fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      // Saturday 3 January 1970, 9 to 10.
      yield* goto(`/calendar?dialog=new:${2 * DAY + 9 * HOUR}`);
      const editor = dialog("New event");
      yield* play.type(inside(editor, label("Title")), "Standup");
      yield* play.click(inside(editor, role("combobox", { name: "Repeat" })));
      yield* play.click(
        role("option", { name: "Every weekday (Monday to Friday)" })
      );
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      expect(api.bodies("POST", "/api/calendar/events")).toMatchObject([
        {
          start: 4 * DAY + 9 * HOUR,
          end: 4 * DAY + 10 * HOUR,
          rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
        },
      ]);
    })
  );
});

test("a cancelled invitation can only be taken off the calendar", () => {
  const kickOff = occurrence({
    title: "Kick-off",
    start: 10 * HOUR,
    end: 11 * HOUR,
    status: "cancelled",
    answer: "ACCEPTED",
    organizer: {
      address: "carol@partner.example",
      name: "Carol",
      mailboxId: null,
    },
    attendees: [{ address: "sam@example.com", name: null, status: "ACCEPTED" }],
  });

  const api = calendarApi(sam, new FakeCalendar([kickOff]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Kick-off/u }));
      const details = dialog("Kick-off");
      yield* play
        .expect(inside(details, role("button", { name: "Remove" })))
        .toExist();
      yield* play
        .expect(inside(details, role("button", { name: "Edit" })))
        .toBeAbsent();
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

      for (const name of ["Booking pages", "Calendar settings"]) {
        yield* follow(play, inside(side, role("link", { name })));
        yield* play.expect(month).toBeAbsent();
        yield* play.expect(side).toExist();
        expect(browser.url()).toContain("/calendar?");
        expect(play.root.head().title).toBe(`${name} · OpenWorkspace`);
      }

      // Its dialogs open over it.
      yield* play.click(role("button", { name: "New calendar" }));
      yield* play.expect(dialog("New calendar")).toExist();
      yield* play.click(
        inside(dialog("New calendar"), role("button", { name: "Cancel" }))
      );

      yield* follow(play, role("link", { name: "Back to calendar" }));
      yield* play.expect(month).toExist();
      expect(play.root.head().title).toBe("Calendar · OpenWorkspace");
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
        yield* play.click(role("radio", { name: "Sunday" }));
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

      // What the organizer wrote isn't sent, so it stays.
      expect(sent).toEqual({ scope: "all", occurrence: null, notify: true });
    })
  );
});

test("one event of a series moved to another day keeps the series' words", () => {
  // Every Thursday.
  const weekly = occurrence({
    title: "Weekly",
    start: 10 * HOUR,
    end: 11 * HOUR,
    rrule: "FREQ=WEEKLY;BYDAY=TH",
    occurrence: 10 * HOUR,
  });

  const api = calendarApi(sam, new FakeCalendar([weekly]).fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Weekly/u }));
      yield* play.click(
        inside(dialog("Weekly"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");
      const starts = inside(editor, label("Starts"));
      yield* play.focus(starts);
      yield* play.type(starts, "1/2/1970");
      yield* play.blur(starts);
      yield* play
        .expect(inside(editor, role("combobox", { name: "Repeat" })))
        .toHaveText("Every week on Thursday");
    })
  );
});

const product: Calendar = {
  id: "cal_product",
  name: "Product",
  color: "c3",
  hidden: false,
  isDefault: false,
  teamId: "team_product",
  feed: false,
};

test("a team's calendar is listed apart, takes events, and isn't set up by its people", () => {
  const calendar = new FakeCalendar([standup]);
  calendar.calendars = [...calendar.calendars, product];
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const teams = role("list", { name: "Teams' calendars" });
      const show = role("checkbox", { name: "Show Product" });
      yield* play.expect(inside(teams, show)).toBeChecked();
      yield* play
        .expect(inside(role("list", { name: "Your calendars" }), show))
        .toBeAbsent();

      yield* play.click(role("button", { name: "New event" }));
      const editor = dialog("New event");
      const busy = inside(editor, role("switch", { name: "Show me as busy" }));
      yield* play.type(inside(editor, label("Title")), "Sprint review");
      yield* play.expect(busy).toExist();
      yield* play.click(inside(editor, role("combobox", { name: "Calendar" })));
      yield* play.click(role("option", { name: "Product (team)" }));

      // Its events are the team's: they remind all of it, and make no one busy.
      yield* play.expect(busy).toBeAbsent();
      yield* play
        .expect(inside(editor, text("Everyone on the team gets it.")))
        .toExist();
      yield* play.click(inside(editor, role("button", { name: "Add event" })));
      yield* play.expect(editor).toBeAbsent();
      expect(api.bodies("POST", "/api/calendar/events")).toMatchObject([
        { calendarId: "cal_product", title: "Sprint review" },
      ]);

      yield* goto("/settings/calendar");
      const rows = role("list", { name: "Your calendars" });
      yield* play.expect(inside(rows, text("Calendar"))).toExist();
      yield* play.expect(inside(rows, text("Product"))).toBeAbsent();
      yield* play.click(role("combobox", { name: "New events go to" }));
      yield* play.expect(role("option", { name: "Calendar" })).toExist();
      yield* play.expect(role("option", { name: /^Product/u })).toBeAbsent();
    })
  );
});

test("a profile for an iPhone or Mac comes with its link, or with why there's none", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());
  const url = "https://example.com/calendar-profile/token";

  const refusal =
    "You can have at most 25 app passwords. Revoke one you don't use.";

  let full = true;

  api.answer({
    calendars: {
      startProfile: () =>
        full
          ? { ok: false, error: { code: "BAD_REQUEST", message: refusal } }
          : { ok: true, url },
    },
  });

  return playApp({ url: "/settings/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Add calendars" }));
      const profile = dialog("Add to iPhone, iPad or Mac");
      const make = inside(profile, role("button", { name: "Make a profile" }));
      const download = inside(profile, role("link", { name: /^Download/u }));

      yield* play.click(make);
      yield* play.expect(inside(profile, role("alert"))).toHaveText(refusal);
      yield* play.expect(download).toBeAbsent();

      full = false;
      yield* play.click(make);
      yield* play.expect(and(download, attr("href", url))).toExist();
      yield* play.expect(inside(profile, role("img"))).toExist();
      yield* play.expect(make).toBeAbsent();

      // A Home Screen app can't take a profile, so Safari is asked to.
      yield* TestMediaQueries.set(homeScreenQuery, true);
      yield* play
        .expect(
          and(
            download,
            attr("href", "x-safari-https://example.com/calendar-profile/token")
          )
        )
        .toExist();
    })
  );
});

test("an invitation can't be put on a team's calendar", () => {
  const invitation = occurrence({
    title: "Kickoff",
    start: 12 * HOUR,
    end: 13 * HOUR,
    answer: "ACCEPTED",
    organizer: { address: "zoe@partner.example", name: "Zoe", mailboxId: null },
  });

  const calendar = new FakeCalendar([invitation]);
  calendar.calendars = [...calendar.calendars, product];

  return playApp(
    { url: "/calendar", api: calendarApi(sam, calendar.fakes()) },
    (play) =>
      Effect.gen(function* () {
        yield* play.click(role("button", { name: /^Kickoff/u }));
        yield* play.click(
          inside(dialog("Kickoff"), role("button", { name: "Edit" }))
        );
        yield* play.click(
          inside(dialog("Edit event"), role("combobox", { name: "Calendar" }))
        );
        yield* play.expect(role("option", { name: "Calendar" })).toExist();
        yield* play.expect(role("option", { name: /^Product/u })).toBeAbsent();
      })
  );
});

test("guests a teammate invited are told from their address, or from one's own", () => {
  const workshop = occurrence({
    title: "Workshop",
    start: 12 * HOUR,
    end: 13 * HOUR,
    calendarId: product.id,
    organizer: {
      address: "kate@demo.example",
      name: "Kate",
      mailboxId: "mbx_kate",
    },
    attendees: [
      { address: "zoe@partner.example", name: null, status: "ACCEPTED" },
    ],
  });

  const calendar = new FakeCalendar([workshop]);
  calendar.calendars = [...calendar.calendars, product];
  calendar.senders = [
    { mailboxId: "mbx_sam", address: "sam@demo.example", name: "Sam" },
  ];
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: /^Workshop/u }));
      yield* play.click(
        inside(dialog("Workshop"), role("button", { name: "Edit" }))
      );
      const editor = dialog("Edit event");

      const from = inside(
        editor,
        role("combobox", { name: "Send invitations from" })
      );

      yield* play.expect(from).toHaveText("kate@demo.example");
      yield* play.click(from);
      yield* play.click(role("option", { name: "sam@demo.example" }));
      yield* play.click(inside(editor, role("button", { name: "Save" })));
      yield* play.expect(editor).toBeAbsent();
      expect(
        api.bodies("PUT", `/api/calendar/events/${workshop.eventId}`)
      ).toMatchObject([{ mailboxId: "mbx_sam" }]);
    })
  );
});

/** Administration as someone who may manage people, teams and calendars. */
function adminApi() {
  const directory = demoDirectory();
  const api = calendarApi(sam, new FakeCalendar().fakes());

  api.answer({
    adminPeople: {
      state: () => stateOf(directory, sam),
      userSessions: () => ({ ok: true, sessions: [] }),
      userAppPasswords: () => ({ ok: true, passwords: [] }),
    },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
  });

  return { api, directory };
}

test("a team's calendar is turned on, colored and deleted on the team's page", () => {
  const { api, directory } = adminApi();
  let shared: TeamCalendar | null = null;

  api.answer({
    calendarAdmin: {
      team: () => ({ ok: true, calendar: shared }),
      saveTeam: ({ payload }) => {
        const calendar = { color: payload.color ?? "c2", events: 3 } as const;
        shared = calendar;

        return { ok: true, calendar };
      },
      deleteTeam: () => {
        shared = null;

        return { ok: true };
      },
      teamBooking: () => ({
        ok: true,
        types: [],
        base: "https://example.com/book",
        handle: "team",
        people: [],
        senders: null,
      }),
    },
  });

  const url = `/admin/teams/${directory.teams[0]?.id ?? ""}`;

  return playApp({ url, api }, (play) =>
    Effect.gen(function* () {
      const card = role("region", { name: "Calendar" });
      const turnOn = inside(card, role("button", { name: "Turn on" }));
      const green = inside(card, role("radio", { name: "Green" }));

      yield* play.click(turnOn);
      yield* play
        .expect(inside(card, role("radio", { name: "Orange" })))
        .toHaveAttribute("aria-checked", "true");
      yield* play.click(green);
      yield* play.expect(green).toHaveAttribute("aria-checked", "true");

      yield* play.click(
        inside(card, role("button", { name: "Delete the team's calendar" }))
      );

      const asked = role("alertdialog", {
        name: "Delete the team's calendar?",
      });

      yield* play
        .expect(inside(asked, text("3\u00A0events are deleted")))
        .toExist();
      yield* play.click(
        inside(asked, role("button", { name: "Delete calendar" }))
      );
      yield* play.expect(asked).toBeAbsent();
      yield* play.expect(turnOn).toExist();
    })
  );
});

test("a person's calendar data is deleted on their page, once they have some", () => {
  const { api, directory } = adminApi();

  let person: CalendarPerson | null = {
    calendars: 1,
    events: 12,
    bookingTypes: 1,
    upcomingBookings: 2,
  };

  api.answer({
    calendarAdmin: {
      person: () => ({ ok: true, person }),
      erase: () => {
        person = null;

        return { ok: true, cancelled: 2 };
      },
    },
  });

  const other = directory.users.find((user) => user.id !== sam.id);

  return playApp({ url: `/admin/people/${other?.id ?? ""}`, api }, (play) =>
    Effect.gen(function* () {
      const card = role("region", { name: "Calendar" });
      yield* play.click(inside(card, role("button", { name: "Delete data" })));

      const asked = role("alertdialog", {
        name: "Delete their calendar data?",
      });

      yield* play.click(
        inside(asked, role("button", { name: "Delete calendar data" }))
      );
      yield* play
        .expect(text("Calendar data deleted, 2\u00A0bookings cancelled"))
        .toExist();
      yield* play.expect(card).toBeAbsent();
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

test("closing an event asks first when something was entered, and Cancel doesn't", () => {
  const calendar = new FakeCalendar([standup]);
  const api = calendarApi(sam, calendar.fakes());

  return playApp({ url: "/calendar", api }, (play) =>
    Effect.gen(function* () {
      const editor = dialog("New event");
      const question = role("alertdialog", { name: "Discard your changes?" });
      const open = role("button", { name: "New event" });
      const close = inside(editor, role("button", { name: "Close" }));
      const title = inside(editor, label("Title"));

      // Nothing entered: nothing to ask about.
      yield* play.click(open);
      yield* play.click(close);
      yield* play.expect(editor).toBeAbsent();

      yield* play.click(open);
      yield* play.type(title, "Lunch");
      yield* play.click(close);
      yield* play.expect(question).toExist();
      yield* play.click(
        inside(question, role("button", { name: "Keep editing" }))
      );
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(title).toHaveValue("Lunch");
      yield* play.click(close);
      yield* play.click(
        inside(question, role("button", { name: "Discard changes" }))
      );
      yield* play.expect(editor).toBeAbsent();

      // Opened again it is empty, and Cancel closes it at once.
      yield* play.click(open);
      yield* play.expect(title).toHaveValue("");
      yield* play.type(title, "Lunch");
      yield* play.click(inside(editor, role("button", { name: "Cancel" })));
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(editor).toBeAbsent();
    })
  );
});
