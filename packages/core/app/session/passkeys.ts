import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { Context, Effect, Layer, Schema } from "effect";

import type { LoginOptions as LoginOptionsSchema } from "../../shared/api/core-api.ts";
import type { RegistrationOptions as RegistrationOptionsSchema } from "../../shared/api/groups/access.ts";

/** What the sign-in options endpoints answer. */
type LoginOptions = typeof LoginOptionsSchema.Type;

/** What the passkey registration options endpoints answer. */
type RegistrationOptions = typeof RegistrationOptionsSchema.Type;

/** A passkey prompt that ended without a credential, in words a person can act on. */
export class PasskeyFailed extends Schema.TaggedError<PasskeyFailed>()(
  "PasskeyFailed",
  {
    message: Schema.String,
  }
) {}

function readable(cause: unknown) {
  const name = cause instanceof Error ? cause.name : "";

  if (name === "NotAllowedError" || name === "AbortError") {
    return "The passkey prompt was closed. Try again when you're ready.";
  }

  if (name === "InvalidStateError") {
    return "This device already has a passkey for this workspace.";
  }

  if (name === "NotSupportedError") {
    return "This browser or device can't create passkeys. Try another browser, or use your phone.";
  }

  if (name === "SecurityError") {
    return "Passkeys need this workspace's own address over HTTPS.";
  }

  return cause instanceof Error && cause.message
    ? cause.message
    : "The passkey didn't work. Try again.";
}

/**
 * The browser's WebAuthn prompts, given what an options endpoint answered.
 * The `@simplewebauthn/browser` code loads only when first needed.
 */
export class Passkeys extends Context.Service<
  Passkeys,
  {
    readonly authenticate: (
      begin: LoginOptions
    ) => Effect.Effect<AuthenticationResponseJSON, PasskeyFailed>;
    readonly register: (
      begin: RegistrationOptions
    ) => Effect.Effect<RegistrationResponseJSON, PasskeyFailed>;
  }
>()("session/Passkeys") {
  static readonly layerBrowser = Layer.succeed(Passkeys)({
    authenticate: ({ options }) =>
      Effect.tryPromise({
        try: async () => {
          const { startAuthentication } =
            await import("@simplewebauthn/browser");

          // SAFETY: the options endpoints answer @simplewebauthn/server's options
          // JSON, which the API passes through undecoded; this is where it's narrowed.
          const optionsJSON = options as PublicKeyCredentialRequestOptionsJSON;

          return startAuthentication({ optionsJSON });
        },
        catch: (error) => new PasskeyFailed({ message: readable(error) }),
      }),
    register: ({ options }) =>
      Effect.tryPromise({
        try: async () => {
          const { startRegistration } = await import("@simplewebauthn/browser");

          // SAFETY: as for `authenticate`.
          const optionsJSON = options as PublicKeyCredentialCreationOptionsJSON;

          return startRegistration({ optionsJSON });
        },
        catch: (error) => new PasskeyFailed({ message: readable(error) }),
      }),
  });
}
