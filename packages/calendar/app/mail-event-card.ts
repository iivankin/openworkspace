import { Icon, linkedText, keepLoaded } from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Check, MapPin } from "lucide";

import type { MailEvent } from "../shared/api";
import { CALENDAR_PATH } from "../shared/module";
import {
  AddMailEvent,
  CalendarClient,
  calendarsArgs,
  failureMessage,
  GetCalendars,
  GetMailEvent,
} from "./api";
import { dayOf, isoDay, setElsewhere, toWall, whenText } from "./dates";
import { zoneText } from "./zones";

const MailEventCardMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  SucceededAdd: {},
  FailedAdd: { message: Schema.String },
});

type Msg = typeof MailEventCardMessage.Type;

const monthFormat = new Intl.DateTimeFormat(dateLocale, {
  timeZone: "UTC",
  month: "short",
});

/**
 * Above a plain message that names an appointment (`email.everyMessageCards`, on
 * every message): what and when, and "Add to calendar", which puts it on
 * the default calendar once. Hidden for messages without one.
 */
export const MailEventCardNoDeps = Html.component({
  name: "MailEventCard",
  props: Schema.Struct({
    mailboxId: Schema.String,
    messageId: Schema.String,
    receivedAt: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    adding: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: MailEventCardMessage,
  queries: {
    found: {
      query: GetMailEvent,
      args: ({ props }) => ({
        query: {
          mailboxId: props.mailboxId,
          messageId: props.messageId,
          zone: calendarsArgs.query.zone,
          receivedAt: props.receivedAt ?? undefined,
        },
      }),
    },
    // Only for a message with an appointment: the person's zone, to show it in.
    calendars: {
      query: GetCalendars,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.found) &&
        queries.found.value.event !== null
          ? calendarsArgs
          : undefined,
    },
  },
  restore: false,
}).make({
  init: () => ({ adding: false, error: null }),
  update: {
    ClickedAdd: ($) =>
      $.model.adding
        ? $.model
        : $.evolve({ adding: true, error: null }).run(
            AddMailEvent.make({
              payload: {
                mailboxId: $.props.mailboxId,
                messageId: $.props.messageId,
              },
            }).pipe(
              Command.match({
                onSuccess: () => MailEventCardMessage.SucceededAdd(),
                onFailure: (error) =>
                  MailEventCardMessage.FailedAdd({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    SucceededAdd: ($) => $.evolve({ adding: false }),
    FailedAdd: ($, { message }) => $.evolve({ adding: false, error: message }),
  },
  view: (h, model) =>
    AsyncResult.match(keepLoaded(h.queries.found), {
      // A suggestion: nothing while it loads, nothing when it fails.
      onInitial: () => h.span.attr("hidden", ""),
      onFailure: () => h.span.attr("hidden", ""),
      onSuccess: ({ value }) => {
        const calendars = keepLoaded(h.queries.calendars);

        const timeZone = AsyncResult.isSuccess(calendars)
          ? calendars.value.preferences.timeZone
          : Intl.DateTimeFormat().resolvedOptions().timeZone;

        return value.event === null
          ? h.span.attr("hidden", "")
          : card(h, value.event, timeZone, model);
      },
    }),
});

function card(
  h: Html.H<Msg>,
  event: MailEvent,
  timeZone: string,
  model: { readonly adding: boolean; readonly error: string | null }
) {
  const wall = event.allDay
    ? { start: event.start, end: event.end }
    : {
        start: toWall(event.start, timeZone),
        end: toWall(event.end, timeZone),
      };

  return h.div
    .class("cal-invite")
    .attr("aria-label", "Appointment in this message")
    .children(
      h.div
        .class("cal-invite-date")
        .attr("aria-hidden", "true")
        .children(
          h.small(monthFormat.format(wall.start)),
          h.b(String(new Date(wall.start).getUTCDate()))
        ),
      h.div.class("cal-invite-body").children(
        h.b.class("cal-invite-title").children(event.title),
        h.span.children(
          whenText(wall, event.allDay),
          setElsewhere(event, timeZone)
            ? h.small
                .class("cal-muted")
                .children(
                  ` (your time; set in ${zoneText(event.timeZone)} time)`
                )
            : null
        ),
        event.location !== "" &&
          h.span
            .class("cal-invite-line")
            .children(
              Icon(h, MapPin),
              h.span.children(...linkedText(h, event.location))
            ),
        model.error !== null &&
          h.span
            .class("cal-invite-error")
            .attr("role", "alert")
            .children(model.error),
        h.div.class("cal-invite-actions").children(
          event.eventId === null
            ? h.button
                .class("btn btn-primary btn-sm")
                .attr("type", "button")
                .disabled(model.adding)
                .on("click", MailEventCardMessage.ClickedAdd())
                .children(model.adding ? "Adding…" : "Add to calendar")
            : [
                h.span
                  .class("cal-invite-line cal-mail-added")
                  .children(Icon(h, Check), "On your calendar"),
                h.a
                  .class("link")
                  .attr(
                    "href",
                    `${CALENDAR_PATH}?view=week&date=${isoDay(dayOf(wall.start))}`
                  )
                  .children("Open in Calendar"),
              ]
        )
      )
    );
}

export const MailEventCard = MailEventCardNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetMailEvent.layer,
      GetCalendars.layer,
      AddMailEvent.layer
    ).pipe(Layer.provideMerge(CalendarClient.layer))
  )
);
