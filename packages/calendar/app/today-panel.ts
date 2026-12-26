import { Icon, keepLoaded, PanelLoading } from "@open-workspace/core/ui";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CalendarDays, ChevronRight } from "lucide";

import { CALENDAR_PATH } from "../shared/module";
import { DAY_MS } from "../shared/time";
import { CalendarClient, calendarsArgs, GetCalendars, GetEvents } from "./api";
import {
  carriedText,
  formatTime,
  inAllDayRow,
  isoDay,
  onDay,
  todayWall,
  toWall,
  wallOf,
} from "./dates";

const ROWS = 5;

/** The rows held while it loads: about as many as most days have. */
const LOADING_ROWS = 3;

/**
 * A panel on Home: what's left of today, and tomorrow's first events when
 * today is done. Read-only; a row opens the event on the calendar.
 */
export const TodayPanelNoDeps = Html.component({
  name: "TodayPanel",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
  queries: {
    calendars: { query: GetCalendars, args: () => calendarsArgs },
    // Asked beside the calendars, not after them: a day either side of
    // today and tomorrow covers them in any zone, and the view picks them
    // out in the person's. The same range all (UTC) day.
    events: {
      query: GetEvents,
      args: ($) => {
        const day = Math.floor($.props.now / DAY_MS) * DAY_MS;

        return { query: { from: day - DAY_MS, to: day + 3 * DAY_MS } };
      },
    },
  },
}).make({
  init: () => null,
  update: {},
  view: (h) => {
    const { now } = h.props;

    return h.div.class("cal-home").children(
      h.h2
        .class("cal-home-title")
        .children(
          h.a
            .attr("href", CALENDAR_PATH)
            .children(
              h.span.class("cal-home-icon").children(Icon(h, CalendarDays)),
              "Today",
              Icon(h, ChevronRight)
            )
        ),
      // Both, or the rows would show in UTC first.
      AsyncResult.isInitial(h.queries.calendars) &&
        !AsyncResult.isFailure(h.queries.events)
        ? PanelLoading(h, LOADING_ROWS, 2)
        : AsyncResult.match(keepLoaded(h.queries.events), {
            onInitial: () => PanelLoading(h, LOADING_ROWS, 2),
            onFailure: () =>
              h.p
                .class("cal-home-note")
                .children("Your calendar couldn't be loaded."),
            onSuccess: ({ value }) => {
              const timeZone = Option.match(
                AsyncResult.value(h.queries.calendars),
                {
                  onNone: () => "UTC",
                  onSome: ({ preferences }) => preferences.timeZone,
                }
              );

              const today = todayWall(now, timeZone);
              const nowWall = toWall(now, timeZone);

              const items = value.occurrences
                .filter(
                  (occurrence) =>
                    occurrence.status !== "cancelled" &&
                    occurrence.answer !== "DECLINED"
                )
                .map((occurrence) => ({
                  occurrence,
                  wall: wallOf(occurrence, timeZone),
                }))
                .sort(
                  (a, b) =>
                    Number(b.occurrence.allDay) - Number(a.occurrence.allDay) ||
                    a.wall.start - b.wall.start
                );

              const left = items.filter(
                ({ wall }) => onDay(wall, today) && wall.end > nowWall
              );

              // What goes on through both is under today.
              const tomorrow = items.filter(
                (item) =>
                  onDay(item.wall, today + DAY_MS) && !left.includes(item)
              );

              const timed = left.some(
                ({ occurrence, wall }) => !inAllDayRow(occurrence, wall)
              );

              // With nothing at an hour left today, tomorrow's too, in the rows it has.
              const both = !timed && tomorrow.length > 0;
              const first = left.slice(0, both ? ROWS - 1 : ROWS);
              const next = both ? tomorrow.slice(0, ROWS - first.length) : [];

              const more =
                left.length > first.length
                  ? {
                      day: today,
                      text: `${left.length - first.length} more today`,
                    }
                  : both && tomorrow.length > next.length
                    ? {
                        day: today + DAY_MS,
                        text: `${tomorrow.length - next.length} more tomorrow`,
                      }
                    : null;

              const note = both
                ? null
                : left.length > 0
                  ? "That's all for today"
                  : items.some(({ wall }) => onDay(wall, today))
                    ? "Nothing more today or tomorrow"
                    : "Nothing planned today or tomorrow";

              const rows = (shown: typeof items, day: number) =>
                shown.length > 0 &&
                h.ul
                  .key(`rows-${day}`)
                  .class("cal-home-rows")
                  .children(
                    shown.map(({ occurrence, wall }) =>
                      h.li.key(occurrence.key).children(
                        h.a
                          .class(
                            "cal-home-row",
                            occurrence.answer === "NEEDS-ACTION" &&
                              "cal-pending"
                          )
                          .attr(
                            "href",
                            `${CALENDAR_PATH}?view=day&date=${isoDay(day)}&dialog=${encodeURIComponent(`event:${occurrence.key}`)}`
                          )
                          .children(
                            h.time.children(
                              carriedText(occurrence, wall, day) ??
                                formatTime(wall.start)
                            ),
                            h.span.children(
                              h.b(occurrence.title),
                              (occurrence.location !== "" ||
                                occurrence.attendees.length > 0) &&
                                h.small(
                                  occurrence.location ||
                                    occurrence.attendees
                                      .slice(0, 3)
                                      .map(
                                        (guest) => guest.name ?? guest.address
                                      )
                                      .join(", ")
                                )
                            )
                          )
                      )
                    )
                  );

              return [
                h.div
                  .class("cal-home-days")
                  .children(
                    rows(first, today),
                    both &&
                      h.p
                        .class("cal-home-sub")
                        .children(
                          left.length > 0
                            ? "Tomorrow:"
                            : "Nothing more today. Tomorrow:"
                        ),
                    rows(next, today + DAY_MS)
                  ),
                more === null
                  ? note !== null && h.p.class("cal-home-note").children(note)
                  : h.a
                      .class("cal-home-note")
                      .attr(
                        "href",
                        `${CALENDAR_PATH}?view=day&date=${isoDay(more.day)}`
                      )
                      .children(more.text),
              ];
            },
          })
    );
  },
});

export const TodayPanel = TodayPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetCalendars.layer, GetEvents.layer).pipe(
      Layer.provideMerge(CalendarClient.layer)
    )
  )
);
