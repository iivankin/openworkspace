import {
  addToast,
  CopyButton,
  DashedPrompt,
  EmptyState,
  Icon,
  keepLoaded,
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
import { Switch, ToastProvider } from "effect/ui/kit";
import { CalendarClock, ExternalLink, Plus } from "lucide";

import type { Booking, BookingType } from "../shared/api";
import {
  CalendarClient,
  failureMessage,
  GetBookings,
  GetBookingTypes,
  GetCalendars,
  calendarsArgs,
  GetSenders,
  UpdateBookingType,
} from "./api";
import { BookingDialog, hoursText } from "./booking-dialogs";
import { durationText, toWall, whenText } from "./dates";
import { zoneText } from "./zones";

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
      const type = AsyncResult.isSuccess($.queries.types)
        ? $.queries.types.value.types.find((item) => item.id === id)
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
          const calendars = AsyncResult.isSuccess(h.queries.calendars)
            ? h.queries.calendars.value
            : null;

          const timeZone = calendars?.preferences.timeZone ?? "UTC";

          return [
            linkCard(h, value.handle, value.base),
            typesList(
              h,
              value.types,
              value.handle !== null,
              calendars?.preferences.timeZone ?? null
            ),
            bookingsList(h, h.queries.bookings, timeZone, props.now),
            props.dialog !== null &&
              calendars !== null &&
              !AsyncResult.isInitial(h.queries.senders) &&
              BookingDialog(h, {
                key: props.dialog,
                props: {
                  dialog: props.dialog,
                  types: value.types,
                  handle: value.handle,
                  base: value.base,
                  calendars: calendars.calendars,
                  preferences: calendars.preferences,
                  senders: AsyncResult.isSuccess(h.queries.senders)
                    ? h.queries.senders.value.senders
                    : null,
                  bookings: AsyncResult.isSuccess(h.queries.bookings)
                    ? h.queries.bookings.value.bookings
                    : [],
                },
              }),
          ];
        },
      })
    );
  },
});

function linkCard(h: Html.H<Msg>, handle: string | null, base: string) {
  if (handle === null) {
    return DashedPrompt(h, {
      title: "Choose your link. ",
      detail:
        "People book you at an address with your name in it, which you can share anywhere.",
      action: h.button
        .class("btn btn-primary btn-sm")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "handle" }))
        .children("Choose a link"),
    });
  }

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
        .children(Icon(h, ExternalLink)),
      h.button
        .class("link")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "handle" }))
        .children("Change")
    )
  );
}

function typesList(
  h: Html.H<Msg>,
  types: readonly BookingType[],
  hasHandle: boolean,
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
      : h.ul
          .class("group cal-rows")
          .attr("aria-label", "Meetings people can book")
          .children(
            types.map((type) =>
              h.li
                .key(type.id)
                .class("row")
                .children(
                  h.div.class("grow").children(
                    h.b(type.title),
                    h.small(
                      [
                        durationText(type.duration),
                        // Hours of another zone than the calendar's say whose they are.
                        timeZone === null || type.timeZone === timeZone
                          ? hoursText(type.weekly)
                          : `${hoursText(type.weekly)} (${zoneText(type.timeZone)})`,
                        ...(type.enabled ? [] : ["Off"]),
                      ].join(" · ")
                    )
                  ),
                  h.div.class("row-trail").children(
                    hasHandle &&
                      type.url !== null &&
                      CopyButton(h, {
                        key: `copy-${type.id}`,
                        props: {
                          text: type.url,
                          label: `Copy link to ${type.title}`,
                        },
                      }),
                    h.button
                      .class("link")
                      .attrs({
                        type: "button",
                        "aria-label": `Edit ${type.title}`,
                      })
                      .on(
                        "click",
                        BookingSettingsMessage.ClickedOpen({
                          dialog: `type:${type.id}`,
                        })
                      )
                      .children("Edit"),
                    h.button
                      .class("link link-danger")
                      .attrs({
                        type: "button",
                        "aria-label": `Delete ${type.title}`,
                      })
                      .on(
                        "click",
                        BookingSettingsMessage.ClickedOpen({
                          dialog: `delete-type:${type.id}`,
                        })
                      )
                      .children("Delete"),
                    Switch(h, {
                      props: { checked: type.enabled, disabled: false },
                      onToggle: ({ checked }) =>
                        BookingSettingsMessage.ToggledEnabled({
                          id: type.id,
                          enabled: checked,
                        }),
                      view: (parts) =>
                        parts
                          .root(
                            h.button
                              .class("switch switch-sm")
                              .attr("aria-label", `Bookable: ${type.title}`)
                          )
                          .children(parts.thumb(h.span.class("thumb"))),
                    })
                  )
                )
            )
          )
  );
}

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
      onFailure: () => LoadFailed(h, "what was booked"),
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
