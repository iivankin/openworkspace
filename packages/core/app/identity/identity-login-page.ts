import type { Bootstrap } from "@open-workspace/core/shared/api";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KeyRound } from "lucide";

import {
  AccessAlert,
  AccessCard,
  AccessHeading,
  AccessLoading,
  AccessUnavailable,
  accessFailure,
  DemoOption,
} from "../access/access-card.ts";
import { Icon } from "../components/icon.ts";
import { OpenAddress } from "../services/browser.ts";
import { CoreClient } from "../services/core-client.ts";
import {
  AppEntry,
  GetBootstrap,
  SessionTag,
} from "../session/get-bootstrap.ts";
import { Passkeys } from "../session/passkeys.ts";
import { DEVICE_BINDING_REQUIRED } from "../session/sign-in-page.ts";
import { GetOidcLogin, GetSamlLogin } from "./identity-queries.ts";

const Protocol = Schema.Literals(["oidc", "saml"]);

/** The demo account the local stack seeds (auth/mock.ts). */
const DEMO_USER_ID = "usr_demo_admin";

export const IdentityLoginMessage = UiSchema.TaggedEnum({
  ClickedConfirm: {},
  ClickedDemo: {},
  SucceededConfirmIdentity: { redirectTo: Schema.String },
  FailedConfirmIdentity: { message: Schema.String },
  ChangedDeviceBinding: {
    binding: Schema.NullOr(Schema.Literals(["pending", "required"])),
  },
});

/**
 * Proves who the person is for the app's sign-in request: passkey (or the
 * local demo), resuming the OIDC or SAML request, which answers where the
 * app continues. The session refreshes; the message waits for that refetch,
 * so the page sees whether the browser still has to bind the session.
 */
export class ConfirmIdentity extends Command.Service<ConfirmIdentity>()(
  "identity/ConfirmIdentity",
  {
    args: {
      protocol: Protocol,
      requestId: Schema.String,
      demo: Schema.Boolean,
    },
    success: IdentityLoginMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;
      const passkeys = yield* Passkeys;

      return ({ protocol, requestId, demo }) => {
        const request =
          protocol === "oidc"
            ? { oidcRequestId: requestId }
            : { samlRequestId: requestId };

        return (
          demo
            ? client.auth.mockLogin({
                payload: { userId: DEMO_USER_ID, ...request },
              })
            : Effect.gen(function* () {
                const begin = yield* client.auth.loginOptions({
                  query: request,
                });

                const response = yield* passkeys.authenticate(begin);

                return yield* client.auth.loginVerify({
                  payload: { challengeId: begin.challengeId, response },
                });
              })
        ).pipe(
          Effect.match({
            onSuccess: ({ redirectTo }) =>
              redirectTo === null
                ? IdentityLoginMessage.FailedConfirmIdentity({
                    message:
                      "The app's sign-in didn't continue. Go back to the app and sign in again.",
                  })
                : IdentityLoginMessage.SucceededConfirmIdentity({ redirectTo }),
            onFailure: (error) =>
              IdentityLoginMessage.FailedConfirmIdentity({
                message: accessFailure(error),
              }),
          })
        );
      };
    })
  );
}

const bindingOf = (result: AsyncResult.AsyncResult<Bootstrap, unknown>) =>
  AsyncResult.isSuccess(result) ? result.value.deviceBinding : null;

export const IdentityLoginPageNoDeps = Html.component({
  name: "IdentityLoginPage",
  props: Schema.Struct({
    protocol: Protocol,
    requestId: Schema.String,
    logoUrl: Schema.NullOr(Schema.String),
    /** The address the app opened at: App's session check, watched here too. */
    entry: AppEntry,
  }),
  model: Schema.Struct({
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** Where the app continues, held while the browser binds the new session to the device. */
    continueTo: Schema.NullOr(Schema.String),
  }),
  message: IdentityLoginMessage,
  queries: {
    oidc: {
      query: GetOidcLogin,
      args: ({ props }) =>
        props.protocol === "oidc"
          ? { params: { id: props.requestId } }
          : undefined,
    },
    saml: {
      query: GetSamlLogin,
      args: ({ props }) =>
        props.protocol === "saml"
          ? { params: { id: props.requestId } }
          : undefined,
    },
    // The entry App watches: whether the demo is allowed, and the new session's device binding
    // (polled every second while pending, GetBootstrap's refetchInterval).
    bootstrap: {
      query: GetBootstrap,
      args: ({ props }) => ({ query: props.entry }),
      onChange: (result) =>
        IdentityLoginMessage.ChangedDeviceBinding({
          binding: bindingOf(result),
        }),
    },
  },
  restore: false,
}).make({
  init: () => ({ submitting: false, error: null, continueTo: null }),
  update: ($, message) => {
    // Continues once the session is bound (or binding isn't asked for); stops when it won't be.
    const proceed = (
      continueTo: string,
      binding: "pending" | "required" | null
    ) =>
      binding === "pending"
        ? $.evolve({ continueTo })
        : binding === "required"
          ? $.evolve({
              submitting: false,
              continueTo: null,
              error: DEVICE_BINDING_REQUIRED,
            })
          : $.evolve({ continueTo: null }).run(
              OpenAddress.make({ url: continueTo })
            );

    const confirm = (demo: boolean) =>
      $.model.submitting
        ? $.model
        : $.evolve({ submitting: true, error: null }).run(
            Command.afterRefetch(
              ConfirmIdentity.make({
                protocol: $.props.protocol,
                requestId: $.props.requestId,
                demo,
              }),
              "5 seconds"
            )
          );

    return IdentityLoginMessage.match(message, {
      ClickedConfirm: () => confirm(false),
      ClickedDemo: () => confirm(true),
      SucceededConfirmIdentity: ({ redirectTo }) =>
        proceed(redirectTo, bindingOf($.queries.bootstrap)),
      FailedConfirmIdentity: ({ message: failure }) =>
        $.evolve({ submitting: false, error: failure }),
      ChangedDeviceBinding: ({ binding }) =>
        $.model.continueTo === null
          ? $.model
          : proceed($.model.continueTo, binding),
    });
  },
  head: () => [Head.title("Continue to the app")],
  view: (h, model) => {
    const demo =
      AsyncResult.isSuccess(h.queries.bootstrap) &&
      h.queries.bootstrap.value.mockAuthEnabled;

    const signedIn =
      AsyncResult.isSuccess(h.queries.bootstrap) &&
      h.queries.bootstrap.value.user !== null;

    // undefined while it loads, null when the request can't be resumed.
    const named = <A>(
      result: AsyncResult.AsyncResult<A, unknown>,
      name: (value: A) => string
    ) =>
      AsyncResult.isSuccess(result)
        ? name(result.value)
        : AsyncResult.isFailure(result)
          ? null
          : undefined;

    const appName =
      h.props.protocol === "oidc"
        ? named(h.queries.oidc, (value) => value.transaction.clientName)
        : named(h.queries.saml, (value) => value.transaction.applicationName);

    const body =
      appName === undefined
        ? [AccessLoading(h)]
        : appName === null
          ? AccessUnavailable(h, {
              title: "Sign-in request expired",
              detail:
                "This sign-in request expired or was opened in another browser. Go back to the app and sign in again.",
              action: "Go to OpenWorkspace",
            })
          : [
              AccessHeading(
                h,
                `Continue to ${appName}`,
                h.props.protocol === "oidc" && signedIn
                  ? "Confirm it's you with your passkey. Your current session here stays until the passkey checks out."
                  : "Confirm it's you with your passkey to continue."
              ),
              h.div.class("access-stack").children(
                h.button
                  .class("btn btn-primary btn-wide")
                  .disabled(model.submitting)
                  .on("click", IdentityLoginMessage.ClickedConfirm())
                  .children(
                    Icon(h, KeyRound),
                    model.submitting
                      ? "Waiting for your passkey…"
                      : "Confirm with passkey"
                  ),
                demo &&
                  DemoOption(
                    h,
                    h.button
                      .class("btn btn-quiet btn-wide")
                      .disabled(model.submitting)
                      .on("click", IdentityLoginMessage.ClickedDemo())
                      .children("Continue as the demo administrator")
                  ),
                model.error !== null && AccessAlert(h, model.error)
              ),
            ];

    return AccessCard(h, { logoUrl: h.props.logoUrl, body });
  },
});

export const IdentityLoginPage = IdentityLoginPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetOidcLogin.layer,
      GetSamlLogin.layer,
      GetBootstrap.layer,
      ConfirmIdentity.layer
    ).pipe(
      Layer.provide([CoreClient.layer, Passkeys.layerBrowser]),
      Layer.merge(OpenAddress.layer)
    )
  )
);
