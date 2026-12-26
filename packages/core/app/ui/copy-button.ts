import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Check, Copy } from "lucide";

import { Icon } from "../components/icon.ts";
import { Clipboard } from "../services/browser.ts";

export const CopyButtonMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  SucceededCopy: {},
  FailedCopy: {},
  ExpiredFeedback: {},
});

/**
 * Writes text to the clipboard while the click still has user activation.
 * What is copied may be a secret: it stays out of logs.
 */
export class CopyText extends Command.Service<CopyText>()("ui/CopyText", {
  args: { text: Schema.Redacted(Schema.String) },
  success: CopyButtonMessage,
}) {
  static readonly layer = this.toLayer(
    Clipboard.useSync(
      (clipboard) =>
        ({ text }) =>
          clipboard.writeText(Redacted.value(text)).pipe(
            Effect.match({
              onSuccess: () => CopyButtonMessage.SucceededCopy(),
              onFailure: () => CopyButtonMessage.FailedCopy(),
            })
          )
    )
  ).pipe(Layer.provide(Clipboard.layerBrowser));
}

/**
 * "Copy" next to a value people paste elsewhere (an address, a URL, a config
 * snippet). Says "Copied" in green for a moment after it worked.
 */
export const CopyButtonNoDeps = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    text: Schema.String,
    /** What the button copies, for screen readers: "Copy server URL". */
    label: Schema.String,
  }),
  model: Schema.Struct({
    feedback: Schema.Literals(["none", "copied", "failed"]),
    /** Bumped on each copy, so the feedback stays its full time after a second click. */
    copies: Schema.Number,
  }),
  message: CopyButtonMessage,
  restore: false,
}).make({
  init: () => ({ feedback: "none" as const, copies: 0 }),
  update: {
    ClickedCopy: ($) =>
      $.run(CopyText.make({ text: Redacted.make($.props.text) })),
    SucceededCopy: ($) =>
      $.evolve({ feedback: "copied", copies: (n) => n + 1 }),
    FailedCopy: ($) => $.evolve({ feedback: "failed", copies: (n) => n + 1 }),
    ExpiredFeedback: ($) => $.evolve({ feedback: "none" }),
  },
  subscriptions: ({ model }) => [
    model.feedback !== "none" &&
      Subscription.make("copy-feedback", model.copies, () =>
        Stream.fromEffect(
          Effect.as(
            Effect.sleep("1400 millis"),
            CopyButtonMessage.ExpiredFeedback()
          )
        )
      ),
  ],
  view: (h, model) =>
    h.button
      .class(
        "copy",
        model.feedback === "copied" && "done",
        model.feedback === "failed" && "bad"
      )
      .attrs({
        type: "button",
        "aria-label": model.feedback === "none" ? h.props.label : undefined,
      })
      .on("click", CopyButtonMessage.ClickedCopy())
      .children(
        Icon(h, model.feedback === "copied" ? Check : Copy),
        h.span
          .attr("aria-live", "polite")
          .children(
            model.feedback === "copied"
              ? "Copied"
              : model.feedback === "failed"
                ? "Couldn't copy"
                : "Copy"
          )
      ),
});

export const CopyButton = CopyButtonNoDeps.pipe(
  Component.provide(CopyText.layer)
);
