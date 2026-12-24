import { Icon, linkedText } from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AlertTriangle, CalendarDays, MapPin, Repeat, Users } from "lucide";

import type { Invitation } from "../shared/api";
import { CALENDAR_PATH } from "../shared/module";
import {
  AnswerInvitation,
  CalendarClient,
  failureMessage,
  GetCalendars,
  calendarsArgs,
  GetInvitation,
} from "./api";
import { dayOf, formatTime, isoDay, toWall, whenText } from "./dates";
import { describeRule } from "./repeat";

const replyText = {
  ACCEPTED: "is going",
  TENTATIVE: "might go",
  DECLINED: "isn't going",
  "NEEDS-ACTION": "hasn't answered",
} as const;

const answerButtons = [
  ["ACCEPTED", "Accept"],
  ["TENTATIVE", "Maybe"],
  ["DECLINED", "Decline"],
] as const;

const InviteCardMessage = UiSchema.TaggedEnum({
  ClickedAnswer: {
    answer: Schema.Literals(["ACCEPTED", "TENTATIVE", "DECLINED"]),
  },
  SucceededAnswer: {},
  FailedAnswer: { message: Schema.String },
});

type Msg = typeof InviteCardMessage.Type;

const monthFormat = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  month: "short",
});

/**
 * Above a message with an invitation (`email.messageCards`, text/calendar):
 * what it is and when, what it clashes with, and Accept, Maybe or Decline,
 * which put it on the calendar and answer the organizer. A reply or a
 * cancellation says what it did, or why it wasn't applied.
 */
export const InviteCardNoDeps = Html.component({
  name: "InviteCard",
  props: Schema.Struct({ mailboxId: Schema.String, messageId: Schema.String }),
  model: Schema.Struct({
    answering: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: InviteCardMessage,
  queries: {
    invitation: {
      query: GetInvitation,
      args: ({ props }) => ({
        query: { mailboxId: props.mailboxId, messageId: props.messageId },
      }),
    },
    calendars: { query: GetCalendars, args: () => calendarsArgs },
  },
  restore: false,
}).make({
  init: () => ({ answering: null, error: null }),
  update: {
    ClickedAnswer: ($, { answer }) =>
      $.model.answering === null
        ? $.evolve({ answering: answer, error: null }).run(
            AnswerInvitation.make({
              payload: {
                mailboxId: $.props.mailboxId,
                messageId: $.props.messageId,
                answer,
              },
            }).pipe(
              Command.match({
                onSuccess: () => InviteCardMessage.SucceededAnswer(),
                onFailure: (error) =>
                  InviteCardMessage.FailedAnswer({
                    message: failureMessage(error),
                  }),
              })
            )
          )
        : $.model,
    SucceededAnswer: ($) => $.evolve({ answering: null }),
    FailedAnswer: ($, { message }) =>
      $.evolve({ answering: null, error: message }),
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.invitation, {
      // Nothing until it's known: most messages' cards are quick, and a
      // placeholder that turns into nothing would make the message jump.
      onInitial: () => h.span.attr("hidden", ""),
      onFailure: () =>
        h.div
          .class("cal-invite cal-invite-quiet")
          .children(
            Icon(h, CalendarDays),
            h.span("The invitation in this message couldn't be read.")
          ),
      onSuccess: ({ value }) => {
        const timeZone = AsyncResult.isSuccess(h.queries.calendars)
          ? h.queries.calendars.value.preferences.timeZone
          : Intl.DateTimeFormat().resolvedOptions().timeZone;

        return value.invitation === null
          ? h.span.attr("hidden", "")
          : card(h, value.invitation, timeZone, model);
      },
    }),
});

function card(
  h: Html.H<Msg>,
  invitation: Invitation,
  timeZone: string,
  model: { readonly answering: string | null; readonly error: string | null }
) {
  const wall = invitation.allDay
    ? { start: invitation.start, end: invitation.end }
    : {
        start: toWall(invitation.start, timeZone),
        end: toWall(invitation.end, timeZone),
      };

  const reply = invitation.method === "REPLY";

  const from =
    invitation.organizer?.name ?? invitation.organizer?.address ?? null;

  const replier = invitation.attendees[0];
  const others = invitation.attendees.length;

  const href =
    invitation.eventId === null
      ? null
      : `${CALENDAR_PATH}?view=week&date=${isoDay(dayOf(wall.start))}`;

  return h.div
    .class(
      "cal-invite",
      invitation.state === "cancelled" && "cal-invite-cancelled"
    )
    .attr("aria-label", reply ? "Reply to an invitation" : "Invitation")
    .children(
      h.div
        .class("cal-invite-date")
        .attr("aria-hidden", "true")
        .children(
          h.small(monthFormat.format(wall.start)),
          h.b(String(new Date(wall.start).getUTCDate()))
        ),
      h.div.class("cal-invite-body").children(
        h.b.class("cal-invite-title").children(invitation.title),
        h.span.children(
          whenText(wall, invitation.allDay),
          !invitation.allDay &&
            timeZone !== invitation.timeZone &&
            invitation.timeZone !== "UTC"
            ? h.small
                .class("cal-muted")
                .children(` (your time; ${invitation.timeZone})`)
            : null
        ),
        invitation.rrule !== null &&
          h.span
            .class("cal-invite-line")
            .children(
              Icon(h, Repeat),
              describeRule({ ...invitation, rrule: invitation.rrule })
            ),
        invitation.location !== "" &&
          h.span
            .class("cal-invite-line")
            .children(
              Icon(h, MapPin),
              h.span.children(...linkedText(h, invitation.location))
            ),
        h.span
          .class("cal-invite-line")
          .children(
            Icon(h, Users),
            reply
              ? `${replier?.name ?? replier?.address ?? "A guest"} ${replyText[invitation.answer ?? "NEEDS-ACTION"]}`
              : from === null
                ? `${others} ${others === 1 ? "guest" : "guests"}`
                : `From ${from}${others > 1 ? `, with ${others - 1} ${others === 2 ? "other" : "others"}` : ""}`
          ),
        invitation.conflicts.length > 0 &&
          h.span.class("cal-invite-line cal-invite-warn").children(
            Icon(h, AlertTriangle),
            `At the same time as ${invitation.conflicts
              .slice(0, 2)
              .map(
                (item) =>
                  `${item.title} (${formatTime(toWall(item.start, timeZone))})`
              )
              .join(
                " and "
              )}${invitation.conflicts.length > 2 ? ` and ${invitation.conflicts.length - 2} more` : ""}`
          ),
        notice(h, invitation),
        model.error !== null &&
          h.span
            .class("cal-invite-error")
            .attr("role", "alert")
            .children(model.error),
        h.div.class("cal-invite-actions").children(
          invitation.canAnswer &&
            h.div
              .class("segm cal-invite-answers")
              .attrs({ role: "group", "aria-label": "Your answer" })
              .children(
                answerButtons.map(([answer, label]) =>
                  h.button
                    .key(answer)
                    .attrs({
                      type: "button",
                      "aria-pressed":
                        invitation.answer === answer ? "true" : "false",
                    })
                    .disabled(model.answering !== null)
                    .on("click", InviteCardMessage.ClickedAnswer({ answer }))
                    .children(model.answering === answer ? "Sending…" : label)
                )
              ),
          href !== null &&
            h.a.class("link").attr("href", href).children("Open in Calendar")
        )
      )
    );
}

/** What the card says of a message that isn't simply there to answer. */
const notices: Record<
  Invitation["method"],
  Partial<Record<Invitation["state"], string>>
> = {
  REQUEST: {
    cancelled: "The organizer cancelled this event.",
    outdated: "A newer invitation replaced this one. Answer that one instead.",
  },
  CANCEL: {
    cancelled: "The organizer cancelled this event. It's off your calendar.",
    outdated:
      "The organizer cancelled this event, then invited you again. Answer the newer invitation.",
    unverified:
      "Says the event is cancelled, but the sender couldn't be verified as its organizer, so your calendar keeps it.",
  },
  REPLY: {
    outdated:
      "This answer wasn't counted: it's to an older version of the event, or from someone who isn't a guest of it.",
    unverified:
      "This answer wasn't counted: the sender couldn't be verified as the guest.",
  },
};

function notice(h: Html.H<Msg>, { method, state }: Invitation) {
  const text = notices[method][state];

  return text === undefined
    ? null
    : h.span.class("cal-invite-note").children(text);
}

export const InviteCard = InviteCardNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetInvitation.layer,
      GetCalendars.layer,
      AnswerInvitation.layer
    ).pipe(Layer.provideMerge(CalendarClient.layer))
  )
);
