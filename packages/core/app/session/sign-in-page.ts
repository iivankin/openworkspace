import type { ApiFailure } from "@open-workspace/core/shared/api";

import "../styles/access.css";

import { Effect, Layer, Schema } from "effect";
import { HttpClientError } from "effect/http";
import { HttpApiClientError } from "effect/http-api";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KeyRound } from "lucide";

import { Brand } from "../components/brand.ts";
import { Icon } from "../components/icon.ts";
import { OpenAddress } from "../services/browser.ts";
import { CoreClient } from "../services/core-client.ts";
import { SessionTag } from "./get-bootstrap.ts";
import { Passkeys } from "./passkeys.ts";

export const SignInMessage = UiSchema.TaggedEnum({
  ClickedPasskey: {},
  ClickedDemo: {},
  SucceededSignIn: { redirectTo: Schema.NullOr(Schema.String) },
  FailedSignIn: { message: Schema.String },
});

export const DEVICE_BINDING_REQUIRED =
  "This workspace keeps you signed in only where the browser binds the session to the device, such as Chrome on Windows or a Mac. Sign in from one of those.";

/** The demo account the local stack seeds (auth/mock.ts). */
const DEMO_USER_ID = "usr_demo_admin";

/** An error that carries a sentence for the person, such as PasskeyFailed. */
const hasMessage = Schema.is(Schema.Struct({ message: Schema.String }));

export function failureMessage(error: { readonly _tag?: string } | ApiFailure) {
  if ("ok" in error && error.ok === false) return error.error.message;

  // Refused before it was sent: the rule's sentence, without its field's path.
  if (Schema.isSchemaError(error)) {
    return error.message.replace(/\s+at \[[^\n]*$/u, "");
  }

  if (
    error instanceof HttpApiClientError.HttpApiClientError &&
    error.kind === "SchemaError"
  ) {
    return "The workspace doesn't take one of these values. Check them and try again.";
  }

  // A transport or status error's message is for developers ("StatusCodeError (503)");
  // queries and Commands of the API give their own class of it.
  if (
    hasMessage(error) &&
    !HttpClientError.isHttpClientError(error) &&
    !(error instanceof HttpApiClientError.HttpApiClientError)
  ) {
    return error.message;
  }

  return "Couldn't reach the workspace. Check your connection and try again.";
}

/**
 * Signs in: with a passkey (options, the browser's prompt, verify) or, where
 * the workspace allows it, as the demo administrator. Refreshes the session.
 */
export class SignIn extends Command.Service<SignIn>()("session/SignIn", {
  args: { demo: Schema.Boolean },
  success: SignInMessage,
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;
      const passkeys = yield* Passkeys;

      return ({ demo }) =>
        (demo
          ? client.auth.mockLogin({ payload: { userId: DEMO_USER_ID } })
          : Effect.gen(function* () {
              const begin = yield* client.auth.loginOptions({ query: {} });

              const response = yield* passkeys.authenticate(begin);

              return yield* client.auth.loginVerify({
                payload: { challengeId: begin.challengeId, response },
              });
            })
        ).pipe(
          Effect.match({
            onSuccess: ({ redirectTo }) =>
              SignInMessage.SucceededSignIn({ redirectTo }),
            onFailure: (error) =>
              SignInMessage.FailedSignIn({ message: failureMessage(error) }),
          })
        );
    })
  );
}

export const SignInPageNoDeps = Html.component({
  name: "SignInPage",
  props: Schema.Struct({
    workspaceName: Schema.NullOr(Schema.String),
    logoUrl: Schema.NullOr(Schema.String),
    demo: Schema.Boolean,
    /** The workspace keeps only device-bound sessions, and this browser didn't bind one. */
    deviceBindingRequired: Schema.Boolean,
  }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: SignInMessage,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedPasskey: ($) =>
      $.evolve({ error: null }).run(SignIn.make({ demo: false })),
    ClickedDemo: ($) =>
      $.evolve({ error: null }).run(SignIn.make({ demo: true })),
    // Signing in from an app's login page goes back to that app.
    SucceededSignIn: ($, { redirectTo }) =>
      redirectTo === null
        ? $.model
        : $.run(OpenAddress.make({ url: redirectTo })),
    FailedSignIn: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(SignIn);
    const name = h.props.workspaceName ?? "OpenWorkspace";

    return h.main.class("signin").children(
      h.div.class("access-col").children(
        h.section.class("signin-card").children(
          Brand(h, { logoUrl: h.props.logoUrl, size: 56 }),
          h.h1(`Sign in to ${name}`),
          h.p
            .class("lede")
            .children("Use the passkey on this device. There's no password."),
          h.props.deviceBindingRequired &&
            h.p
              .class("form-error")
              .attr("role", "alert")
              .children(DEVICE_BINDING_REQUIRED),
          h.button
            .class("btn btn-primary btn-wide")
            .disabled(busy)
            .on("click", SignInMessage.ClickedPasskey())
            .children(
              Icon(h, KeyRound),
              busy ? "Waiting for your passkey…" : "Continue with passkey"
            ),
          h.props.demo &&
            h.button
              .class("btn btn-quiet btn-wide")
              .disabled(busy)
              .on("click", SignInMessage.ClickedDemo())
              .children("Open the demo as an administrator"),
          model.error !== null &&
            h.p.class("form-error").attr("role", "alert").children(model.error)
        ),
        h.p
          .class("access-foot")
          .children(
            "Lost your passkey? Ask an administrator for a recovery link."
          )
      )
    );
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      SignIn.layer.pipe(
        Layer.provide([CoreClient.layer, Passkeys.layerBrowser])
      ),
      OpenAddress.layer
    )
  )
);
