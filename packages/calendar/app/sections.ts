import { preloadedLazy } from "@open-workspace/core/ui";

/**
 * The calendar's own settings, each its own chunk: shown in Settings, and
 * in the calendar's place on its screen (`?page=`), so its month and
 * calendars stay beside them.
 */
export const CalendarSettings = preloadedLazy("CalendarSettings", () =>
  import("./calendar-settings.ts").then((m) => m.CalendarSettings)
);

export const BookingSettings = preloadedLazy("BookingSettings", () =>
  import("./booking-settings.ts").then((m) => m.BookingSettings)
);
