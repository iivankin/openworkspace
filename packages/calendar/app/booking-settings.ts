import {
  addToast,
  CopyButton,
  EmptyState,
  Icon,
  keepLoaded,
  FailedLoad,
  LoadFailed,
  LoadingRows,
  PageHeader,
  RefetchQuery,
  StepDialog,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { CalendarClock, ExternalLink, Plus } from "lucide";

import type { Booking, BookingType, SharedBookingType } from "../shared/api";
import {
  CalendarClient,
  failureMessage,
  GetBookings,
  GetBookingTypes,
  GetCalendars,
  ownOf,
  calendarsArgs,
  GetSenders,
  UpdateBookingType,
} from "./api";
import { BookingDialog } from "./booking-dialogs";
import { bookingRows, pageFacts } from "./booking-rows";
import { toWall, whenText } from "./dates";

const BookingsFailed = FailedLoad("calendar/BookingsFailed", GetBookings);

const RetryBookingPages = RefetchQuery(
  "calendar/RetryBookingPages",
  GetBookingTypes
);

export const BookingSettingsMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ClickedOpen: { dialog: Schema.String },
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  FailedQuietly: { message: Schema.String },
});

type Msg = typeof BookingSettingsMessage.Type;

/**
 * Settings → Booking pages: the person's link, the kinds of meeting people
 * can book on it (how long, which hours, how far ahead), and what was booked.
 */
export const BookingSettingsNoDeps = Html.component({
  name: "BookingSettings",
  props: Schema.Struct({
    dialog: Schema.NullOr(Schema.String),
    now: Schema.Number,
  }),
  model: Schema.Struct({}),
  message: BookingSettingsMessage,
  queries: {
    types: {
      query: GetBookingTypes,
      args: () => calendarsArgs,
    },
    bookings: { query: GetBookings, args: () => ({}) },
    calendars: {
      query: GetCalendars,
      args: () => calendarsArgs,
    },
    senders: {
      query: GetSenders,
      args: () => ({}),
    },
  },
  restore: false,
}).make({
  init: () => ({}),
  update: {
    ClickedRetry: ($) => $.run(RetryBookingPages.make({})),
    ClickedOpen: ($, { dialog }) =>
      $.run(StepDialog.make({ dialog }).pipe(Command.asNoop)),
    ToggledEnabled: ($, { id, enabled }) => {
      const types = keepLoaded($.queries.types);

      const type = AsyncResult.isSuccess(types)
        ? types.value.types.find((item) => item.id === id)
        : undefined;

      if (type === undefined) return $.model;
      const { id: _id, url: _url, ...input } = type;

      return $.run(
        UpdateBookingType.make({
          params: { id },
          payload: { ...input, enabled },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              BookingSettingsMessage.FailedQuietly({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    FailedQuietly: ($, { message }) =>
      $.send(ToastProvider, addToast("booking", message, "error")),
  },
  view: (h) => {
    const { props } = h;

    // A refresh that failed keeps the open dialog, and what's typed in it.
    const loaded = {
      calendars: keepLoaded(h.queries.calendars),
      bookings: keepLoaded(h.queries.bookings),
      senders: keepLoaded(h.queries.senders),
    };

    return h.div.class("settings-section cal-settings").children(
      PageHeader(
        h,
        "Booking pages",
        "Pages where anyone can pick a free time with you, without a back-and-forth."
      ),
      AsyncResult.match(keepLoaded(h.queries.types), {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () =>
          LoadFailed(
            h,
            "your booking pages",
            undefined,
            BookingSettingsMessage.ClickedRetry()
          ),
        onSuccess: ({ value }) => {
          const calendars = AsyncResult.isSuccess(loaded.calendars)
            ? loaded.calendars.value
            : null;

          const timeZone = calendars?.preferences.timeZone ?? "UTC";

          return [
            linkCard(h, value.handle, value.base),
            typesList(h, value.types, calendars?.preferences.timeZone ?? null),
            teamsList(h, value.teams, calendars?.preferences.timeZone ?? null),
            bookingsList(h, loaded.bookings, timeZone, props.now),
            props.dialog !== null &&
              calendars !== null &&
              !AsyncResult.isInitial(loaded.senders) &&
              BookingDialog(h, {
                key: props.dialog,
                props: {
                  dialog: props.dialog,
                  owner: {
                    kind: "person",
                    types: value.types,
                    calendars: ownOf(calendars.calendars),
                    defaultCalendarId: calendars.preferences.defaultCalendarId,
                    bookings: AsyncResult.isSuccess(loaded.bookings)
                      ? loaded.bookings.value.bookings
                      : [],
                  },
                  handle: value.handle,
                  base: value.base,
                  timeZone,
                  senders: AsyncResult.isSuccess(loaded.senders)
                    ? loaded.senders.value.senders
                    : null,
                },
              }),
          ];
        },
      })
    );
  },
});

function linkCard(h: Html.H<Msg>, handle: string, base: string) {
  const url = `${base}/${handle}`;

  return h.section.class("card3 cal-link-card").children(
    h.div.class("cal-link").children(
      h.div.class("grow").children(h.small("Your booking link"), h.code(url)),
      CopyButton(h, {
        key: "booking-link",
        props: { text: url, label: "Copy link" },
      }),
      h.a
        .class("link")
        .attrs({
          href: url,
          target: "_blank",
          rel: "noopener",
          "aria-label": "Open your booking page",
        })
        .children(Icon(h, ExternalLink))
    )
  );
}

function typesList(
  h: Html.H<Msg>,
  types: readonly BookingType[],
  /** The calendar's, once it's known. */
  timeZone: string | null
) {
  return h.div.children(
    h.div.class("cal-settings-head").children(
      h.h2.class("subhead").children("Meetings people can book"),
      h.button
        .class("btn btn-quiet btn-sm")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "new-type" }))
        .children(Icon(h, Plus), h.span("New"))
    ),
    types.length === 0
      ? h.div.class("group").children(
          EmptyState(h, {
            icon: CalendarClock,
            title: "No meetings to book yet",
            detail:
              "Add one, such as a 30-minute intro call on weekdays from 9 to 5. Guests see only the times you're free.",
          })
        )
      : bookingRows(h, {
          label: "Meetings people can book",
          types,
          detail: (type) => pageFacts(type, timeZone),
          actions: {
            open: (dialog) => BookingSettingsMessage.ClickedOpen({ dialog }),
            toggle: (id, enabled) =>
              BookingSettingsMessage.ToggledEnabled({ id, enabled }),
          },
        })
  );
}

/** Their teams' pages, to share the links of. */
const teamsList = (
  h: Html.H<Msg>,
  types: readonly SharedBookingType[],
  timeZone: string | null
) =>
  types.length > 0 &&
  h.div.children(
    h.h2.class("subhead").children("Your teams' pages"),
    bookingRows(h, {
      label: "Your teams' pages",
      types,
      detail: (type) => [type.team, ...pageFacts(type, timeZone)],
    })
  );

function bookingsList(
  h: Html.H<Msg>,
  result: AsyncResult.AsyncResult<
    { readonly bookings: readonly Booking[] },
    unknown
  >,
  timeZone: string,
  now: number
) {
  return h.div.children(
    h.h2.class("subhead").children("Coming up"),
    AsyncResult.match(result, {
      onInitial: () => LoadingRows(h, 2),
      onFailure: () =>
        BookingsFailed(h, {
          key: "failed",
          props: { what: "what was booked" },
        }),
      onSuccess: ({ value }) => {
        const upcoming = value.bookings.filter((booking) => booking.end > now);

        return upcoming.length === 0
          ? h.p
              .class("card-note cal-none")
              .children(
                "Nothing booked yet. What guests book shows here and on your calendar."
              )
          : h.ul
              .class("group cal-rows")
              .attr("aria-label", "Bookings coming up")
              .children(
                upcoming.map((booking) =>
                  h.li
                    .key(booking.id)
                    .class("row")
                    .children(
                      h.div.class("grow").children(
                        h.b(`${booking.guestName} · ${booking.typeTitle}`),
                        h.small(
                          whenText(
                            {
                              start: toWall(booking.start, timeZone),
                              end: toWall(booking.end, timeZone),
                            },
                            false
                          )
                        ),
                        booking.notes !== "" &&
                          h.small
                            .class("cal-booking-notes")
                            .children(`“${booking.notes}”`)
                      ),
                      h.div.class("row-trail").children(
                        h.a
                          .class("link")
                          .attr("href", `mailto:${booking.guestEmail}`)
                          .children("Email"),
                        h.button
                          .class("link link-danger")
                          .attrs({
                            type: "button",
                            "aria-label": `Cancel ${booking.guestName}'s booking`,
                          })
                          .on(
                            "click",
                            BookingSettingsMessage.ClickedOpen({
                              dialog: `cancel-booking:${booking.id}`,
                            })
                          )
                          .children("Cancel")
                      )
                    )
                )
              );
      },
    })
  );
}

export const BookingSettings = BookingSettingsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetBookingTypes.layer,
      GetBookings.layer,
      GetCalendars.layer,
      GetSenders.layer,
      UpdateBookingType.layer
    ).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
