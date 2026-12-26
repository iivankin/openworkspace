import { addToast, AppRoute, Icon, keepLoaded } from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Plane } from "lucide";

import { MailClient } from "../mail/api.ts";
import { failureText, GetAutoReply, TurnOffAutoReply } from "./queries.ts";

import "../styles/mail-settings.css";

export const AutoReplyBannerMessage = UiSchema.TaggedEnum({
  ClickedTurnOff: {},
  SucceededTurnOffAutoReply: {},
  FailedTurnOffAutoReply: { message: Schema.String },
});

/**
 * Shown above the list while one of your own mailboxes answers mail
 * automatically, with a quick way out. Render it for personal mailboxes
 * only: `MailScreen` puts it under the folder strip.
 */
export const AutoReplyBannerNoDeps = Html.component({
  name: "AutoReplyBanner",
  props: Schema.Struct({ mailboxId: Schema.String, address: Schema.String }),
  model: Schema.Null,
  message: AutoReplyBannerMessage,
  queries: {
    state: {
      query: GetAutoReply,
      args: ({ props }) => ({ params: { id: props.mailboxId } }),
    },
  },
}).make({
  init: () => null,
  update: {
    ClickedTurnOff: ($) =>
      $.run(
        TurnOffAutoReply.make({
          params: { id: $.props.mailboxId },
          payload: { enabled: false },
        }).pipe(
          Command.match({
            onSuccess: () => AutoReplyBannerMessage.SucceededTurnOffAutoReply(),
            onFailure: (error) =>
              AutoReplyBannerMessage.FailedTurnOffAutoReply({
                message: failureText(error),
              }),
          })
        )
      ),
    SucceededTurnOffAutoReply: ($) =>
      $.send(
        ToastProvider,
        addToast("auto-reply-banner", "Auto-reply turned off")
      ),
    FailedTurnOffAutoReply: ($, { message }) =>
      $.send(ToastProvider, addToast("auto-reply-banner", message, "error")),
  },
  view: (h) => {
    const state = keepLoaded(h.queries.state);

    if (!AsyncResult.isSuccess(state) || state.value.status !== "active") {
      return h.div.attr("hidden", "");
    }

    const busy = h.isRunning(TurnOffAutoReply);

    return h.div
      .class("auto-reply-banner")
      .attr("role", "status")
      .children(
        Icon(h, Plane),
        h.span.class("grow").children(
          `Automatic replies are on for ${h.props.address}. `,
          h.a
            .class("inline-link")
            .attr(
              "href",
              AppRoute.Settings.href({ params: { section: "auto-reply" } })
            )
            .children("Edit")
        ),
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .disabled(busy)
          .on("click", AutoReplyBannerMessage.ClickedTurnOff())
          .children(busy ? "Turning off…" : "Turn off")
      );
  },
});

export const AutoReplyBanner = AutoReplyBannerNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetAutoReply.layer, TurnOffAutoReply.layer).pipe(
      Layer.provide(MailClient.layer)
    )
  )
);
