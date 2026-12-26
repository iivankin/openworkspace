import type { ClientModule, ScreenContext } from "@open-workspace/core/ui";
import { lazyFallback, preloadedLazy } from "@open-workspace/core/ui";
// Declares mail's slots (`extensions` below). Types only: without mail
// installed, its entries are never shown.
import type {} from "@open-workspace/email/client";
import type { Html } from "effect/ui/html";
import { CalendarClock, CalendarDays } from "lucide";

import "./calendar.css";

import {
  CALENDAR_MODULE,
  CALENDAR_PATH,
  calendarWebhookEvents,
} from "../shared/module";
import { CalendarBackground } from "./background";
import { BookingSettings, CalendarSettings } from "./sections";

// Each screen is its own chunk, loaded before it first shows.
const CalendarPage = preloadedLazy("CalendarPage", () =>
  import("./calendar-page.ts").then((m) => m.CalendarPage)
);

const TodayPanel = preloadedLazy("TodayPanel", () =>
  import("./today-panel.ts").then((m) => m.TodayPanel)
);

const InviteCard = preloadedLazy("InviteCard", () =>
  import("./invite-card.ts").then((m) => m.InviteCard)
);

const MailEventCard = preloadedLazy("MailEventCard", () =>
  import("./mail-event-card.ts").then((m) => m.MailEventCard)
);

const TeamCalendarPanel = preloadedLazy("TeamCalendarPanel", () =>
  import("./admin-panels.ts").then((m) => m.TeamCalendarPanel)
);

const TeamBookingPanel = preloadedLazy("TeamBookingPanel", () =>
  import("./admin-panels.ts").then((m) => m.TeamBookingPanel)
);

const PersonCalendarPanel = preloadedLazy("PersonCalendarPanel", () =>
  import("./admin-panels.ts").then((m) => m.PersonCalendarPanel)
);

const calendarScreen = <M>(h: Html.H<M>, context: ScreenContext) =>
  CalendarPage(h, {
    key: "calendar",
    props: {
      search: context.search,
      dialog: context.dialog,
      now: context.now,
    },
    fallback: lazyFallback(h),
  });

/** The calendar's part of the browser app; `Calendar()` points the build here. */
const calendar: ClientModule = {
  name: CALENDAR_MODULE,
  app: { label: "Calendar", icon: CalendarDays, path: CALENDAR_PATH },
  routes: [{ prefix: CALENDAR_PATH, view: calendarScreen }],
  background: (h) => CalendarBackground(h, { key: "calendar-background" }),
  // The calendar's view and day (`?view=week&date=2026-12-24`), and what's open in its place (`?page=booking`).
  search: ["view", "date", "page"],
  homePanels: [
    {
      id: "today",
      view: (h, context) =>
        TodayPanel(h, {
          key: "calendar-today",
          props: { now: context.now },
          fallback: () => h.span.attr("hidden", ""),
        }),
    },
  ],
  settings: [
    {
      id: "calendar",
      label: "Calendar",
      icon: CalendarDays,
      description:
        "Time zone, calendars, subscription links, import and export.",
      view: (h, context) =>
        CalendarSettings(h, {
          key: "calendar-settings",
          props: { dialog: context.dialog },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "booking",
      label: "Booking pages",
      icon: CalendarClock,
      description: "Pages where people book time with you.",
      view: (h, context) =>
        BookingSettings(h, {
          key: "booking-settings",
          props: {
            dialog: context.dialog,
            now: context.now,
          },
          fallback: lazyFallback(h),
        }),
    },
  ],
  person: [
    {
      id: "calendar",
      view: (h, context) =>
        PersonCalendarPanel(h, {
          key: `calendar-${context.personId}`,
          props: { userId: context.personId },
          fallback: () => h.span.attr("hidden", ""),
        }),
    },
  ],
  team: [
    {
      id: "calendar",
      view: (h, context) =>
        TeamCalendarPanel(h, {
          key: `calendar-${context.teamId}`,
          props: { teamId: context.teamId },
          fallback: () => h.span.attr("hidden", ""),
        }),
    },
    {
      id: "booking",
      view: (h, context) =>
        TeamBookingPanel(h, {
          key: `booking-${context.teamId}`,
          props: { teamId: context.teamId, dialog: context.dialog },
          fallback: () => h.span.attr("hidden", ""),
        }),
    },
  ],
  personErasure: "Their own calendars, events and booking pages are deleted.",
  extensions: {
    // Above a message with an invitation: what it is, and Accept, Maybe or Decline.
    "email.messageCards": [
      {
        id: "calendar.invitation",
        contentTypes: ["text/calendar", "application/ics"],
        view: (h, { mailboxId, messageId }) =>
          InviteCard(h, {
            key: `invite-${messageId}`,
            props: { mailboxId, messageId },
            fallback: () => h.span.attr("hidden", ""),
          }),
      },
    ],
    // Above a plain message that names an appointment: "Add to calendar".
    "email.everyMessageCards": [
      {
        id: "calendar.mailEvent",
        view: (h, { mailboxId, messageId, receivedAt }) =>
          MailEventCard(h, {
            key: `mail-event-${messageId}`,
            props: { mailboxId, messageId, receivedAt },
            fallback: () => h.span.attr("hidden", ""),
          }),
      },
    ],
  },
  webhookEvents: calendarWebhookEvents,
};

export default calendar;
