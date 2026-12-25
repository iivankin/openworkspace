/**
 * A forward's destinations on its address, each Confirmed or Waiting for
 * confirmation: Cloudflare forwards to one only after it followed the link
 * in Cloudflare's email. Saving the address adds new ones; one Email Routing
 * still lacks (adding it failed) can be added again here
 * (worker/mail/forward-destinations.ts).
 */
import {
  addToast,
  Chip,
  Group,
  keepLoaded,
  FailedLoad,
  LoadingRows,
  Row,
} from "@open-workspace/core/ui";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { MailClient } from "../mail/api.ts";
import {
  AddForwardDestinations,
  failureText,
  GetForwardDestinations,
} from "../settings/queries.ts";

const DestinationsFailed = FailedLoad(
  "mail/DestinationsFailed",
  GetForwardDestinations
);

export const ForwardStatusMessage = UiSchema.TaggedEnum({
  ClickedAddAgain: {},
  SucceededAddForwardDestinations: {},
  FailedAddForwardDestinations: { message: Schema.String },
});

export const ForwardStatusNoDeps = Html.component({
  name: "ForwardStatus",
  props: Schema.Struct({ mailboxId: Schema.String }),
  model: Schema.Null,
  message: ForwardStatusMessage,
  queries: {
    saved: {
      query: GetForwardDestinations,
      args: ({ props }) => ({ params: { mailboxId: props.mailboxId } }),
    },
  },
}).make({
  init: () => null,
  update: {
    ClickedAddAgain: ($) =>
      $.run(
        AddForwardDestinations.make({
          params: { mailboxId: $.props.mailboxId },
        }).pipe(
          Command.match({
            onSuccess: () =>
              ForwardStatusMessage.SucceededAddForwardDestinations(),
            onFailure: (error) =>
              ForwardStatusMessage.FailedAddForwardDestinations({
                message: failureText(error),
              }),
          })
        )
      ),
    SucceededAddForwardDestinations: ($) =>
      $.send(
        ToastProvider,
        addToast(
          "forward-destinations",
          "Cloudflare is sending the confirmation emails"
        )
      ),
    FailedAddForwardDestinations: ($, { message }) =>
      $.send(ToastProvider, addToast("forward-destinations", message, "error")),
  },
  view: (h) =>
    h.div.class("forward-status").children(
      h.h3.class("forward-head").children("Forward destinations"),
      AsyncResult.match(keepLoaded(h.queries.saved), {
        onInitial: () => LoadingRows(h, 1),
        onFailure: (failure) =>
          DestinationsFailed(h, {
            key: "failed",
            props: {
              what: "the destinations' state",
              message: `Couldn't check these with Cloudflare: ${Option.match(
                AsyncResult.error(failure),
                { onNone: () => "try again later.", onSome: failureText }
              )}`,
            },
          }),
        onSuccess: ({ value }) => {
          const missing = value.destinations.some(
            (destination) => destination.status === "missing"
          );

          const busy = h.isRunning(AddForwardDestinations);

          return h.div.children(
            Group(h)
              .attr("aria-label", "Forward destinations")
              .children(
                value.destinations.map((destination) =>
                  Row(h, {
                    key: destination.email,
                    title: destination.email,
                    trail:
                      destination.status === "confirmed"
                        ? Chip(h, "Confirmed", "ok")
                        : destination.status === "waiting"
                          ? Chip(h, "Waiting for confirmation", "warn")
                          : destination.status === "missing"
                            ? Chip(h, "Not added to Cloudflare", "warn")
                            : null,
                  })
                )
              ),
            value.connected
              ? missing
                ? h.div
                    .class("banner banner-warn")
                    .attr("role", "status")
                    .children(
                      h.div.children(
                        h.b("Cloudflare didn't add a destination"),
                        h.small("So it got no confirmation email.")
                      ),
                      h.button
                        .class("btn btn-quiet btn-sm")
                        .attr("type", "button")
                        .disabled(busy)
                        .on("click", ForwardStatusMessage.ClickedAddAgain())
                        .children(busy ? "Adding…" : "Try again")
                    )
                : h.p
                    .class("hint")
                    .children(
                      "Mail goes only to confirmed destinations. Each new one gets an email from Cloudflare with a link to confirm it."
                    )
              : h.p
                  .class("hint")
                  .children(
                    "Email Routing isn't connected here (local development), so confirmations can't be checked and nothing is forwarded."
                  )
          );
        },
      })
    ),
});

export const ForwardStatus = ForwardStatusNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetForwardDestinations.layer,
      AddForwardDestinations.layer
    ).pipe(Layer.provide(MailClient.layer))
  )
);
