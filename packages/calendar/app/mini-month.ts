import { Icon } from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { DateTime, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Calendar } from "effect/ui/kit";
import { ChevronLeft, ChevronRight } from "lucide";

const MiniMonthProps = Schema.Struct({
  /** The day the screen is on, and the days it shows: wall numbers, as in `dates.ts`. */
  day: Schema.Number,
  shown: Schema.Array(Schema.Number),
  today: Schema.Number,
  weekStart: Schema.Literals(["monday", "sunday"]),
});

const MiniMonthMessage = UiSchema.TaggedEnum({
  Picked: { day: Schema.Number },
  RequestedMonth: { month: Schema.DateTimeUtc },
});

const MiniMonthEvents = UiSchema.TaggedEnum({
  Picked: { day: Schema.Number },
});

/** The month beside the calendar: where the days on screen are, and a way to any other. */
export const MiniMonth = Html.component({
  name: "MiniMonth",
  props: MiniMonthProps,
  model: Schema.Struct({
    /** The month looked at, from which day: once the screen goes to another, its month shows. */
    browsed: Schema.NullOr(
      Schema.Struct({ from: Schema.Number, month: Schema.DateTimeUtc })
    ),
  }),
  message: MiniMonthMessage,
  events: MiniMonthEvents,
}).make({
  init: () => ({ browsed: null }),
  update: {
    Picked: ($, { day }) =>
      $.evolve({ browsed: null }).emit(MiniMonthEvents.Picked({ day })),
    RequestedMonth: ($, { month }) =>
      $.evolve({ browsed: { from: $.props.day, month } }),
  },
  view: (h, { browsed }) => {
    const { props } = h;
    const day = DateTime.makeUnsafe(props.day);
    const shown = new Set(props.shown);

    return Calendar(h, {
      props: {
        locale: dateLocale,
        value: day,
        month: browsed?.from === props.day ? browsed.month : day,
        today: DateTime.makeUnsafe(props.today),
        firstDayOfWeek: props.weekStart === "monday" ? 1 : 0,
      },
      onEmit: {
        Picked: ({ date }) =>
          MiniMonthMessage.Picked({ day: DateTime.toEpochMillis(date) }),
        RequestedMonth: ({ month }) =>
          MiniMonthMessage.RequestedMonth({ month }),
      },
      view: (calendar) =>
        calendar.root(h.div.class("cal-mini")).children(
          calendar.months.map((month) =>
            h.div.key("month").children(
              h.div
                .class("cal-mini-head")
                .children(
                  month.heading(h.h2).children(month.title),
                  calendar
                    .previous(
                      h.button
                        .class("cal-mini-step")
                        .attr("aria-label", "Earlier month")
                    )
                    .children(Icon(h, ChevronLeft)),
                  calendar
                    .next(
                      h.button
                        .class("cal-mini-step")
                        .attr("aria-label", "Later month")
                    )
                    .children(Icon(h, ChevronRight))
                ),
              month.grid(h.table).children(
                h.thead.children(
                  h.tr.children(
                    calendar.weekdays.map((weekday, index) =>
                      calendar
                        .weekday({ element: h.th.key(weekday.long), index })
                        .attr("abbr", weekday.long)
                        .children(weekday.short.slice(0, 2))
                    )
                  )
                ),
                h.tbody.children(
                  month.weeks.map((week, index) =>
                    h.tr.key(`week-${index}`).children(
                      week.map((date) => {
                        const at = DateTime.toEpochMillis(date);

                        return month
                          .cell({
                            element: h.td
                              .key(String(at))
                              .class(shown.has(at) && "cal-mini-shown"),
                            date,
                          })
                          .children(
                            month
                              .day({ element: h.button, date })
                              .children(
                                String(DateTime.getPartUtc(date, "day"))
                              )
                          );
                      })
                    )
                  )
                )
              )
            )
          )
        ),
    });
  },
});
