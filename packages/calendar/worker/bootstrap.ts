import { createDb } from "@open-workspace/core/module";
import type { WorkspaceModule } from "@open-workspace/core/module";

import type { CalendarStartup } from "../shared/api.ts";
import { CALENDAR_PATH } from "../shared/module.ts";
import { DAY_MS } from "../shared/time.ts";
import { occurrencesIn, publicPreferences } from "./api.ts";
import { listCalendars, publicCalendar } from "./store.ts";

const nothing: typeof CalendarStartup.Type = { calendars: null, events: null };

/**
 * The calendar's startup data for the two screens that open with it, Home
 * (its Today panel) and the calendar: the calendars, the preferences and the
 * events around today, the week it's in and a day more in any zone. A person
 * whose time zone isn't known yet has none: the list request sets it from
 * their device's.
 */
export const calendarBootstrap: NonNullable<WorkspaceModule["bootstrap"]> = {
  load: async (c, { pathname }) => {
    if (pathname !== "/" && pathname !== CALENDAR_PATH) return nothing;

    const db = createDb(c.env.DB);
    const userId = c.get("user").id;
    const day = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const from = day - 8 * DAY_MS;
    const to = day + 10 * DAY_MS;
    const { prefs, rows } = await listCalendars(db, userId);

    if (!prefs.timeZoneSet) return nothing;

    return {
      calendars: {
        ok: true,
        calendars: rows.map((row) =>
          publicCalendar(row, prefs.defaultCalendarId)
        ),
        preferences: publicPreferences(prefs),
      },
      events: {
        from,
        to,
        occurrences: await occurrencesIn(db, userId, from, to),
      },
    } satisfies typeof CalendarStartup.Type;
  },
};
