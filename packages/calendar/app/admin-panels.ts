import {
  addToast,
  ConfirmDialog,
  Icon,
  keepLoaded,
  StepDialog,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { CalendarClock, CalendarDays, Plus, Trash2 } from "lucide";
import type { IconNode } from "lucide";

import { CalendarColor } from "../shared/api";
import type { CalendarPerson } from "../shared/api";
import {
  CalendarClient,
  calendarsArgs,
  DeleteTeamCalendar,
  EraseCalendarData,
  failureMessage,
  GetCalendarPerson,
  GetTeamBooking,
  GetTeamCalendar,
  SaveTeamCalendar,
  UpdateTeamBookingType,
} from "./api";
import { BookingDialog, hostingChoices } from "./booking-dialogs";
import { bookingRows, pageFacts } from "./booking-rows";
import { ColorChoices } from "./color-choices";

/**
 * The calendar's cards in Administration, for those given "Manage
 * calendars" (the API checks it; others see none): on a team's page, its
 * calendar to turn on or off and its booking pages; on a person's, what they have, to delete.
 */

const plural = (count: number, one: string, many: string) =>
  `${count}\u00A0${count === 1 ? one : many}`;

const cardHeader = <M>(
  h: Html.H<M>,
  icon: IconNode,
  title: string,
  detail: string,
  action: View.Content<M> | false
) =>
  h.header.children(
    h.span.class("ic2").children(Icon(h, icon)),
    h.div.class("grow").children(h.b(title), h.small(detail)),
    action
  );

export const TeamCalendarMessage = UiSchema.TaggedEnum({
  ClickedTurnOn: {},
  PickedColor: { color: CalendarColor },
  ClickedTurnOff: {},
  ConfirmedTurnOff: {},
  RequestedCloseDialog: {},
  Succeeded: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const TeamCalendarPanelNoDeps = Html.component({
  name: "TeamCalendarPanel",
  props: Schema.Struct({ teamId: Schema.String }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    asking: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: TeamCalendarMessage,
  queries: {
    calendar: {
      query: GetTeamCalendar,
      args: ({ props }) => ({ params: { teamId: props.teamId } }),
    },
  },
  restore: false,
}).make({
  init: () => ({ busy: false, asking: false, error: null }),
  update: {
    ClickedTurnOn: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true }).run(
            save($.props.teamId, {}, "The team has a calendar now")
          ),
    PickedColor: ($, { color }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true }).run(
            save($.props.teamId, { color }, "Color saved")
          ),
    ClickedTurnOff: ($) => $.evolve({ asking: true, error: null }),
    ConfirmedTurnOff: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            DeleteTeamCalendar.make({
              params: { teamId: $.props.teamId },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  TeamCalendarMessage.Succeeded({
                    message: "The team's calendar is deleted",
                  }),
                onFailure: (error) =>
                  TeamCalendarMessage.Failed({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    RequestedCloseDialog: ($) =>
      $.model.busy ? $.model : $.evolve({ asking: false }),
    Succeeded: ($, { message }) =>
      $.evolve({ busy: false, asking: false }).send(
        ToastProvider,
        addToast("team-calendar", message)
      ),
    Failed: ($, { message }) =>
      $.model.asking
        ? $.evolve({ busy: false, error: message })
        : $.evolve({ busy: false }).send(
            ToastProvider,
            addToast("team-calendar", message, "error")
          ),
  },
  view: (h, model) => {
    const loaded = keepLoaded(h.queries.calendar);

    // Nothing to see for someone who may not manage calendars.
    if (!AsyncResult.isSuccess(loaded)) return h.div.attr("hidden", "");
    const { calendar } = loaded.value;

    return h.section
      .class("card3")
      .attr("aria-label", "Calendar")
      .children(
        cardHeader(
          h,
          CalendarDays,
          "Calendar",
          calendar === null
            ? "One calendar everyone on the team sees and adds to."
            : "Everyone on the team sees it and can add and change its events.",
          calendar === null
            ? h.button
                .class("btn btn-quiet btn-sm")
                .attrs({
                  type: "button",
                  "aria-disabled": ariaTrue(model.busy),
                })
                .on("click", TeamCalendarMessage.ClickedTurnOn())
                .children("Turn on")
            : h.button
                .class("link link-danger")
                .attrs({
                  type: "button",
                  "aria-label": "Delete the team's calendar",
                })
                .on("click", TeamCalendarMessage.ClickedTurnOff())
                .children("Delete")
        ),
        calendar !== null &&
          h.div.class("cal-team-color").children(
            h.span.id(h.id("color")).children("Color"),
            ColorChoices(h, {
              labelledBy: h.id("color"),
              value: calendar.color,
              busy: model.busy,
              onPick: (color) => TeamCalendarMessage.PickedColor({ color }),
            })
          ),
        ConfirmDialog(h, {
          key: "delete-team-calendar",
          open: model.asking,
          title: "Delete the team's calendar?",
          detail:
            calendar === null || calendar.events === 0
              ? "It has no events. You can turn it on again."
              : `Its ${plural(calendar.events, "event is", "events are")} deleted for everyone on the team, and can't be brought back. Their guests aren't emailed.`,
          confirm: "Delete calendar",
          danger: true,
          busy: model.busy,
          error: model.error,
          onConfirm: TeamCalendarMessage.ConfirmedTurnOff(),
          onCancel: TeamCalendarMessage.RequestedCloseDialog(),
        })
      );
  },
});

const ariaTrue = (value: boolean) => (value ? "true" : undefined);

const save = (
  teamId: string,
  payload: { color?: typeof CalendarColor.Type },
  message: string
) =>
  SaveTeamCalendar.make({ params: { teamId }, payload }).pipe(
    Command.match({
      onSuccess: () => TeamCalendarMessage.Succeeded({ message }),
      onFailure: (error) =>
        TeamCalendarMessage.Failed({ message: failureMessage(error) }),
    })
  );

export const TeamCalendarPanel = TeamCalendarPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetTeamCalendar.layer,
      SaveTeamCalendar.layer,
      DeleteTeamCalendar.layer
    ).pipe(Layer.provideMerge(CalendarClient.layer))
  )
);

export const TeamBookingMessage = UiSchema.TaggedEnum({
  ClickedOpen: { dialog: Schema.String },
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  FailedQuietly: { message: Schema.String },
});

/** The dialogs of a team's booking pages, among those of the other cards on the team's page. */
const bookingDialogs = new Set(["new-type", "type", "delete-type"]);

export const TeamBookingPanelNoDeps = Html.component({
  name: "TeamBookingPanel",
  props: Schema.Struct({
    teamId: Schema.String,
    dialog: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({}),
  message: TeamBookingMessage,
  queries: {
    booking: {
      query: GetTeamBooking,
      args: ({ props }) => ({ params: { teamId: props.teamId } }),
    },
  },
  restore: false,
}).make({
  init: () => ({}),
  update: {
    ClickedOpen: ($, { dialog }) =>
      $.run(StepDialog.make({ dialog }).pipe(Command.asNoop)),
    ToggledEnabled: ($, { id, enabled }) => {
      const booking = keepLoaded($.queries.booking);

      const type = AsyncResult.isSuccess(booking)
        ? booking.value.types.find((item) => item.id === id)
        : undefined;

      if (type === undefined) return $.model;
      const { id: _id, url: _url, ...input } = type;

      return $.run(
        UpdateTeamBookingType.make({
          params: { teamId: $.props.teamId, id },
          payload: { ...input, enabled },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              TeamBookingMessage.FailedQuietly({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    FailedQuietly: ($, { message }) =>
      $.send(ToastProvider, addToast("team-booking", message, "error")),
  },
  view: (h) => {
    const { teamId, dialog } = h.props;
    const loaded = keepLoaded(h.queries.booking);

    // Nothing to see for someone who may not manage calendars.
    if (!AsyncResult.isSuccess(loaded)) return h.div.attr("hidden", "");
    const { types, base, handle, people, senders } = loaded.value;

    return h.section
      .class("card3 cal-team-pages")
      .attr("aria-label", "Booking pages")
      .children(
        cardHeader(
          h,
          CalendarClock,
          "Booking pages",
          "Pages where guests pick a free time with the team.",
          h.button
            .class("btn btn-quiet btn-sm")
            .attrs({ type: "button", "aria-label": "Add a booking page" })
            .on("click", TeamBookingMessage.ClickedOpen({ dialog: "new-type" }))
            .children(Icon(h, Plus), "Add")
        ),
        types.length > 0 &&
          bookingRows(h, {
            label: "The team's booking pages",
            types,
            detail: (type) => [
              ...pageFacts(type, calendarsArgs.query.zone),
              hostingChoices.find((item) => item.value === type.hosting)
                ?.label ?? "",
            ],
            actions: {
              open: (name) => TeamBookingMessage.ClickedOpen({ dialog: name }),
              toggle: (id, enabled) =>
                TeamBookingMessage.ToggledEnabled({ id, enabled }),
            },
          }),
        dialog !== null &&
          bookingDialogs.has(dialog.split(":")[0] ?? "") &&
          BookingDialog(h, {
            key: dialog,
            props: {
              dialog,
              owner: { kind: "team", teamId, types, people },
              handle,
              base,
              timeZone: calendarsArgs.query.zone,
              senders,
            },
          })
      );
  },
});

export const TeamBookingPanel = TeamBookingPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetTeamBooking.layer, UpdateTeamBookingType.layer).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);

export const PersonCalendarMessage = UiSchema.TaggedEnum({
  ClickedDelete: {},
  ConfirmedDelete: {},
  RequestedCloseDialog: {},
  Succeeded: { message: Schema.String },
  Failed: { message: Schema.String },
});

const summary = (person: CalendarPerson) =>
  [
    plural(person.calendars, "calendar", "calendars"),
    plural(person.events, "event", "events"),
    person.upcomingBookings > 0 &&
      plural(person.upcomingBookings, "booking to come", "bookings to come"),
  ]
    .filter(Boolean)
    .join(" · ");

export const PersonCalendarPanelNoDeps = Html.component({
  name: "PersonCalendarPanel",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    asking: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: PersonCalendarMessage,
  queries: {
    person: {
      query: GetCalendarPerson,
      args: ({ props }) => ({ params: { userId: props.userId } }),
    },
  },
  restore: false,
}).make({
  init: () => ({ busy: false, asking: false, error: null }),
  update: {
    ClickedDelete: ($) => $.evolve({ asking: true, error: null }),
    ConfirmedDelete: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            EraseCalendarData.make({
              params: { userId: $.props.userId },
            }).pipe(
              Command.match({
                onSuccess: ({ cancelled }) =>
                  PersonCalendarMessage.Succeeded({
                    message:
                      cancelled === 0
                        ? "Calendar data deleted"
                        : `Calendar data deleted, ${plural(cancelled, "booking", "bookings")} cancelled`,
                  }),
                onFailure: (error) =>
                  PersonCalendarMessage.Failed({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    RequestedCloseDialog: ($) =>
      $.model.busy ? $.model : $.evolve({ asking: false }),
    Succeeded: ($, { message }) =>
      $.evolve({ busy: false, asking: false }).send(
        ToastProvider,
        addToast("person-calendar", message)
      ),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const loaded = keepLoaded(h.queries.person);
    const person = AsyncResult.isSuccess(loaded) ? loaded.value.person : null;

    // Nor for a person who never opened the calendar.
    if (person === null) return h.div.attr("hidden", "");
    const coming = person.upcomingBookings;

    return h.section
      .class("card3")
      .attr("aria-label", "Calendar")
      .children(
        cardHeader(
          h,
          CalendarDays,
          "Calendar",
          summary(person),
          h.button
            .class("btn btn-quiet btn-sm danger")
            .attr("type", "button")
            .on("click", PersonCalendarMessage.ClickedDelete())
            .children(Icon(h, Trash2), "Delete data")
        ),
        ConfirmDialog(h, {
          key: "erase",
          open: model.asking,
          title: "Delete their calendar data?",
          detail: `Their calendars and events, booking pages and bookings are deleted for good. What they added to a team's calendar stays.${
            coming > 0
              ? ` ${plural(coming, "booking", "bookings")} still to come ${coming === 1 ? "is" : "are"} cancelled first, and the guests are told by email.`
              : ""
          }`,
          confirm: "Delete calendar data",
          danger: true,
          busy: model.busy,
          error: model.error,
          onConfirm: PersonCalendarMessage.ConfirmedDelete(),
          onCancel: PersonCalendarMessage.RequestedCloseDialog(),
        })
      );
  },
});

export const PersonCalendarPanel = PersonCalendarPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetCalendarPerson.layer, EraseCalendarData.layer).pipe(
      Layer.provideMerge(CalendarClient.layer)
    )
  )
);
