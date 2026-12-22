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
  MANAGE_CALENDARS,
} from "../shared/module";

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

const CalendarAdmin = preloadedLazy("CalendarAdmin", () =>
  import("./calendar-admin.ts").then((m) => m.CalendarAdmin)
);

const CalendarSettings = preloadedLazy("CalendarSettings", () =>
  import("./calendar-settings.ts").then((m) => m.CalendarSettings)
);

const BookingSettings = preloadedLazy("BookingSettings", () =>
  import("./booking-settings.ts").then((m) => m.BookingSettings)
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
  // The calendar's view and day (`?view=week&date=2026-12-24`).
  search: ["view", "date"],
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
  admin: [
    {
      id: "calendars",
      label: "Calendars",
      title: "Calendars",
      icon: CalendarDays,
      permission: MANAGE_CALENDARS,
      description:
        "Booking page addresses, and deleting someone's calendar data.",
      view: (h) =>
        CalendarAdmin(h, { key: "calendar-admin", fallback: lazyFallback(h) }),
    },
  ],
  personErasure: "Their calendars, events and booking pages are deleted.",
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
        view: (h, { mailboxId, messageId }) =>
          MailEventCard(h, {
            key: `mail-event-${messageId}`,
            props: { mailboxId, messageId },
            fallback: () => h.span.attr("hidden", ""),
          }),
      },
    ],
  },
  webhookEvents: calendarWebhookEvents,
};

export default calendar;
