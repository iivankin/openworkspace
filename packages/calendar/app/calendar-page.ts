import {
  addToast,
  EmptyState,
  Icon,
  keepLoaded,
  lazyFallback,
  LoadFailed,
  LoadingRows,
  RefetchQuery,
  RefreshFailed,
  StepDialog,
} from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  Settings,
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
  carriedText,
  dayFromSearch,
  dayNames,
  dayOf,
  daysOf,
  formatClock,
  formatHour,
  formatLongDay,
  formatShortDay,
  formatStart,
  formatTime,
  formatTimes,
  formatWeekday,
  HOUR_PX,
  inAllDayRow,
  isoDay,
  onDay,
  placeDay,
  rangeOf,
  step,
  timesOn,
  titleOf,
  todayWall,
  toWall,
  upNext,
  views,
  wallOf,
} from "./dates";
import type { CalendarView } from "./dates";
import { DeleteEventDialog, EventDetails } from "./event-details";
import { EventEditor } from "./event-editor";
import { MiniMonth } from "./mini-month";
import { BookingSettings, CalendarSettings } from "./sections";

const RetryCalendars = RefetchQuery("calendar/RetryCalendars", GetCalendars);

const RetryEvents = RefetchQuery("calendar/RetryEvents", GetEvents);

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

/**
 * The hours grid opens scrolled to the working day, or to now when that is
 * out of sight there; a week and its days then keep where it's scrolled.
 */
const ScrollToHours = Mount.make(
  "calendar/ScrollToHours",
  { args: { now: Schema.NullOr(Schema.Number) } },
  (node: HTMLElement, { now }) =>
    Effect.sync(() => {
      const morning = Math.min(7, Math.floor(now ?? 24) - 1);
      const top = morning * HOUR_PX - 8;

      // On a phone the tab bar covers the end, as deep as its padding.
      const covered = Number(
        getComputedStyle(node).paddingBottom.replace("px", "")
      );

      const seen = node.clientHeight - (covered || 0);
      const nowTop = (now ?? 0) * HOUR_PX;

      node.scrollTop = Math.max(
        0,
        nowTop > top + seen - HOUR_PX ? nowTop - seen / 2 : top
      );
    }).pipe(Effect.as(Component.noop))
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
  /** In the month beside: the view stays, but a month opens the day. */
  PickedDay: { day: Schema.Number },
  ClickedSlot: { wall: Schema.Number, allDay: Schema.Boolean },
  ClickedNew: {},
  ClickedRetryCalendars: {},
  ClickedRetryEvents: {},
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

/** What opens in the calendar's place, its month and calendars still beside it. */
const pages = ["settings", "booking"] as const;

type CalendarSubpage = (typeof pages)[number];

/** Where the screen is: the URL's view and day, read in the person's zone. */
function placeOf(props: Props, phone: boolean, timeZone: string) {
  const params = new URLSearchParams(props.search);
  const asked = params.get("view");

  const view: CalendarView =
    views.find((item) => item === asked) ?? (phone ? "day" : "week");

  const today = todayWall(props.now, timeZone);
  const day = dayFromSearch(params.get("date"), today);
  const page = pages.find((item) => item === params.get("page")) ?? null;

  return { view, day, today, page };
}

type Place = ReturnType<typeof placeOf>;

/** The calendar at a view and day, or a page in its place, which keeps them to go back to. */
const hrefOf = (
  view: CalendarView,
  day: number,
  today: number,
  page?: CalendarSubpage
) => {
  const params = new URLSearchParams();

  if (page !== undefined) params.set("page", page);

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
        const calendars = keepLoaded($.queries.calendars);

        if (!AsyncResult.isSuccess(calendars)) return undefined;
        const { preferences } = calendars.value;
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
    PickedDay: ($, { day }) => {
      const place = placeOf(
        $.props,
        $.model.phone,
        preferencesOf($.queries.calendars).timeZone
      );

      const view = place.view === "month" ? "day" : place.view;

      return $.run(
        NavigateCalendar.make({ href: hrefOf(view, day, place.today) }).pipe(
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
    ClickedRetryCalendars: ($) => $.run(RetryCalendars.make({})),
    ClickedRetryEvents: ($) => $.run(RetryEvents.make({})),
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

    // What had loaded stays through a refresh that failed: an event being
    // written is on this screen.
    return AsyncResult.match(keepLoaded(h.queries.calendars), {
      onInitial: () =>
        h.div.class("cal-screen cal-loading").attr("aria-busy", "true"),
      onFailure: () =>
        h.div
          .class("page")
          .children(
            LoadFailed(
              h,
              "your calendar",
              undefined,
              CalendarPageMessage.ClickedRetryCalendars()
            )
          ),
      onSuccess: ({ value }) => {
        const { calendars, preferences } = value;
        const place = placeOf(props, model.phone, preferences.timeZone);
        const days = daysOf(place.view, place.day, preferences.weekStart);

        const events = keepLoaded(h.queries.events);

        const occurrences = AsyncResult.match(events, {
          onInitial: () => null,
          onFailure: () => null,
          onSuccess: (loaded) => loaded.value.occurrences,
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
          next: days.includes(place.today)
            ? upNext(occurrences ?? [], props.now, preferences.timeZone)
            : new Set(),
        };

        return h.div.class("cal-screen").children(
          !model.phone && sidebar(context, place, calendars, preferences),
          place.page !== null && subpage(h, props, place, place.page),
          place.page === null &&
            h.div.class("cal-stage").children(
              header(
                h,
                place.view,
                titleOf(place.view, days, place.day),
                place.day === place.today
              ),
              model.phone &&
                place.view === "day" &&
                weekStrip(context, place.day, preferences.weekStart),
              AsyncResult.isFailure(h.queries.events) &&
                occurrences !== null &&
                RefreshFailed(h, {
                  message: "Couldn’t refresh the events.",
                  busy: h.isRunning(RetryEvents),
                  onRetry: CalendarPageMessage.ClickedRetryEvents(),
                }),
              h.div
                .class("cal-main")
                .attr(
                  "aria-busy",
                  AsyncResult.isWaiting(h.queries.events) ? "true" : "false"
                )
                .children(
                  AsyncResult.isFailure(events)
                    ? h.div
                        .class("cal-failed")
                        .children(
                          LoadFailed(
                            h,
                            "the events",
                            undefined,
                            CalendarPageMessage.ClickedRetryEvents()
                          )
                        )
                    : place.view === "month"
                      ? monthView(context, place.day)
                      : place.view === "agenda"
                        ? occurrences === null
                          ? LoadingRows(h, 4)
                          : agendaView(context)
                        : timeGrid(context, place.view)
                )
            ),
          place.page === null &&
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
) =>
  Option.match(AsyncResult.value(result), {
    onNone: () => defaults,
    onSome: ({ preferences }) => preferences,
  });

function header(
  h: Html.H<Msg>,
  view: CalendarView,
  title: string,
  onToday: boolean
) {
  return h.header.class("cal-head").children(
    h.h1.attr("aria-live", "polite").children(title),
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
        .class("cal-to-today")
        .attr("type", "button")
        .disabled(onToday)
        .on("click", CalendarPageMessage.ClickedToday())
        .children("Today"),
      h.button
        .class("cal-icon-btn")
        .attrs({
          type: "button",
          "aria-label": `Next ${view === "agenda" ? "days" : view}`,
        })
        .on("click", CalendarPageMessage.ClickedStep({ by: 1 }))
        .children(Icon(h, ChevronRight))
    ),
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
      // On a phone it's the plus alone.
      .attrs({ type: "button", "aria-label": "New event" })
      .on("click", CalendarPageMessage.ClickedNew())
      .children(Icon(h, Plus), h.span("New event"))
  );
}

/** The phone's day has its week above it: another day is a tap away. */
function weekStrip(
  { h, today }: ViewContext,
  current: number,
  weekStart: Preferences["weekStart"]
) {
  return h.nav
    .class("cal-strip")
    .attr("aria-label", "Days of the week")
    .children(
      daysOf("week", current, weekStart).map((day) =>
        h.button
          .key(String(day))
          .class(day === today && "cal-today")
          .attrs({
            type: "button",
            "aria-label": formatLongDay(day),
            "aria-current": day === current ? "date" : undefined,
          })
          .on("click", CalendarPageMessage.ClickedDay({ day }))
          .children(
            h.span(formatWeekday(day)),
            h.b(String(new Date(day).getUTCDate()))
          )
      )
    );
}

function subpage(
  h: Html.H<Msg>,
  { dialog, now }: Props,
  place: Place,
  page: CalendarSubpage
) {
  return h.div // `settings` styles its cards and rows as on the Settings page.
    .class("cal-stage cal-subpage settings")
    .children(
      h.a
        .class("cal-back")
        .attr("href", hrefOf(place.view, place.day, place.today))
        .children(Icon(h, ChevronLeft), "Back to calendar"),
      page === "booking"
        ? BookingSettings(h, {
            key: page,
            props: { dialog, now },
            fallback: lazyFallback(h),
          })
        : CalendarSettings(h, {
            key: page,
            props: { dialog },
            fallback: lazyFallback(h),
          })
    );
}

function sidebar(
  { h, days, today }: ViewContext,
  place: Place,
  calendars: readonly Calendar[],
  preferences: Preferences
) {
  return h.aside
    .class("cal-side")
    .attr("aria-label", "Calendars")
    .children(
      MiniMonth(h, {
        key: "month",
        props: {
          day: place.day,
          shown: place.view === "week" ? days : [],
          today,
          weekStart: preferences.weekStart,
        },
        onEmit: { Picked: ({ day }) => CalendarPageMessage.PickedDay({ day }) },
      }),
      h.div.class("cal-side-head").children(
        h.h2.children("Calendars"),
        h.a
          .class("cal-mini-step")
          .attrs({
            href: hrefOf(place.view, place.day, today, "settings"),
            "aria-current": place.page === "settings" ? "page" : undefined,
            "aria-label": "Calendar settings",
            title: "Calendar settings",
          })
          .children(Icon(h, Settings))
      ),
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
      h.a
        .class("cal-side-head cal-side-link")
        .attrs({
          href: hrefOf(place.view, place.day, today, "booking"),
          "aria-current": place.page === "booking" ? "page" : undefined,
        })
        .children(
          h.span(
            preferences.handle === null
              ? "Set up a booking page"
              : "Booking pages"
          ),
          Icon(h, ChevronRight)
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
  /** What's on now or starts next (`upNext`): filled in. */
  readonly next: ReadonlySet<string>;
};

/** How an event's chip looks: its calendar's color, whether it's over or next, and the person's answer. */
function chipClass(context: ViewContext, occurrence: Occurrence) {
  const { end } = wallOf(occurrence, context.timeZone);

  return [
    context.colors.get(occurrence.calendarId) ?? "c1",
    end <= toWall(context.now, context.timeZone) && "cal-over",
    context.next.has(occurrence.key) && "cal-next",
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

  const first = days[0] ?? 0;
  const last = days.at(-1) ?? first;

  // Bars across their days, the longest first, so a week's line up.
  const allDay = walls
    .filter(
      ({ occurrence, wall }) =>
        inAllDayRow(occurrence, wall) && days.some((day) => onDay(wall, day))
    )
    .sort(
      (a, b) =>
        a.wall.start - b.wall.start ||
        b.wall.end - b.wall.start - (a.wall.end - a.wall.start)
    );

  const timed = walls.filter(
    ({ occurrence, wall }) => !inAllDayRow(occurrence, wall)
  );

  const nowWall = toWall(context.now, timeZone);
  const showsToday = days.includes(context.today);
  const dayColumns = `repeat(${days.length}, minmax(0, 1fr))`;
  const columns = `var(--gutter) ${dayColumns}`;
  const nowTop = `${((nowWall - context.today) / 3_600_000) * HOUR_PX}px`;

  const grid = h.div
    .class("cal-grid", `cal-${view}`)
    .style({ "--hour": `${HOUR_PX}px`, "--now": nowTop });

  return grid.children(
    // One day's name is the title already.
    view === "week" &&
      h.div
        .class("cal-days")
        .style({ gridTemplateColumns: columns })
        .children(
          h.div.class("cal-corner"),
          days.map((day) =>
            h.button
              .key(`head-${day}`)
              .class(
                "cal-dayhead",
                day === context.today && "cal-today",
                day < context.today && "cal-gone"
              )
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
    allDay.length > 0 &&
      h.div
        .class("cal-allday")
        .style({ gridTemplateColumns: columns })
        .children(
          h.div.class("cal-allday-label").children("All day"),
          days.map((day, index) =>
            h.div
              .key(`all-${day}`)
              .class("cal-allday-cell")
              .style({ gridColumn: String(index + 2) })
              .on(
                "dblclick",
                CalendarPageMessage.ClickedSlot({ wall: day, allDay: true })
              )
          ),
          h.div
            .class("cal-bars")
            .style({ gridTemplateColumns: dayColumns })
            .children(
              allDay.map(({ occurrence, wall }) => {
                const from = Math.max(first, dayOf(wall.start));

                // It ends in the day before a midnight end; an empty one has its day.
                const to = Math.min(
                  last,
                  dayOf(Math.max(wall.start, wall.end - 1))
                );

                return h.button
                  .key(occurrence.key)
                  .class(
                    "cal-chip",
                    ...chipClass(context, occurrence),
                    wall.start < first && "cal-from-before",
                    wall.end > last + DAY_MS && "cal-goes-on"
                  )
                  .style({
                    gridColumn: `${(from - first) / DAY_MS + 1} / span ${(to - from) / DAY_MS + 1}`,
                  })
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
                  .children(h.span(occurrence.title));
              })
            )
        ),
    h.div
      .class("cal-scroll")
      .onMount(
        ScrollToHours({
          now: showsToday ? (nowWall - context.today) / 3_600_000 : null,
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
                ),
                showsToday &&
                  h.time.class("cal-clock").children(formatClock(nowWall))
              ),
            showsToday &&
              h.div.class("cal-now-week").attr("aria-hidden", "true"),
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
                    const when = formatTimes(wall);
                    const width = 100 / placed.columns;
                    const height = placed.height - 2;
                    const short = placed.height < 40;

                    return h.button
                      .key(occurrence.key)
                      .class(
                        "cal-event",
                        ...chipClass(context, occurrence),
                        short && "cal-short"
                      )
                      .attrs({
                        type: "button",
                        "aria-label": chipLabel(occurrence, when),
                      })
                      .style({
                        top: `${placed.top}px`,
                        height: `${height}px`,
                        // The title's lines: what's left over the time's.
                        "--lines": String(
                          Math.max(1, Math.floor((height - 22) / 16))
                        ),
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
                        h.small(short ? formatStart(wall.start) : when),
                        placed.height > 72 &&
                          occurrence.location !== "" &&
                          h.small(occurrence.location)
                      );
                  }),
                  day === context.today &&
                    h.div.class("cal-now").attr("aria-hidden", "true")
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

  const cells = days.map((day) => {
    const items = walls.filter(({ wall }) => onDay(wall, day));

    // "1 more" takes the room of the one it hides.
    const shown = items.slice(0, items.length > limit + 1 ? limit : limit + 1);

    return { day, shown, more: items.length - shown.length };
  });

  /** Whether the bar goes on level from the day before, in the same week: that one has the title. */
  const goesOn = (index: number, row: number, { key, allDay }: Occurrence) =>
    allDay &&
    index % 7 > 0 &&
    cells[index - 1]?.shown[row]?.occurrence.key === key;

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
      cells.map(({ day, shown, more }, index) =>
        h.div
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
            shown.map(({ occurrence, wall }, row) =>
              h.button
                .key(occurrence.key)
                .class(
                  "cal-chip",
                  ...chipClass(context, occurrence),
                  !occurrence.allDay && "cal-chip-timed",
                  occurrence.allDay && wall.start < day && "cal-from-before",
                  occurrence.allDay && wall.end > day + DAY_MS && "cal-goes-on"
                )
                .attrs({
                  type: "button",
                  "aria-label": chipLabel(
                    occurrence,
                    carriedText(occurrence, wall, day) ?? formatTime(wall.start)
                  ),
                })
                .on(
                  "click",
                  CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                )
                .children(
                  !goesOn(index, row, occurrence) && h.span(occurrence.title),
                  // On the days after its first, a time would read as that day's.
                  carriedText(occurrence, wall, day) === null &&
                    h.time.children(formatStart(wall.start))
                )
            ),
            more > 0 &&
              h.button
                .class("cal-more")
                .attr("type", "button")
                .on("click", CalendarPageMessage.ClickedDay({ day }))
                .children(`${more} more`)
          )
      )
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
            .attr("aria-label", formatLongDay(day))
            .children(
              h.b(dayNames(day, context.today).name),
              h.span(dayNames(day, context.today).date)
            ),
          h.ul.children(
            items.map(({ occurrence, wall }) =>
              h.li.key(occurrence.key).children(
                h.button
                  .class("cal-agenda-row", ...chipClass(context, occurrence))
                  .attr("type", "button")
                  .on(
                    "click",
                    CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                  )
                  .children(
                    h.time.children(timesOn(occurrence, wall, day)),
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
                              .join(", ")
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
          weekStart: preferences.weekStart,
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
          weekStart: preferences.weekStart,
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
        props: { open: true, occurrence: found, now: props.now },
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
