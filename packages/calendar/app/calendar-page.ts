import {
  addToast,
  AppRoute,
  EmptyState,
  Icon,
  LoadFailed,
  StepDialog,
} from "@open-workspace/core/ui";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Link2,
  Plus,
  Settings2,
} from "lucide";

import type { Calendar, Occurrence, Preferences } from "../shared/api";
import { CALENDAR_PATH } from "../shared/module";
import { DAY_MS } from "../shared/time";
import {
  CalendarClient,
  failureMessage,
  GetCalendars,
  calendarsArgs,
  GetEvents,
  UpdateCalendar,
} from "./api";
import {
  dayFromSearch,
  daysOf,
  formatHour,
  formatLongDay,
  formatShortDay,
  formatTime,
  formatWeekday,
  HOUR_PX,
  inAllDayRow,
  isoDay,
  onDay,
  placeDay,
  rangeOf,
  step,
  titleOf,
  todayWall,
  toWall,
  views,
  wallOf,
} from "./dates";
import type { CalendarView } from "./dates";
import { DeleteEventDialog, EventDetails } from "./event-details";
import { EventEditor } from "./event-editor";

/** Goes to another day or view of the calendar, in place of this one. */
export class NavigateCalendar extends Command.Service<NavigateCalendar>()(
  "calendar/NavigateCalendar",
  { args: { href: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ href }) =>
        router.navigate(href, { replace: true }).pipe(Effect.asVoid);
    })
  );
}

/** The hours grid opens scrolled to the working day, once per view. */
const ScrollToHour = Mount.make(
  "calendar/ScrollToHour",
  { args: { view: Schema.String, hour: Schema.Number } },
  (node: HTMLElement, { view, hour }) =>
    Effect.sync(() => {
      if (node.dataset["scrolledFor"] !== view) {
        node.dataset["scrolledFor"] = view;
        node.scrollTop = Math.max(0, hour * HOUR_PX - 8);
      }
    }).pipe(Effect.andThen(Effect.never))
);

const viewLabels: Record<CalendarView, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  agenda: "Agenda",
};

export const CalendarPageMessage = UiSchema.TaggedEnum({
  ChangedViewport: { phone: Schema.Boolean },
  ClickedStep: { by: Schema.Literals([1, -1]) },
  ClickedToday: {},
  PickedView: { view: Schema.Literals(views) },
  ClickedDay: { day: Schema.Number },
  ClickedSlot: { wall: Schema.Number, allDay: Schema.Boolean },
  ClickedNew: {},
  ClickedEvent: { key: Schema.String },
  ToggledCalendar: { id: Schema.String, hidden: Schema.Boolean },
  FailedToggleCalendar: { message: Schema.String },
  RequestedEdit: {},
  RequestedDelete: {},
  RequestedCloseDialog: {},
  Notified: { message: Schema.String, failed: Schema.Boolean },
  /** A dialog finished (saved, deleted): it closes and says so. */
  Finished: { message: Schema.String },
});

type Msg = typeof CalendarPageMessage.Type;

const CalendarPageProps = Schema.Struct({
  /** The query string, without "?" or `dialog`. */
  search: Schema.String,
  /** `?dialog=`: `event:<key>`, `edit:<key>`, `delete:<key>`, `new` or `new:<wall>[:allday]`. */
  dialog: Schema.NullOr(Schema.String),
  now: Schema.Number,
});

type Props = typeof CalendarPageProps.Type;

/** Where the screen is: the URL's view and day, read in the person's zone. */
function placeOf(props: Props, phone: boolean, timeZone: string) {
  const params = new URLSearchParams(props.search);
  const asked = params.get("view");

  const view: CalendarView =
    views.find((item) => item === asked) ?? (phone ? "day" : "week");

  const today = todayWall(props.now, timeZone);
  const day = dayFromSearch(params.get("date"), today);

  return { view, day, today };
}

const hrefOf = (view: CalendarView, day: number, today: number) => {
  const params = new URLSearchParams();

  params.set("view", view);

  if (day !== today) params.set("date", isoDay(day));

  return `${CALENDAR_PATH}?${params.toString()}`;
};

type Dialog =
  | { readonly kind: "event" | "edit" | "delete"; readonly key: string }
  | {
      readonly kind: "new";
      readonly wall: number | null;
      readonly allDay: boolean;
    };

function dialogOf(value: string | null) {
  if (value === null) return null;
  const [kind, ...rest] = value.split(":");

  if (kind === "event" || kind === "edit" || kind === "delete") {
    const key = rest.join(":");

    return key === "" ? null : ({ kind, key } satisfies Dialog);
  }

  if (kind === "new") {
    const wall = rest[0] === undefined ? null : Number(rest[0]);

    return {
      kind,
      wall: wall !== null && Number.isFinite(wall) ? wall : null,
      allDay: rest[1] === "allday",
    } satisfies Dialog;
  }

  return null;
}

const defaults: Preferences = {
  timeZone: "UTC",
  weekStart: "monday",
  defaultCalendarId: null,
  handle: null,
  mailEvents: true,
};

/** The screen at /calendar: a day, week, month or agenda of the person's calendars. */
export const CalendarPageNoDeps = Html.component({
  name: "CalendarPage",
  props: CalendarPageProps,
  model: Schema.Struct({ phone: Schema.Boolean }),
  message: CalendarPageMessage,
  queries: {
    calendars: { query: GetCalendars, args: () => calendarsArgs },
    events: {
      query: GetEvents,
      args: ($) => {
        if (!AsyncResult.isSuccess($.queries.calendars)) return undefined;
        const { preferences } = $.queries.calendars.value;
        const place = placeOf($.props, $.model.phone, preferences.timeZone);

        const range = rangeOf(
          daysOf(place.view, place.day, preferences.weekStart),
          preferences.timeZone
        );

        return { query: { from: range.from, to: range.to } };
      },
    },
  },
  restore: false,
}).make({
  init: () => ({ phone: false }),
  update: {
    ChangedViewport: ($, { phone }) => $.evolve({ phone }),
    ClickedStep: ($, { by }) => {
      const place = placeOf(
        $.props,
        $.model.phone,
        preferencesOf($.queries.calendars).timeZone
      );

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(
            place.view,
            step(place.view, place.day, by),
            place.today
          ),
        }).pipe(Command.asNoop)
      );
    },
    ClickedToday: ($) => {
      const place = placeOf(
        $.props,
        $.model.phone,
        preferencesOf($.queries.calendars).timeZone
      );

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(place.view, place.today, place.today),
        }).pipe(Command.asNoop)
      );
    },
    PickedView: ($, { view }) => {
      const place = placeOf(
        $.props,
        $.model.phone,
        preferencesOf($.queries.calendars).timeZone
      );

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(view, place.day, place.today),
        }).pipe(Command.asNoop)
      );
    },
    ClickedDay: ($, { day }) => {
      const place = placeOf(
        $.props,
        $.model.phone,
        preferencesOf($.queries.calendars).timeZone
      );

      return $.run(
        NavigateCalendar.make({ href: hrefOf("day", day, place.today) }).pipe(
          Command.asNoop
        )
      );
    },
    ClickedSlot: ($, { wall, allDay }) =>
      $.run(
        StepDialog.make({
          dialog: `new:${wall}${allDay ? ":allday" : ""}`,
        }).pipe(Command.asNoop)
      ),
    ClickedNew: ($) =>
      $.run(StepDialog.make({ dialog: "new" }).pipe(Command.asNoop)),
    ClickedEvent: ($, { key }) =>
      $.run(StepDialog.make({ dialog: `event:${key}` }).pipe(Command.asNoop)),
    ToggledCalendar: ($, { id, hidden }) =>
      $.run(
        UpdateCalendar.make({ params: { id }, payload: { hidden } }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              CalendarPageMessage.FailedToggleCalendar({
                message: failureMessage(error),
              }),
          })
        )
      ),
    FailedToggleCalendar: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar-toggle", message, "error")),
    RequestedEdit: ($) => {
      const open = dialogOf($.props.dialog);

      return open !== null && open.kind === "event"
        ? $.run(
            StepDialog.make({ dialog: `edit:${open.key}` }).pipe(Command.asNoop)
          )
        : $.model;
    },
    RequestedDelete: ($) => {
      const open = dialogOf($.props.dialog);

      return open !== null && open.kind === "event"
        ? $.run(
            StepDialog.make({ dialog: `delete:${open.key}` }).pipe(
              Command.asNoop
            )
          )
        : $.model;
    },
    RequestedCloseDialog: ($) =>
      $.run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    Notified: ($, { message, failed }) =>
      $.send(
        ToastProvider,
        addToast("calendar", message, failed ? "error" : "success")
      ),
    Finished: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar", message)).run(
        StepDialog.make({ dialog: null }).pipe(Command.asNoop)
      ),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(max-width: 760px)", (phone) =>
      CalendarPageMessage.ChangedViewport({ phone })
    ),
  ],
  view: (h, model) => {
    const { props } = h;

    return AsyncResult.match(h.queries.calendars, {
      onInitial: () => h.div.class("cal cal-loading").attr("aria-busy", "true"),
      onFailure: () =>
        h.div.class("page").children(LoadFailed(h, "your calendar")),
      onSuccess: ({ value }) => {
        const { calendars, preferences } = value;
        const place = placeOf(props, model.phone, preferences.timeZone);
        const days = daysOf(place.view, place.day, preferences.weekStart);

        const occurrences = AsyncResult.match(h.queries.events, {
          onInitial: () => null,
          onFailure: () => null,
          onSuccess: ({ value: events }) => events.occurrences,
        });

        const colors = new Map(
          calendars.map((calendar) => [calendar.id, calendar.color])
        );

        const context: ViewContext = {
          h,
          occurrences: occurrences ?? [],
          colors,
          timeZone: preferences.timeZone,
          now: props.now,
          today: place.today,
          days,
          phone: model.phone,
        };

        return h.div.class("cal").children(
          header(
            h,
            place.view,
            titleOf(place.view, days, place.day),
            place.day === place.today
          ),
          h.div.class("cal-body").children(
            !model.phone && sidebar(h, calendars, preferences),
            h.div
              .class("cal-main")
              .attr(
                "aria-busy",
                AsyncResult.isWaiting(h.queries.events) ? "true" : "false"
              )
              .children(
                AsyncResult.isFailure(h.queries.events)
                  ? h.div
                      .class("cal-failed")
                      .children(LoadFailed(h, "the events"))
                  : place.view === "month"
                    ? monthView(context, place.day)
                    : place.view === "agenda"
                      ? agendaView(context)
                      : timeGrid(context, place.view)
              )
          ),
          dialogs(h, props, calendars, preferences, occurrences, place.day)
        );
      },
    });
  },
});

const preferencesOf = (
  result: AsyncResult.AsyncResult<
    { readonly preferences: Preferences },
    unknown
  >
) => (AsyncResult.isSuccess(result) ? result.value.preferences : defaults);

function header(
  h: Html.H<Msg>,
  view: CalendarView,
  title: string,
  onToday: boolean
) {
  return h.header.class("cal-head").children(
    h.div.class("cal-nav").children(
      h.button
        .class("cal-icon-btn")
        .attrs({
          type: "button",
          "aria-label": `Previous ${view === "agenda" ? "days" : view}`,
        })
        .on("click", CalendarPageMessage.ClickedStep({ by: -1 }))
        .children(Icon(h, ChevronLeft)),
      h.button
        .class("cal-icon-btn")
        .attrs({
          type: "button",
          "aria-label": `Next ${view === "agenda" ? "days" : view}`,
        })
        .on("click", CalendarPageMessage.ClickedStep({ by: 1 }))
        .children(Icon(h, ChevronRight)),
      h.button
        .class("btn btn-quiet btn-sm")
        .attr("type", "button")
        .disabled(onToday)
        .on("click", CalendarPageMessage.ClickedToday())
        .children("Today")
    ),
    h.h1.attr("aria-live", "polite").children(title),
    h.div
      .class("segm cal-views")
      .attrs({ role: "group", "aria-label": "View" })
      .children(
        views.map((item) =>
          h.button
            .key(item)
            .attrs({
              type: "button",
              "aria-pressed": item === view ? "true" : "false",
            })
            .on("click", CalendarPageMessage.PickedView({ view: item }))
            .children(viewLabels[item])
        )
      ),
    h.button
      .class("btn btn-primary btn-sm cal-new")
      .attr("type", "button")
      .on("click", CalendarPageMessage.ClickedNew())
      .children(Icon(h, Plus), h.span("Event"))
  );
}

function sidebar(
  h: Html.H<Msg>,
  calendars: readonly Calendar[],
  preferences: Preferences
) {
  return h.aside
    .class("cal-side")
    .attr("aria-label", "Calendars")
    .children(
      h.h2.children("Calendars"),
      h.ul.class("cal-list").children(
        calendars.map((calendar) =>
          h.li.key(calendar.id).children(
            h.label.class("cal-check").children(
              h.input
                .attrs({
                  type: "checkbox",
                  "aria-label": `Show ${calendar.name}`,
                })
                .checked(!calendar.hidden)
                .on("change", ({ checked }) =>
                  CalendarPageMessage.ToggledCalendar({
                    id: calendar.id,
                    hidden: !checked,
                  })
                ),
              h.i.class("cal-swatch", calendar.color),
              h.span.children(calendar.name)
            )
          )
        )
      ),
      h.nav
        .class("cal-side-links")
        .children(
          h.a
            .attr(
              "href",
              AppRoute.Settings.href({ params: { section: "booking" } })
            )
            .children(
              Icon(h, Link2),
              h.span(
                preferences.handle === null
                  ? "Set up a booking page"
                  : "Booking pages"
              )
            ),
          h.a
            .attr(
              "href",
              AppRoute.Settings.href({ params: { section: "calendar" } })
            )
            .children(Icon(h, Settings2), h.span("Calendar settings"))
        )
    );
}

type ViewContext = {
  readonly h: Html.H<Msg>;
  readonly occurrences: readonly Occurrence[];
  readonly colors: ReadonlyMap<string, string>;
  readonly timeZone: string;
  readonly now: number;
  readonly today: number;
  readonly days: readonly number[];
  readonly phone: boolean;
};

/** How an event's chip looks: its calendar's color, and the person's answer. */
function chipClass(context: ViewContext, occurrence: Occurrence) {
  return [
    context.colors.get(occurrence.calendarId) ?? "c1",
    occurrence.answer === "NEEDS-ACTION" && "cal-pending",
    occurrence.answer === "TENTATIVE" && "cal-maybe",
    (occurrence.answer === "DECLINED" || occurrence.status === "cancelled") &&
      "cal-declined",
  ];
}

const chipLabel = (occurrence: Occurrence, when: string) =>
  [
    occurrence.title,
    when,
    occurrence.answer === "NEEDS-ACTION" ? "not answered yet" : null,
    occurrence.status === "cancelled" ? "cancelled" : null,
  ]
    .filter(Boolean)
    .join(", ");

function timeGrid(context: ViewContext, view: CalendarView) {
  const { h, days, timeZone } = context;

  const walls = context.occurrences.map((occurrence) => ({
    occurrence,
    wall: wallOf(occurrence, timeZone),
  }));

  const allDay = walls.filter(({ occurrence, wall }) =>
    inAllDayRow(occurrence, wall)
  );

  const timed = walls.filter(
    ({ occurrence, wall }) => !inAllDayRow(occurrence, wall)
  );

  const nowWall = toWall(context.now, timeZone);
  const columns = `56px repeat(${days.length}, minmax(0, 1fr))`;

  return h.div.class("cal-grid", `cal-${view}`).children(
    h.div
      .class("cal-days")
      .style({ gridTemplateColumns: columns })
      .children(
        h.div.class("cal-corner"),
        days.map((day) =>
          h.button
            .key(`head-${day}`)
            .class("cal-dayhead", day === context.today && "cal-today")
            .attrs({
              type: "button",
              "aria-label": formatLongDay(day),
              "aria-current": day === context.today ? "date" : undefined,
            })
            .on("click", CalendarPageMessage.ClickedDay({ day }))
            .children(
              h.span(formatWeekday(day)),
              h.b(String(new Date(day).getUTCDate()))
            )
        )
      ),
    h.div
      .class("cal-allday")
      .style({ gridTemplateColumns: columns })
      .children(
        h.div.class("cal-allday-label").children("All day"),
        days.map((day) =>
          h.div
            .key(`all-${day}`)
            .class("cal-allday-cell")
            .on(
              "dblclick",
              CalendarPageMessage.ClickedSlot({ wall: day, allDay: true })
            )
            .children(
              allDay
                .filter(({ wall }) => onDay(wall, day))
                .map(({ occurrence, wall }) =>
                  h.button
                    .key(occurrence.key)
                    .class("cal-chip", ...chipClass(context, occurrence))
                    .attrs({
                      type: "button",
                      "aria-label": chipLabel(
                        occurrence,
                        occurrence.allDay
                          ? "all day"
                          : `${formatShortDay(wall.start)} ${formatTime(wall.start)}`
                      ),
                    })
                    .on(
                      "click",
                      CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                    )
                    .children(occurrence.title)
                )
            )
        )
      ),
    h.div
      .class("cal-scroll")
      // The working day, or an hour before now when that's earlier.
      .onMount(
        ScrollToHour({
          view,
          hour: days.includes(context.today)
            ? Math.max(
                0,
                Math.min(
                  7,
                  Math.floor((nowWall - context.today) / 3_600_000) - 1
                )
              )
            : 7,
        })
      )
      .children(
        h.div
          .class("cal-hours-grid")
          .style({ gridTemplateColumns: columns })
          .children(
            h.div
              .class("cal-hours")
              .attr("aria-hidden", "true")
              .children(
                Array.from({ length: 24 }, (_, hour) =>
                  h.span
                    .key(`h${hour}`)
                    .children(hour === 0 ? "" : formatHour(hour))
                )
              ),
            days.map((day) =>
              h.div
                .key(`col-${day}`)
                .class("cal-col", day === context.today && "cal-today")
                .children(
                  Array.from({ length: 24 }, (_, hour) =>
                    h.div
                      .key(`s${hour}`)
                      .class("cal-slot")
                      .attr("aria-hidden", "true")
                      .on(
                        "click",
                        CalendarPageMessage.ClickedSlot({
                          wall: day + hour * 3_600_000,
                          allDay: false,
                        })
                      )
                  ),
                  placeDay(
                    timed
                      .filter(({ wall }) => onDay(wall, day))
                      .map(({ occurrence, wall }) => ({
                        item: occurrence,
                        ...wall,
                      })),
                    day
                  ).map((placed) => {
                    const occurrence = placed.item;
                    const wall = wallOf(occurrence, timeZone);
                    const when = `${formatTime(wall.start)} – ${formatTime(wall.end)}`;
                    const width = 100 / placed.columns;

                    return h.button
                      .key(occurrence.key)
                      .class(
                        "cal-event",
                        ...chipClass(context, occurrence),
                        placed.height < 36 && "cal-short"
                      )
                      .attrs({
                        type: "button",
                        "aria-label": chipLabel(occurrence, when),
                      })
                      .style({
                        top: `${placed.top}px`,
                        height: `${placed.height - 2}px`,
                        left: `calc(${placed.column * width}% + 2px)`,
                        width: `calc(${width}% - 4px)`,
                      })
                      .on(
                        "click",
                        CalendarPageMessage.ClickedEvent({
                          key: occurrence.key,
                        })
                      )
                      .children(
                        h.b(occurrence.title),
                        h.small(
                          placed.height < 36
                            ? formatTime(wall.start)
                            : occurrence.location === ""
                              ? when
                              : `${when} · ${occurrence.location}`
                        )
                      );
                  }),
                  day === context.today &&
                    h.div
                      .class("cal-now")
                      .attr("aria-hidden", "true")
                      .style({
                        top: `${((nowWall - day) / 3_600_000) * HOUR_PX}px`,
                      })
                )
            )
          )
      )
  );
}

function monthView(context: ViewContext, current: number) {
  const { h, days, timeZone } = context;
  const month = new Date(current).getUTCMonth();

  const walls = context.occurrences
    .map((occurrence) => ({ occurrence, wall: wallOf(occurrence, timeZone) }))
    .sort(
      (a, b) =>
        Number(b.occurrence.allDay) - Number(a.occurrence.allDay) ||
        a.wall.start - b.wall.start
    );

  const limit = context.phone ? 2 : 3;

  return h.div.class("cal-month").children(
    h.div
      .class("cal-month-head")
      .attr("aria-hidden", "true")
      .children(
        days
          .slice(0, 7)
          .map((day) => h.span.key(`w${day}`).children(formatWeekday(day)))
      ),
    h.div.class("cal-month-grid").children(
      days.map((day) => {
        const items = walls.filter(({ wall }) => onDay(wall, day));

        const shown = items.slice(
          0,
          items.length > limit + 1 ? limit : limit + 1
        );

        const more = items.length - shown.length;

        return h.div
          .key(`m${day}`)
          .class(
            "cal-cell",
            new Date(day).getUTCMonth() !== month && "cal-outside",
            day === context.today && "cal-today"
          )
          .on(
            "dblclick",
            CalendarPageMessage.ClickedSlot({
              wall: day + 9 * 3_600_000,
              allDay: false,
            })
          )
          .children(
            h.button
              .class("cal-cell-day")
              .attrs({
                type: "button",
                "aria-label": formatLongDay(day),
                "aria-current": day === context.today ? "date" : undefined,
              })
              .on("click", CalendarPageMessage.ClickedDay({ day }))
              .children(String(new Date(day).getUTCDate())),
            shown.map(({ occurrence, wall }) =>
              h.button
                .key(occurrence.key)
                .class(
                  "cal-chip",
                  ...chipClass(context, occurrence),
                  !occurrence.allDay && "cal-chip-timed"
                )
                .attrs({
                  type: "button",
                  "aria-label": chipLabel(
                    occurrence,
                    occurrence.allDay ? "all day" : formatTime(wall.start)
                  ),
                })
                .on(
                  "click",
                  CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                )
                .children(
                  !occurrence.allDay && h.time.children(formatTime(wall.start)),
                  h.span(occurrence.title)
                )
            ),
            more > 0 &&
              h.button
                .class("cal-more")
                .attr("type", "button")
                .on("click", CalendarPageMessage.ClickedDay({ day }))
                .children(`${more} more`)
          );
      })
    )
  );
}

function agendaView(context: ViewContext) {
  const { h, days, timeZone } = context;

  const walls = context.occurrences
    .map((occurrence) => ({ occurrence, wall: wallOf(occurrence, timeZone) }))
    .sort((a, b) => a.wall.start - b.wall.start);

  const groups = days
    .map((day) => ({
      day,
      items: walls.filter(({ wall }) => onDay(wall, day)),
    }))
    .filter((group) => group.items.length > 0);

  if (groups.length === 0) {
    return h.div.class("cal-agenda-empty").children(
      EmptyState(h, {
        icon: CalendarDays,
        title: "Nothing planned",
        detail:
          "No events in the next 30 days. Add one, or share a booking page so people can pick a time.",
      })
    );
  }

  return h.div.class("cal-agenda").children(
    groups.map(({ day, items }) =>
      h.section
        .key(`a${day}`)
        .class("cal-agenda-day")
        .children(
          h.h2
            .class(day === context.today && "cal-today")
            .children(formatLongDay(day)),
          h.ul.children(
            items.map(({ occurrence, wall }) =>
              h.li.key(occurrence.key).children(
                h.button
                  .class(
                    "cal-agenda-row",
                    ...chipClass(context, occurrence).slice(1)
                  )
                  .attr("type", "button")
                  .on(
                    "click",
                    CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                  )
                  .children(
                    h.time.children(
                      occurrence.allDay ||
                        (wall.start < day && wall.end >= day + DAY_MS)
                        ? "All day"
                        : wall.start < day
                          ? `Until ${formatTime(wall.end)}`
                          : `${formatTime(wall.start)} – ${formatTime(wall.end)}`
                    ),
                    h.i.class(
                      "cal-swatch",
                      context.colors.get(occurrence.calendarId) ?? "c1"
                    ),
                    h.span
                      .class("grow")
                      .children(
                        h.b(occurrence.title),
                        (occurrence.location !== "" ||
                          occurrence.attendees.length > 0) &&
                          h.small(
                            [
                              occurrence.location,
                              occurrence.attendees.length > 0
                                ? occurrence.attendees.length === 1
                                  ? "1 guest"
                                  : `${occurrence.attendees.length} guests`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          )
                      ),
                    occurrence.answer === "NEEDS-ACTION" &&
                      h.span.class("chip chip-warn").children("Answer")
                  )
              )
            )
          )
        )
    )
  );
}

function dialogs(
  h: Html.H<Msg>,
  props: Props,
  calendars: readonly Calendar[],
  preferences: Preferences,
  occurrences: readonly Occurrence[] | null,
  day: number
) {
  const open = dialogOf(props.dialog);

  const found =
    open !== null && open.kind !== "new"
      ? (occurrences?.find((occurrence) => occurrence.key === open.key) ?? null)
      : null;

  const close = () => CalendarPageMessage.RequestedCloseDialog();

  const notice = ({ message, failed }: { message: string; failed: boolean }) =>
    CalendarPageMessage.Notified({ message, failed });

  const finished = ({ message }: { message: string }) =>
    CalendarPageMessage.Finished({ message });

  return h.div.class("cal-dialogs").children(
    open?.kind === "event" &&
      EventDetails(h, {
        key: `details-${open.key}`,
        props: {
          open: true,
          occurrence: found,
          loading: occurrences === null,
          calendars,
          timeZone: preferences.timeZone,
        },
        onEmit: {
          RequestedEdit: () => CalendarPageMessage.RequestedEdit(),
          RequestedDelete: () => CalendarPageMessage.RequestedDelete(),
          RequestedClose: close,
          Notice: notice,
        },
      }),
    open?.kind === "edit" &&
      found !== null &&
      EventEditor(h, {
        key: `edit-${open.key}`,
        props: {
          open: true,
          occurrence: found,
          start: 0,
          allDay: found.allDay,
          timeZone: preferences.timeZone,
          calendars,
          defaultCalendarId: preferences.defaultCalendarId,
        },
        onEmit: {
          Saved: finished,
          RequestedClose: close,
        },
      }),
    open?.kind === "new" &&
      EventEditor(h, {
        key: `new-${open.wall ?? "now"}`,
        props: {
          open: true,
          occurrence: null,
          start: open.wall ?? nextHour(props.now, preferences.timeZone, day),
          allDay: open.allDay,
          timeZone: preferences.timeZone,
          calendars,
          defaultCalendarId: preferences.defaultCalendarId,
        },
        onEmit: {
          Saved: finished,
          RequestedClose: close,
        },
      }),
    open?.kind === "delete" &&
      found !== null &&
      DeleteEventDialog(h, {
        key: `delete-${open.key}`,
        props: { open: true, occurrence: found },
        onEmit: {
          Deleted: finished,
          RequestedClose: close,
        },
      })
  );
}

/** A new event's start: the next whole hour today, or 9:00 on another day shown. */
function nextHour(now: number, timeZone: string, day: number) {
  const wall = toWall(now, timeZone);
  const today = Math.floor(wall / DAY_MS) * DAY_MS;

  return day === today
    ? Math.ceil(wall / 3_600_000) * 3_600_000
    : day + 9 * 3_600_000;
}

export const CalendarPage = CalendarPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetCalendars.layer,
      GetEvents.layer,
      UpdateCalendar.layer,
      NavigateCalendar.layer,
      StepDialog.layer
    ).pipe(Layer.provideMerge(CalendarClient.layer))
  )
);
