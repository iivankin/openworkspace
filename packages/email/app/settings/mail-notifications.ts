import {
  addToast,
  Group,
  Icon,
  keepLoaded,
  LoadFailed,
  LoadingRows,
  RefetchQuery,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Mail } from "lucide";

import { MailClient } from "../mail/api.ts";
import { SwitchRow } from "./fields.ts";
import {
  failureText,
  GetNotificationPreferences,
  SetNotificationPreference,
} from "./queries.ts";

import "../styles/mail-settings.css";

export const MailNotificationsMessage = UiSchema.TaggedEnum({
  ToggledMailbox: { mailboxId: Schema.String, enabled: Schema.Boolean },
  ClickedRetry: {},
  SucceededSetPreference: {},
  FailedSetPreference: { message: Schema.String },
});

const RetryPreferences = RefetchQuery(
  "mail-settings/RetryPreferences",
  GetNotificationPreferences
);

/** Mail's block on Settings → Notifications: which mailboxes notify the person. */
export const MailNotificationsNoDeps = Html.component({
  name: "MailNotifications",
  model: Schema.Null,
  message: MailNotificationsMessage,
  queries: {
    preferences: { query: GetNotificationPreferences, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: {
    ToggledMailbox: ($, { mailboxId, enabled }) =>
      $.run(
        SetNotificationPreference.make({
          params: { mailboxId },
          payload: { enabled },
        }).pipe(
          Command.match({
            onSuccess: () => MailNotificationsMessage.SucceededSetPreference(),
            onFailure: (error) =>
              MailNotificationsMessage.FailedSetPreference({
                message: failureText(error),
              }),
          })
        )
      ),
    ClickedRetry: ($) => $.run(RetryPreferences.make()),
    SucceededSetPreference: ($) => $.model,
    FailedSetPreference: ($, { message }) =>
      $.send(ToastProvider, addToast("mail-notifications", message, "error")),
  },
  view: (h) =>
    h.div.class("mail-notifications").children(
      h.h2.class("subhead").children("Mail notifications"),
      h.p
        .class("sub-lede")
        .children("Which of your mailboxes alert you to new mail."),
      AsyncResult.match(keepLoaded(h.queries.preferences), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          h.div.children(
            LoadFailed(h, "mailbox preferences"),
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .on("click", MailNotificationsMessage.ClickedRetry())
              .children("Retry")
          ),
        onSuccess: ({ value }) =>
          value.preferences.length === 0
            ? h.p
                .class("hint")
                .children("No mailboxes are available for notifications.")
            : Group(h)
                .class("checks")
                .attr("aria-label", "Mailboxes that notify you")
                .children(
                  value.preferences.map((preference) =>
                    h.div
                      .key(preference.mailboxId)
                      .class("mail-switch")
                      .children(
                        h.span.class("ic2").children(Icon(h, Mail)),
                        SwitchRow(h, {
                          id: `notify-${preference.mailboxId}`,
                          label: preference.displayName,
                          detail: preference.address,
                          checked: preference.enabled,
                          disabled: h.isRunning(SetNotificationPreference),
                          onToggle: (enabled) =>
                            MailNotificationsMessage.ToggledMailbox({
                              mailboxId: preference.mailboxId,
                              enabled,
                            }),
                        })
                      )
                  )
                ),
      }),
      h.p
        .class("hint")
        .children(
          "You won't be notified about a mailbox while it's open in a tab."
        )
    ),
});

export const MailNotifications = MailNotificationsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetNotificationPreferences.layer,
      SetNotificationPreference.layer
    ).pipe(Layer.provide(MailClient.layer))
  )
);
