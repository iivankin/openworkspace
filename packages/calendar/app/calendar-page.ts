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
import { Command, Component, Head, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  Settings,
} from "lucide";

import { Occurrence } from "../shared/api";
import type { Calendar, Preferences } from "../shared/api";
import { CALENDAR_PATH } from "../shared/module";
import { DAY_MS } from "../shared/time";
import {
  CalendarClient,
  failureMessage,
  GetCalendars,
  ownOf,
  calendarsArgs,
  GetEvents,
  UpdateCalendar,
} from "./api";
import {
  AGENDA_DAYS,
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
  inTwoLines,
  isoDay,
  onDay,
  placeDay,
  stackWeek,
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

/** Goes to another day or view of the calendar, in place of this one or as a page of its own, which Back leaves. */
export class NavigateCalendar extends Command.Service<NavigateCalendar>()(
  "calendar/NavigateCalendar",
  { args: { href: Schema.String, replace: Schema.Boolean } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ href, replace }) =>
        router.navigate(href, { replace }).pipe(Effect.asVoid);
    })
  );
}

/**
 * Focus back on the event whose form or question closed: what opened that
 * was in its details, gone by now, so the dialog itself has nowhere to return it.
 */
const RefocusEvent = Command.make(
  "calendar/RefocusEvent",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.gen(function* () {
      yield* Effect.sleep("100 millis");

      if (document.activeElement !== document.body) return Component.noop;

      const event = CSS.escape(key);
      // Moved to another time, it has another key, of the same event.
      const moved = CSS.escape(key.slice(0, key.lastIndexOf(":") + 1));

      (
        document.querySelector<HTMLElement>(`[data-event="${event}"]`) ??
        document.querySelector<HTMLElement>(`[data-event^="${moved}"]`) ??
        document.querySelector<HTMLElement>(".cal-new")
      )?.focus({ preventScroll: true });

      return Component.noop;
    })
);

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
  ChangedNarrow: { narrow: Schema.Boolean },
  ChangedTight: { tight: Schema.Boolean },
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
  /** An event was saved: the same, and its calendar shows if it was hidden. */
  Saved: { message: Schema.String, calendarId: Schema.String },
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

/** The page open in the calendar's place, if one is. */
const pageOf = ({ search }: Pick<Props, "search">) => {
  const page = new URLSearchParams(search).get("page");

  return pages.find((item) => item === page) ?? null;
};

/** Where the screen is: the URL's view and day, read in the person's zone. */
function placeOf(props: Props, phone: boolean | null, timeZone: string) {
  const params = new URLSearchParams(props.search);
  const asked = params.get("view");

  const view: CalendarView =
    views.find((item) => item === asked) ?? (phone ? "day" : "week");

  const today = todayWall(props.now, timeZone);
  const day = dayFromSearch(params.get("date"), today);

  return { view, day, today, page: pageOf(props) };
}

type Place = ReturnType<typeof placeOf>;

/** The same, for a handler. */
const placeIn = ($: {
  readonly props: Props;
  readonly model: { readonly phone: boolean | null };
  readonly queries: {
    readonly calendars: Parameters<typeof preferencesOf>[0];
  };
}) =>
  placeOf($.props, $.model.phone, preferencesOf($.queries.calendars).timeZone);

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

/** Hides a calendar's events from the screen, or shows them. */
const hideCalendar = (id: string, hidden: boolean) =>
  UpdateCalendar.make({ params: { id }, payload: { hidden } }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: (error) =>
        CalendarPageMessage.FailedToggleCalendar({
          message: failureMessage(error),
        }),
    })
  );

const defaults: Preferences = {
  timeZone: "UTC",
  weekStart: "monday",
  defaultCalendarId: null,
  mailEvents: true,
};

/** The dialog closes, and focus goes back to the event it was about. */
const closing = (props: Props) => {
  const open = dialogOf(props.dialog);

  return [
    StepDialog.make({ dialog: null }).pipe(Command.asNoop),
    ...(open?.kind === "edit" || open?.kind === "delete"
      ? [RefocusEvent.make({ key: open.key })]
      : []),
  ];
};

/** The screen at /calendar: a day, week, month or agenda of the person's calendars. */
export const CalendarPageNoDeps = Html.component({
  name: "CalendarPage",
  props: CalendarPageProps,
  model: Schema.Struct({
    /** Null until the page's width is known: nothing is asked for or shown for the wrong one. */
    phone: Schema.NullOr(Schema.Boolean),
    /** A day of the week has room for three events side by side; `tight`, for two; else four. */
    narrow: Schema.Boolean,
    tight: Schema.Boolean,
    /** The event Edit opened on: its editor stays, with what was typed, once it's deleted elsewhere. */
    editing: Schema.NullOr(Occurrence),
  }),
  message: CalendarPageMessage,
  queries: {
    calendars: { query: GetCalendars, args: () => calendarsArgs },
    events: {
      query: GetEvents,
      args: ($) => {
        const calendars = keepLoaded($.queries.calendars);

        if ($.model.phone === null || !AsyncResult.isSuccess(calendars)) {
          return undefined;
        }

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
  init: () => ({ phone: null, narrow: false, tight: false, editing: null }),
  update: {
    ChangedViewport: ($, { phone }) => $.evolve({ phone }),
    ChangedNarrow: ($, { narrow }) => $.evolve({ narrow }),
    ChangedTight: ($, { tight }) => $.evolve({ tight }),
    ClickedStep: ($, { by }) => {
      const place = placeIn($);

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(
            place.view,
            step(place.view, place.day, by),
            place.today
          ),
          replace: true,
        }).pipe(Command.asNoop)
      );
    },
    ClickedToday: ($) => {
      const place = placeIn($);

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(place.view, place.today, place.today),
          replace: true,
        }).pipe(Command.asNoop)
      );
    },
    PickedView: ($, { view }) => {
      const place = placeIn($);

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(view, place.day, place.today),
          replace: true,
        }).pipe(Command.asNoop)
      );
    },
    ClickedDay: ($, { day }) => {
      const place = placeIn($);

      return $.run(
        NavigateCalendar.make({
          href: hrefOf("day", day, place.today),
          replace: place.view === "day",
        }).pipe(Command.asNoop)
      );
    },
    PickedDay: ($, { day }) => {
      const place = placeIn($);

      const view = place.view === "month" ? "day" : place.view;

      return $.run(
        NavigateCalendar.make({
          href: hrefOf(view, day, place.today),
          replace: view === place.view,
        }).pipe(Command.asNoop)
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
    ToggledCalendar: ($, { id, hidden }) => $.run(hideCalendar(id, hidden)),
    FailedToggleCalendar: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar-toggle", message, "error")),
    RequestedEdit: ($) => {
      const open = dialogOf($.props.dialog);

      return open !== null && open.kind === "event"
        ? $.evolve({
            editing: AsyncResult.value(keepLoaded($.queries.events)).pipe(
              Option.flatMapNullishOr(({ occurrences }) =>
                occurrences.find(({ key }) => key === open.key)
              ),
              Option.getOrNull
            ),
          }).run(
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
    RequestedCloseDialog: ($) => $.run(...closing($.props)),
    Notified: ($, { message, failed }) =>
      $.send(
        ToastProvider,
        addToast("calendar", message, failed ? "error" : "success")
      ),
    Finished: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar", message)).run(
        ...closing($.props)
      ),
    Saved: ($, { message, calendarId }) => {
      const hidden = Option.exists(
        AsyncResult.value($.queries.calendars),
        ({ calendars }) =>
          calendars.some((item) => item.id === calendarId && item.hidden)
      );

      const finished = $.send(ToastProvider, addToast("calendar", message)).run(
        ...closing($.props)
      );

      return hidden ? finished.run(hideCalendar(calendarId, false)) : finished;
    },
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(max-width: 760px)", (phone) =>
      CalendarPageMessage.ChangedViewport({ phone })
    ),
    HtmlSubscription.onMediaQuery("(max-width: 1600px)", (narrow) =>
      CalendarPageMessage.ChangedNarrow({ narrow })
    ),
    HtmlSubscription.onMediaQuery("(max-width: 1280px)", (tight) =>
      CalendarPageMessage.ChangedTight({ tight })
    ),
  ],
  // The calendar itself has the app's name.
  head: ({ props }) => {
    const page = pageOf(props);

    return page === null
      ? []
      : [
          Head.title(
            page === "booking" ? "Booking pages" : "Calendar settings"
          ),
        ];
  },
  view: (h, model) => {
    const { props } = h;
    const { phone } = model;

    const blank = h.div
      .class("cal-screen cal-loading")
      .attr("aria-busy", "true");

    if (phone === null) return blank;

    // What had loaded stays through a refresh that failed: an event being
    // written is on this screen.
    return AsyncResult.match(keepLoaded(h.queries.calendars), {
      onInitial: () => blank,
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
        const place = placeOf(props, phone, preferences.timeZone);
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
          phone,
          room: model.tight ? 2 : model.narrow ? 3 : 4,
          next: days.includes(place.today)
            ? upNext(occurrences ?? [], props.now, preferences.timeZone)
            : new Set(),
        };

        return h.div.class("cal-screen").children(
          !phone && sidebar(context, place, calendars, preferences),
          place.page !== null && subpage(h, props, place, place.page),
          place.page === null &&
            h.div.class("cal-stage").children(
              header(
                h,
                place.view,
                titleOf(place.view, days, place),
                place.day === place.today
              ),
              phone &&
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
                  occurrences === null &&
                    place.view !== "agenda" &&
                    !AsyncResult.isFailure(events) &&
                    h.p
                      .class("cal-loading-note")
                      .attr("role", "status")
                      .children("Loading events…"),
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
            dialogs(h, props, value, occurrences, place.day, model.editing)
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
  const own = ownOf(calendars);
  const teams = calendars.filter((calendar) => calendar.teamId !== null);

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
      calendarList(h, "Your calendars", own),
      teams.length > 0 && [
        h.div.class("cal-side-head").children(h.h2.children("Teams")),
        calendarList(h, "Teams' calendars", teams),
      ],
      h.a
        .class("cal-side-head cal-side-link")
        .attrs({
          href: hrefOf(place.view, place.day, today, "booking"),
          "aria-current": place.page === "booking" ? "page" : undefined,
        })
        .children(h.span("Booking pages"), Icon(h, ChevronRight))
    );
}

/** Calendars to show or hide. */
const calendarList = (
  h: Html.H<Msg>,
  label: string,
  calendars: readonly Calendar[]
) =>
  h.ul
    .class("cal-list")
    .attr("aria-label", label)
    .children(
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
    );

type ViewContext = {
  readonly h: Html.H<Msg>;
  readonly occurrences: readonly Occurrence[];
  readonly colors: ReadonlyMap<string, string>;
  readonly timeZone: string;
  readonly now: number;
  readonly today: number;
  readonly days: readonly number[];
  readonly phone: boolean;
  /** How many overlapping events fit side by side in a day of the week. */
  readonly room: number;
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

/** The room "+3" takes beside overlapping events. */
const FOLD_PX = 22;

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
  const nowHour = (nowWall - context.today) / 3_600_000;
  const nowTop = `${nowHour * HOUR_PX}px`;

  const grid = h.div
    .class("cal-grid", `cal-${view}`)
    .style({ "--hour": `${HOUR_PX}px`, "--now": nowTop });

  return grid.children(
    // One day's name is the title already.
    view === "week" &&
      h.div
        .key("days")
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
    // There with nothing in it too: the hours stay where they are.
    h.div
      .key("allday")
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
                  "data-event": occurrence.key,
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
      .key("hours")
      .class("cal-scroll")
      .onMount(
        ScrollToHours({
          now: showsToday ? nowHour : null,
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
                  h.span.key(`h${hour}`).children(
                    // The clock takes the place of the hour it's over.
                    hour === 0 ||
                      (showsToday && Math.abs(nowHour - hour) * HOUR_PX < 18)
                      ? ""
                      : formatHour(hour)
                  )
                ),
                showsToday &&
                  h.time.class("cal-clock").children(formatClock(nowWall))
              ),
            showsToday &&
              h.div.class("cal-now-week").attr("aria-hidden", "true"),
            days.map((day) => {
              const { placed, folded } = placeDay(
                timed
                  .filter(({ wall }) => onDay(wall, day))
                  .map(({ occurrence, wall }) => ({
                    item: occurrence,
                    ...wall,
                  })),
                day,
                view === "week" ? context.room : Infinity
              );

              return h.div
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
                  placed.map((place) => {
                    const occurrence = place.item;
                    const wall = wallOf(occurrence, timeZone);
                    const when = formatTimes(wall);
                    const short = place.height < 40;
                    const carried = carriedText(occurrence, wall, day);
                    const column = `(100% - ${place.folded ? FOLD_PX : 0}px) / ${place.columns}`;

                    return h.button
                      .key(occurrence.key)
                      .class(
                        "cal-event",
                        ...chipClass(context, occurrence),
                        short && "cal-short",
                        place.height < 18 && "cal-tiny",
                        (place.columns > 1 || place.folded) && "cal-beside"
                      )
                      .attrs({
                        type: "button",
                        "data-event": occurrence.key,
                        "aria-label": chipLabel(occurrence, when),
                      })
                      .style({
                        top: `${place.top}px`,
                        height: `${place.height - 2}px`,
                        left: `calc(${place.column} * ${column} + 2px)`,
                        width: `calc(${column} - 4px)`,
                        // The title's lines: what's left over the time's.
                        "--lines": String(
                          Math.max(1, Math.floor((place.height - 24) / 16))
                        ),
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
                          short ? (carried ?? formatStart(wall.start)) : when
                        ),
                        place.height > 72 &&
                          occurrence.location !== "" &&
                          h.small(occurrence.location)
                      );
                  }),
                  folded.map((fold) =>
                    h.button
                      .key(`more-${fold.top}`)
                      .class("cal-event cal-fold")
                      .attrs({
                        type: "button",
                        "aria-label": `${fold.count} more events on ${formatLongDay(day)}`,
                      })
                      .style({
                        top: `${fold.top}px`,
                        height: `${fold.height - 2}px`,
                        right: "2px",
                        width: `${FOLD_PX - 2}px`,
                      })
                      .on("click", CalendarPageMessage.ClickedDay({ day }))
                      .children(`+${fold.count}`)
                  ),
                  day === context.today &&
                    h.div.class("cal-now").attr("aria-hidden", "true")
                );
            })
          )
      )
  );
}

function monthView(context: ViewContext, current: number) {
  const { h, days, timeZone } = context;
  const month = new Date(current).getUTCMonth();

  const walls = context.occurrences.map((occurrence) => {
    const wall = wallOf(occurrence, timeZone);

    const bar = inAllDayRow(occurrence, wall);

    return { item: { occurrence, wall, bar }, ...wall, bar };
  });

  const limit = context.phone ? 2 : 3;

  const cells = Array.from({ length: days.length / 7 }, (_, week) => {
    const row = days.slice(week * 7, week * 7 + 7);

    return stackWeek(row, walls);
  })
    .flat()
    // "1 more" takes the room of the one it hides.
    .map((rows) => {
      const shown = rows.slice(0, rows.length > limit + 1 ? limit : limit + 1);

      return {
        shown,
        more: rows.slice(shown.length).filter((item) => item !== null).length,
      };
    });

  const isAt = (index: number, row: number, { key }: Occurrence) => {
    const item = cells[index]?.shown[row];

    return item?.bar === true && item.occurrence.key === key;
  };

  /** How many days the bar goes on level from here in this week, for its title; 0 where an earlier day has that. */
  const titleDays = (index: number, row: number, occurrence: Occurrence) => {
    if (index % 7 > 0 && isAt(index - 1, row, occurrence)) return 0;
    let count = 1;

    while ((index + count) % 7 > 0 && isAt(index + count, row, occurrence)) {
      count += 1;
    }

    return count;
  };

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
      days.map((day, index) => {
        const { shown, more } = cells[index] ?? { shown: [], more: 0 };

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
            shown.map((item, row) => {
              if (item === null) {
                return h.span
                  .key(`gap${row}`)
                  .class("cal-chip-gap")
                  .attr("aria-hidden", "true");
              }

              const { occurrence, wall, bar } = item;
              const titled = titleDays(index, row, occurrence);

              return h.button
                .key(occurrence.key)
                .class(
                  "cal-chip",
                  ...chipClass(context, occurrence),
                  titled > 1 && "cal-chip-across",
                  !bar && "cal-chip-timed",
                  bar && wall.start < day && "cal-from-before",
                  bar && wall.end > day + DAY_MS && "cal-goes-on"
                )
                .attrs({
                  type: "button",
                  "data-event": occurrence.key,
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
                  titled > 0 &&
                    h.span
                      .style({ "--days": String(titled) })
                      .children(occurrence.title),
                  // On the days after its first, a time would read as that day's.
                  !bar &&
                    carriedText(occurrence, wall, day) === null &&
                    h.time.children(formatStart(wall.start))
                );
            }),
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
        detail: `No events in ${days[0] === context.today ? "the next" : "these"} ${AGENDA_DAYS} days. Add one, or share a booking page so people can pick a time.`,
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
                  .attrs({ type: "button", "data-event": occurrence.key })
                  .on(
                    "click",
                    CalendarPageMessage.ClickedEvent({ key: occurrence.key })
                  )
                  .children(
                    h.time.children(inTwoLines(timesOn(occurrence, wall, day))),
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
  {
    calendars,
    preferences,
  }: { calendars: readonly Calendar[]; preferences: Preferences },
  occurrences: readonly Occurrence[] | null,
  day: number,
  editing: Occurrence | null
) {
  const open = dialogOf(props.dialog);

  const found =
    open !== null && open.kind !== "new"
      ? (occurrences?.find((occurrence) => occurrence.key === open.key) ?? null)
      : null;

  const edited =
    open?.kind === "edit" ? (found ?? keyed(editing, open.key)) : null;

  const close = () => CalendarPageMessage.RequestedCloseDialog();

  const notice = ({ message, failed }: { message: string; failed: boolean }) =>
    CalendarPageMessage.Notified({ message, failed });

  const finished = ({ message }: { message: string }) =>
    CalendarPageMessage.Finished({ message });

  const saved = (event: { message: string; calendarId: string }) =>
    CalendarPageMessage.Saved(event);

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
          Notified: notice,
        },
      }),
    open?.kind === "edit" &&
      edited !== null &&
      EventEditor(h, {
        key: `edit-${open.key}`,
        props: {
          open: true,
          occurrence: edited,
          start: 0,
          allDay: edited.allDay,
          timeZone: preferences.timeZone,
          calendars,
          defaultCalendarId: preferences.defaultCalendarId,
          weekStart: preferences.weekStart,
        },
        onEmit: {
          Saved: saved,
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
          Saved: saved,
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

/** The event, if it's the one `key` names. */
const keyed = (occurrence: Occurrence | null, key: string) =>
  occurrence?.key === key ? occurrence : null;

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
