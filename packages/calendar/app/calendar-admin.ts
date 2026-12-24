import {
  addToast,
  ConfirmDialog,
  EmptyState,
  FormDialog,
  keepLoaded,
  LoadFailed,
  LoadingRows,
  PageHeader,
  TextField,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { CalendarDays } from "lucide";

import type { CalendarPerson } from "../shared/api";
import {
  CalendarClient,
  EraseCalendarData,
  failureMessage,
  GetCalendarPeople,
  SetHandleOf,
} from "./api";

const Person = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  upcomingBookings: Schema.Number,
});

export const CalendarAdminMessage = UiSchema.TaggedEnum({
  ClickedChangeHandle: { person: Person, handle: Schema.String },
  UpdatedHandle: { value: Schema.String },
  SubmittedHandle: {},
  SucceededHandle: {},
  ClickedErase: { person: Person },
  ConfirmedErase: {},
  SucceededErase: { name: Schema.String, cancelled: Schema.Number },
  Failed: { message: Schema.String },
  RequestedClose: {},
});

type Msg = typeof CalendarAdminMessage.Type;

const Model = Schema.Struct({
  editing: Schema.NullOr(Person),
  handle: Schema.String,
  erasing: Schema.NullOr(Person),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const closed = {
  editing: null,
  handle: "",
  erasing: null,
  busy: false,
  error: null,
} satisfies typeof Model.Type;

const plural = (count: number, one: string, many: string) =>
  `${count}\u00A0${count === 1 ? one : many}`;

/**
 * Administration → Calendars: everyone who opened the calendar, what they
 * have, their booking page address to change, and their calendar data to
 * delete. For members given "Manage calendars"; the API checks it again.
 */
export const CalendarAdminNoDeps = Html.component({
  name: "CalendarAdmin",
  model: Model,
  message: CalendarAdminMessage,
  queries: { people: { query: GetCalendarPeople, args: () => ({}) } },
  restore: () => closed,
}).make({
  init: () => closed,
  update: {
    ClickedChangeHandle: ($, { person, handle }) =>
      $.evolve({ ...closed, editing: person, handle }),
    UpdatedHandle: ($, { value }) => $.evolve({ handle: value, error: null }),
    SubmittedHandle: ($) => {
      const person = $.model.editing;

      if (person === null || $.model.busy) return $.model;

      return $.evolve({ busy: true, error: null }).run(
        SetHandleOf.make({
          params: { userId: person.userId },
          payload: { handle: $.model.handle.trim().toLowerCase() || null },
        }).pipe(
          Command.match({
            onSuccess: () => CalendarAdminMessage.SucceededHandle(),
            onFailure: (error) =>
              CalendarAdminMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    SucceededHandle: ($) =>
      $.evolve(closed).send(
        ToastProvider,
        addToast("calendar-admin", "Booking page address changed")
      ),
    ClickedErase: ($, { person }) => $.evolve({ ...closed, erasing: person }),
    ConfirmedErase: ($) => {
      const person = $.model.erasing;

      if (person === null || $.model.busy) return $.model;

      return $.evolve({ busy: true, error: null }).run(
        EraseCalendarData.make({ params: { userId: person.userId } }).pipe(
          Command.match({
            onSuccess: ({ cancelled }) =>
              CalendarAdminMessage.SucceededErase({
                name: person.name,
                cancelled,
              }),
            onFailure: (error) =>
              CalendarAdminMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    SucceededErase: ($, { name, cancelled }) =>
      $.evolve(closed).send(
        ToastProvider,
        addToast(
          "calendar-admin",
          cancelled === 0
            ? `${name}'s calendar data is deleted`
            : `${name}'s calendar data is deleted; ${plural(cancelled, "guest was", "guests were")} told`
        )
      ),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    RequestedClose: ($) => ($.model.busy ? $.model : $.evolve(closed)),
  },
  view: (h, model) =>
    h.div.class("settings-section").children(
      PageHeader(
        h,
        "Calendars",
        "Everyone who uses the calendar: their booking page address, and deleting their calendar data."
      ),
      AsyncResult.match(keepLoaded(h.queries.people), {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "the workspace's calendars"),
        onSuccess: ({ value }) =>
          value.people.length === 0
            ? h.div.class("group").children(
                EmptyState(h, {
                  icon: CalendarDays,
                  title: "No one uses the calendar yet",
                  detail: "People are listed once they open it.",
                })
              )
            : h.ul
                .class("group cal-admin-rows")
                .attr("aria-label", "People")
                .children(value.people.map((person) => row(h, person))),
      }),
      dialogs(h, model)
    ),
});

function row(h: Html.H<Msg>, person: CalendarPerson) {
  const brief = {
    userId: person.userId,
    name: person.name,
    upcomingBookings: person.upcomingBookings,
  };

  return h.li
    .key(person.userId)
    .class("row")
    .children(
      h.div
        .class("grow")
        .children(
          h.b(person.name),
          h.small(
            [
              person.handle === null
                ? "No booking page address"
                : `Booking page address “${person.handle}”`,
              plural(person.calendars, "calendar", "calendars"),
              plural(person.events, "event", "events"),
              person.upcomingBookings > 0
                ? plural(
                    person.upcomingBookings,
                    "booking to come",
                    "bookings to come"
                  )
                : null,
            ]
              .filter(Boolean)
              .join(" · ")
          )
        ),
      h.div.class("row-trail").children(
        h.button
          .class("link")
          .attrs({
            type: "button",
            "aria-label": `Change ${person.name}'s booking page address`,
          })
          .on(
            "click",
            CalendarAdminMessage.ClickedChangeHandle({
              person: brief,
              handle: person.handle ?? "",
            })
          )
          .children("Address"),
        h.button
          .class("link link-danger")
          .attrs({
            type: "button",
            "aria-label": `Delete ${person.name}'s calendar data`,
          })
          .on("click", CalendarAdminMessage.ClickedErase({ person: brief }))
          .children("Delete data")
      )
    );
}

function dialogs(h: Html.H<Msg>, model: typeof Model.Type) {
  const { editing, erasing } = model;
  const coming = erasing?.upcomingBookings ?? 0;

  return [
    FormDialog(h, {
      key: "handle",
      open: editing !== null,
      title: `${editing?.name ?? "Their"}'s booking page address`,
      detail:
        "Links they shared stop working once it changes. Leave it empty to close their booking pages.",
      submit: model.busy ? "Saving…" : "Save",
      busy: model.busy,
      error: model.error,
      onSubmit: CalendarAdminMessage.SubmittedHandle(),
      onCancel: CalendarAdminMessage.RequestedClose(),
      fields: h.div.class("fields").children(
        TextField(h, {
          key: "handle",
          label: "Address",
          value: model.handle,
          help: "Lowercase letters, digits and dashes, 3 to 40.",
          onUpdate: (value) => CalendarAdminMessage.UpdatedHandle({ value }),
        })
      ),
    }),
    ConfirmDialog(h, {
      key: "erase",
      open: erasing !== null,
      title: `Delete ${erasing?.name ?? "their"}'s calendar data?`,
      detail: `Their calendars and events, booking pages, bookings and booking page address are deleted for good.${
        coming > 0
          ? ` ${plural(coming, "booking", "bookings")} still to come ${coming === 1 ? "is" : "are"} cancelled first, and the guests are told by email.`
          : ""
      }`,
      confirm: "Delete calendar data",
      danger: true,
      busy: model.busy,
      error: model.error,
      onConfirm: CalendarAdminMessage.ConfirmedErase(),
      onCancel: CalendarAdminMessage.RequestedClose(),
    }),
  ];
}

export const CalendarAdmin = CalendarAdminNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetCalendarPeople.layer,
      SetHandleOf.layer,
      EraseCalendarData.layer
    ).pipe(Layer.provideMerge(CalendarClient.layer))
  )
);
