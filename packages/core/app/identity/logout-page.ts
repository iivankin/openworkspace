import { Effect, Layer, Schema } from "effect";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  AccessAlert,
  AccessCard,
  AccessHeading,
  accessFailure,
} from "../access/access-card.ts";
import { clientModules } from "../modules/registry.ts";
import { OpenAddress } from "../services/browser.ts";
import { CoreClient } from "../services/core-client.ts";

const LogoutRequest = Schema.Struct({
  client_id: Schema.optionalKey(Schema.String),
  id_token_hint: Schema.optionalKey(Schema.String),
  post_logout_redirect_uri: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
});

export const LogoutMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  SucceededSignOutForApp: { redirectTo: Schema.String },
  FailedSignOutForApp: { message: Schema.String },
});

/**
 * Ends this session because an app asked (RP-initiated logout): modules
 * clean up first (their failures don't stop it), then the server signs out
 * and answers where the app wants people to land.
 */
export class SignOutForApp extends Command.Service<SignOutForApp>()(
  "identity/SignOutForApp",
  {
    args: { request: LogoutRequest },
    success: LogoutMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;

      return ({ request }) =>
        Effect.forEach(
          clientModules.flatMap((module) =>
            module.beforeSignOut === undefined ? [] : [module.beforeSignOut]
          ),
          (cleanUp) => Effect.tryPromise(cleanUp).pipe(Effect.ignore),
          { concurrency: "unbounded", discard: true }
        ).pipe(
          Effect.andThen(client.identity.logout({ payload: request })),
          Effect.match({
            onSuccess: ({ redirectTo }) =>
              LogoutMessage.SucceededSignOutForApp({ redirectTo }),
            onFailure: (error) =>
              LogoutMessage.FailedSignOutForApp({
                message: accessFailure(error),
              }),
          })
        );
    })
  );
}

export const LogoutPageNoDeps = Html.component({
  name: "LogoutPage",
  props: Schema.Struct({
    request: LogoutRequest,
    logoUrl: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: LogoutMessage,
  restore: false,
}).make({
  init: () => ({ submitting: false, error: null }),
  update: {
    ClickedSignOut: ($) =>
      $.model.submitting
        ? $.model
        : $.evolve({ submitting: true, error: null }).run(
            SignOutForApp.make({ request: $.props.request })
          ),
    // The session ends with the page: the next screen is the app's.
    SucceededSignOutForApp: ($, { redirectTo }) =>
      $.run(OpenAddress.make({ url: redirectTo })),
    FailedSignOutForApp: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
  },
  head: () => [Head.title("Sign out")],
  view: (h, model) =>
    AccessCard(h, {
      logoUrl: h.props.logoUrl,
      body: [
        AccessHeading(
          h,
          "Sign out of OpenWorkspace?",
          "An app asked to end your session here. Sign out only if you just chose to sign out of that app."
        ),
        h.div.class("access-stack").children(
          h.button
            .class("btn btn-primary btn-wide")
            .disabled(model.submitting)
            .on("click", LogoutMessage.ClickedSignOut())
            .children(model.submitting ? "Signing out…" : "Sign out"),
          h.a
            .class("btn btn-quiet btn-wide")
            .attr("href", "/")
            .children("Stay signed in"),
          model.error !== null && AccessAlert(h, model.error)
        ),
      ],
    }),
});

export const LogoutPage = LogoutPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      SignOutForApp.layer.pipe(Layer.provide(CoreClient.layer)),
      OpenAddress.layer
    )
  )
);
