import {
  FormDialog,
  Icon,
  linkedText,
  SelectField,
} from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dialog, Switch } from "effect/ui/kit";
import { CalendarDays, Clock, MapPin, Repeat, Users, Video, X } from "lucide";

import { Calendar, Occurrence } from "../shared/api";
import type { Attendee } from "../shared/api";
import type { InvitationAnswer } from "../shared/module";
import { describeRule } from "../shared/rule-text";
import {
  AnswerEvent,
  CalendarClient,
  DeleteEvent,
  failureMessage,
} from "./api";
import { reminderText, wallOf, whenText } from "./dates";
import { scopeOptions, scopesFor } from "./scopes";

const statusText: Record<Attendee["status"], string> = {
  "NEEDS-ACTION": "Hasn't answered",
  ACCEPTED: "Going",
  TENTATIVE: "Maybe",
  DECLINED: "Not going",
};

const answers: readonly (readonly [InvitationAnswer, string])[] = [
  ["ACCEPTED", "Yes"],
  ["TENTATIVE", "Maybe"],
  ["DECLINED", "No"],
];

const URL_LIKE = /^https?:\/\/\S+$/u;

export const EventDetailsMessage = UiSchema.TaggedEnum({
  ClickedAnswer: {
    answer: Schema.Literals(["ACCEPTED", "TENTATIVE", "DECLINED"]),
  },
  PickedAnswerFor: { value: Schema.String },
  SucceededAnswer: { answer: Schema.String },
  FailedAnswer: { message: Schema.String },
  ClickedEdit: {},
  ClickedDelete: {},
  RequestedClose: {},
});

export const EventDetailsEvents = UiSchema.TaggedEnum({
  RequestedEdit: {},
  RequestedDelete: {},
  RequestedClose: {},
  Notice: { message: Schema.String, failed: Schema.Boolean },
});

const DetailsModel = Schema.Struct({
  answering: Schema.NullOr(Schema.String),
  /**
   * Of a series: whether an answer is for this occurrence or all of them,
   * as picked on the occurrence `answerForKey`. On any other, it's for all;
   * for one the organizer changed, or answered alone before, only for it.
   */
  answerFor: Schema.Literals(["this", "all"]),
  answerForKey: Schema.NullOr(Schema.String),
});

const answerScope = (model: typeof DetailsModel.Type, occurrence: Occurrence) =>
  model.answerForKey === occurrence.key
    ? model.answerFor
    : occurrence.apart
      ? "this"
      : "all";

/**
 * An event, read first: when, where, who, and the person's answer to an
 * invitation; Edit and Delete from there. `occurrence` null is one the
 * calendar no longer has (a link to a deleted event).
 */
export const EventDetailsNoDeps = Html.component({
  name: "EventDetails",
  props: Schema.Struct({
    open: Schema.Boolean,
    occurrence: Schema.NullOr(Occurrence),
    loading: Schema.Boolean,
    calendars: Schema.Array(Calendar),
    timeZone: Schema.String,
  }),
  model: DetailsModel,
  message: EventDetailsMessage,
  events: EventDetailsEvents,
  restore: false,
}).make({
  init: () => ({
    answering: null,
    answerFor: "all" as const,
    answerForKey: null,
  }),
  update: {
    ClickedAnswer: ($, { answer }) => {
      const { occurrence } = $.props;

      if (occurrence === null || $.model.answering !== null) return $.model;

      return $.evolve({ answering: answer }).run(
        AnswerEvent.make({
          params: { id: occurrence.eventId },
          payload:
            occurrence.occurrence === null
              ? { answer }
              : {
                  answer,
                  scope: answerScope($.model, occurrence),
                  occurrence: occurrence.occurrence,
                },
        }).pipe(
          Command.match({
            onSuccess: () => EventDetailsMessage.SucceededAnswer({ answer }),
            onFailure: (error) =>
              EventDetailsMessage.FailedAnswer({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    PickedAnswerFor: ($, { value }) =>
      (value === "this" || value === "all") && $.props.occurrence !== null
        ? $.evolve({
            answerFor: value,
            answerForKey: $.props.occurrence.key,
          })
        : $.model,
    SucceededAnswer: ($, { answer }) =>
      $.evolve({ answering: null }).emit(
        EventDetailsEvents.Notice({
          message:
            answer === "DECLINED"
              ? "You told the organizer you're not going"
              : answer === "TENTATIVE"
                ? "You told the organizer you might go"
                : "You told the organizer you're going",
          failed: false,
        })
      ),
    FailedAnswer: ($, { message }) =>
      $.evolve({ answering: null }).emit(
        EventDetailsEvents.Notice({ message, failed: true })
      ),
    ClickedEdit: ($) => $.emit(EventDetailsEvents.RequestedEdit()),
    ClickedDelete: ($) => $.emit(EventDetailsEvents.RequestedDelete()),
    RequestedClose: ($) => $.emit(EventDetailsEvents.RequestedClose()),
  },
  view: (h, model) => {
    const { props } = h;
    const { occurrence } = props;

    const calendar = props.calendars.find(
      (item) => item.id === occurrence?.calendarId
    );

    return Dialog(h, {
      key: "event-details",
      props: { open: props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => EventDetailsMessage.RequestedClose(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.style({ display: "contents" }).children(
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("backdrop")),
            dialog.viewport(h.div.class("viewport")).children(
              dialog.popup(h.div.class("dlg cal-details")).children(
                h.header.class("dlg-head").children(
                  dialog
                    .title(h.h3)
                    .children(
                      occurrence === null
                        ? props.loading
                          ? "Loading the event…"
                          : "Event not found"
                        : occurrence.title
                    ),
                  dialog
                    .close(
                      h.button.class("dlg-x").attrs({
                        type: "button",
                        "aria-label": "Close",
                      })
                    )
                    .children(Icon(h, X))
                ),
                occurrence === null
                  ? !props.loading &&
                      dialog
                        .description(h.p.class("sub2"))
                        .children(
                          "It was deleted or moved, or it's in a calendar you've hidden."
                        )
                  : details(h, occurrence, calendar, props.timeZone, model)
              )
            )
          )
        ),
    });
  },
});

function details(
  h: Html.H<typeof EventDetailsMessage.Type>,
  occurrence: Occurrence,
  calendar: Calendar | undefined,
  timeZone: string,
  model: typeof DetailsModel.Type
) {
  const { answering } = model;
  const answerFor = answerScope(model, occurrence);
  const wall = wallOf(occurrence, timeZone);
  const invited = occurrence.answer !== null;
  // An invitation the organizer took back: there's only clearing it away.
  const gone = invited && occurrence.status === "cancelled";
  const link = URL_LIKE.test(occurrence.location) ? occurrence.location : null;

  const people = [
    ...(occurrence.organizer === null
      ? []
      : [{ ...occurrence.organizer, status: "organizer" as const }]),
    ...occurrence.attendees.filter(
      (guest) => guest.address !== occurrence.organizer?.address
    ),
  ];

  return h.div.class("cal-details-body").children(
    occurrence.status === "cancelled" &&
      h.div
        .class("banner banner-warn")
        .children(
          h.div.children(h.small("The organizer cancelled this event."))
        ),
    fact(
      h,
      Clock,
      h.span.children(
        whenText(wall, occurrence.allDay),
        occurrence.status === "tentative" &&
          h.em.class("cal-muted").children(" · Not confirmed")
      )
    ),
    occurrence.rrule !== null &&
      fact(
        h,
        Repeat,
        describeRule({ ...occurrence, rrule: occurrence.rrule }, dateLocale)
      ),
    occurrence.location !== "" &&
      fact(
        h,
        link === null ? MapPin : Video,
        link === null
          ? h.span.children(...linkedText(h, occurrence.location))
          : h.a
              .class("link")
              .attrs({
                href: link,
                target: "_blank",
                rel: "noopener noreferrer",
              })
              .children(link.length > 60 ? `${link.slice(0, 57)}…` : link)
      ),
    calendar !== undefined &&
      fact(
        h,
        CalendarDays,
        h.span.children(
          h.i.class("cal-dot", calendar.color),
          calendar.name,
          occurrence.reminders.length > 0 &&
            h.span
              .class("cal-muted")
              .children(
                ` · ${occurrence.reminders.map(reminderText).join(", ")}`
              )
        )
      ),
    occurrence.booking !== null &&
      fact(
        h,
        Users,
        h.span.children(
          "Booked from your page by ",
          h.b(occurrence.booking.guestName),
          " ",
          h.a
            .class("link")
            .attr("href", `mailto:${occurrence.booking.guestEmail}`)
            .children(occurrence.booking.guestEmail)
        )
      ),
    people.length > 0 &&
      occurrence.booking === null &&
      h.div
        .class("cal-people")
        .children(
          h.div
            .class("cal-people-head")
            .children(
              Icon(h, Users),
              h.b(people.length === 1 ? "1 person" : `${people.length} people`)
            ),
          h.ul.children(
            people.map((person) =>
              h.li
                .key(person.address)
                .children(
                  h.span
                    .class("cal-person")
                    .children(person.name ?? person.address),
                  h.small.children(
                    person.status === "organizer"
                      ? "Organizer"
                      : statusText[person.status]
                  )
                )
            )
          )
        ),
    occurrence.description !== "" &&
      h.p
        .class("cal-description")
        .children(...linkedText(h, occurrence.description)),
    occurrence.status !== "cancelled" &&
      scopesFor(occurrence, "answer").length > 0 &&
      h.div
        .class("cal-rsvp")
        .attrs({ role: "group", "aria-label": "Answer for" })
        .children(
          h.span.children("For"),
          h.div.class("segm").children(
            (
              [
                ["this", "This event"],
                ["all", "Every event"],
              ] as const
            ).map(([value, label]) =>
              h.button
                .key(value)
                .attrs({
                  type: "button",
                  "aria-pressed": answerFor === value ? "true" : "false",
                })
                .disabled(answering !== null)
                .on("click", EventDetailsMessage.PickedAnswerFor({ value }))
                .children(label)
            )
          )
        ),
    invited &&
      occurrence.status !== "cancelled" &&
      h.div
        .class("cal-rsvp")
        .attrs({ role: "group", "aria-label": "Going?" })
        .children(
          h.span.children("Going?"),
          h.div.class("segm").children(
            answers.map(([answer, label]) =>
              h.button
                .key(answer)
                .attrs({
                  type: "button",
                  "aria-pressed":
                    occurrence.answer === answer ? "true" : "false",
                })
                .disabled(answering !== null)
                .on("click", EventDetailsMessage.ClickedAnswer({ answer }))
                .children(answering === answer ? "…" : label)
            )
          )
        ),
    h.footer.children(
      h.button
        .class(gone ? "btn btn-primary" : "btn btn-quiet cal-delete")
        .attr("type", "button")
        .on("click", EventDetailsMessage.ClickedDelete())
        .children(invited ? "Remove" : "Delete"),
      !gone &&
        h.button
          .class("btn btn-primary")
          .attr("type", "button")
          .on("click", EventDetailsMessage.ClickedEdit())
          .children("Edit")
    )
  );
}

function fact(
  h: Html.H<typeof EventDetailsMessage.Type>,
  icon: Parameters<typeof Icon>[1],
  content: View.Content<typeof EventDetailsMessage.Type> | string
) {
  return h.div.class("cal-fact").children(Icon(h, icon), content);
}

export const EventDetails = EventDetailsNoDeps.pipe(
  Component.provide(
    AnswerEvent.layer.pipe(Layer.provideMerge(CalendarClient.layer))
  )
);

const DeleteMessage = UiSchema.TaggedEnum({
  PickedScope: { value: Schema.String },
  ToggledNotify: { checked: Schema.Boolean },
  Submitted: {},
  Cancelled: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const DeleteEventEvents = UiSchema.TaggedEnum({
  Deleted: { message: Schema.String },
  RequestedClose: {},
});

/**
 * Asks before an event goes: which occurrences of a series, and whether
 * guests hear of it. Someone else's invitation is removed, which declines it.
 */
export const DeleteEventDialogNoDeps = Html.component({
  name: "DeleteEventDialog",
  props: Schema.Struct({
    open: Schema.Boolean,
    occurrence: Occurrence,
    now: Schema.Number,
  }),
  model: Schema.Struct({
    scope: Schema.Literals(["this", "following", "all"]),
    notify: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: DeleteMessage,
  events: DeleteEventEvents,
  restore: false,
}).make({
  init: ({ props }) => ({
    scope: props.occurrence.occurrence === null ? "all" : "this",
    notify: true,
    busy: false,
    error: null,
  }),
  update: {
    PickedScope: ($, { value }) =>
      value === "this" || value === "following" || value === "all"
        ? $.evolve({ scope: value })
        : $.model,
    ToggledNotify: ($, { checked }) => $.evolve({ notify: checked }),
    Cancelled: ($) =>
      $.model.busy ? $.model : $.emit(DeleteEventEvents.RequestedClose()),
    Submitted: ($) => {
      if ($.model.busy) return $.model;
      const { occurrence } = $.props;
      const series = scopesFor(occurrence, "remove").length > 0;

      return $.evolve({ busy: true, error: null }).run(
        DeleteEvent.make({
          params: { id: occurrence.eventId },
          query: {
            scope: series ? $.model.scope : "all",
            occurrence: occurrence.occurrence ?? undefined,
            notify: $.model.notify ? "true" : "false",
          },
        }).pipe(
          Command.match({
            onSuccess: () => DeleteMessage.Succeeded(),
            onFailure: (error) =>
              DeleteMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    Succeeded: ($) =>
      $.evolve({ busy: false }).emit(
        DeleteEventEvents.Deleted({
          message:
            $.props.occurrence.answer === null
              ? "Event deleted"
              : "Event removed",
        })
      ),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const { occurrence } = h.props;
    const invited = occurrence.answer !== null;
    const series = scopesFor(occurrence, "remove").length > 0;
    const scope = series ? model.scope : "all";

    const { hears, until } =
      scope === "this" ? occurrence.removal.this : occurrence.removal.all;

    // Ended at an occurrence, a series is changed for its guests, not off.
    const over =
      scope !== "following" && until !== null && until <= h.props.now;

    const told = over ? null : hears;

    // Deleting all of a booked event cancels the booking, which always tells its guest.
    const booked = occurrence.booking !== null && scope === "all";

    return FormDialog(h, {
      key: "delete-event",
      open: h.props.open,
      title: invited
        ? `Remove “${occurrence.title}”?`
        : `Delete “${occurrence.title}”?`,
      detail: invited
        ? told === "organizer"
          ? "It leaves your calendar, and the organizer hears you're not going."
          : "It leaves your calendar."
        : booked && !over
          ? `${occurrence.booking?.guestName ?? "The guest"}'s booking is cancelled${told === "guests" ? ", and they get an email about it" : ". They aren't emailed: your booking page sends no email"}.`
          : "It can't be brought back.",
      submit: model.busy
        ? "Deleting…"
        : invited
          ? "Remove event"
          : "Delete event",
      danger: true,
      busy: model.busy,
      error: model.error,
      onSubmit: DeleteMessage.Submitted(),
      onCancel: DeleteMessage.Cancelled(),
      fields: h.div.class("fields").children(
        series &&
          h.div.class("f").children(
            h.label
              .class("l")
              .attr("for", h.id("scope"))
              .children("Which events"),
            SelectField(h, {
              key: "scope",
              id: h.id("scope"),
              labelled: true,
              label: "Which events",
              value: model.scope,
              options: scopeOptions(occurrence, "remove"),
              onPick: (value) => DeleteMessage.PickedScope({ value }),
            })
          ),
        told === "guests" &&
          !booked &&
          Switch(h, {
            props: { checked: model.notify, disabled: model.busy },
            onToggle: ({ checked }) => DeleteMessage.ToggledNotify({ checked }),
            view: (parts) =>
              h.label
                .class("cal-toggle")
                .children(
                  parts
                    .root(
                      h.button
                        .class("switch switch-sm")
                        .attr(
                          "aria-label",
                          "Email the guests that it's cancelled"
                        )
                    )
                    .children(parts.thumb(h.span.class("thumb"))),
                  h.span("Email the guests that it's cancelled")
                ),
          })
      ),
    });
  },
});

export const DeleteEventDialog = DeleteEventDialogNoDeps.pipe(
  Component.provide(
    DeleteEvent.layer.pipe(Layer.provideMerge(CalendarClient.layer))
  )
);
