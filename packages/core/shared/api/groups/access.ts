import { Context, Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
} from "effect/http-api";

import { isValidExternalEmailAddress } from "../../email-address.ts";
import { isValidXmlCharacters } from "../../sso-fields.ts";
import { ApiFailure } from "../failure.ts";
import { ReadableInput } from "../readable-input.ts";
import { maxLength, minLength, rule, TrimmedString } from "../rules.ts";

const ok = { ok: Schema.Literal(true) };

/** The first administrator's (or a demo's) full name: 2–80 characters, XML-safe (SAML sends it). */
export const PersonName = TrimmedString.check(
  minLength(2),
  maxLength(80),
  rule(
    isValidXmlCharacters,
    "Value contains characters that are not allowed in XML"
  )
);

/** An email address; the server lower-cases it. */
export const EmailAddress = Schema.String.check(
  rule(isValidExternalEmailAddress, "Enter a valid email address"),
  maxLength(254)
);

export const BootstrapInput = Schema.Struct({
  name: PersonName,
  email: EmailAddress,
});

/** WebAuthn's binary fields, as browsers serialize them in `toJSON()`. */
const Base64Url = Schema.String.check(
  rule((value: string) => /^[\w-]*$/u.test(value), "Not base64url")
);

/** What every passkey answer carries besides its `response`. */
const PublicKeyCredential = {
  id: Base64Url.check(minLength(1)),
  rawId: Base64Url.check(minLength(1)),
  authenticatorAttachment: Schema.optionalKey(
    Schema.Literals(["cross-platform", "platform"])
  ),
  clientExtensionResults: Schema.Struct({
    appid: Schema.optionalKey(Schema.Boolean),
    credProps: Schema.optionalKey(
      Schema.Struct({ rk: Schema.optionalKey(Schema.Boolean) })
    ),
    hmacCreateSecret: Schema.optionalKey(Schema.Boolean),
    prf: Schema.optionalKey(
      Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })
    ),
  }),
  type: Schema.Literal("public-key"),
};

/** A browser's answer to a passkey registration (`startRegistration`), as @simplewebauthn/server reads it. */
export const RegistrationResponse = Schema.Struct({
  ...PublicKeyCredential,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    attestationObject: Base64Url,
    authenticatorData: Schema.optionalKey(Base64Url),
    transports: Schema.optionalKey(Schema.Array(Schema.String)),
    publicKeyAlgorithm: Schema.optionalKey(Schema.Int),
    publicKey: Schema.optionalKey(Base64Url),
  }),
});

/** A browser's answer to a passkey sign-in (`startAuthentication`), as @simplewebauthn/server reads it. */
export const AuthenticationResponse = Schema.Struct({
  ...PublicKeyCredential,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    authenticatorData: Base64Url,
    signature: Base64Url,
    userHandle: Schema.optionalKey(Base64Url),
  }),
});

/** The id of a passkey challenge the server handed out. */
export const ChallengeId = TrimmedString.check(minLength(1), maxLength(128));

export const RegistrationVerification = Schema.Struct({
  challengeId: ChallengeId,
  response: RegistrationResponse,
});

/** Passkey creation options, passed through to @simplewebauthn/browser. */
export const RegistrationOptions = Schema.Struct({
  ...ok,
  options: Schema.Unknown,
  challengeId: Schema.String,
});

/** Who an invitation or recovery link is for. */
export const AccessLinkPreview = Schema.Struct({
  ...ok,
  accessLink: Schema.Struct({ name: Schema.String, email: Schema.String }),
});

const Done = Schema.Struct(ok);

/**
 * Which per-address throttle an endpoint counts against (auth/routes.ts
 * `rateLimitAuth`). Checked before the body is decoded, as the Hono
 * middleware did, so malformed attempts count too.
 */
export const ThrottleAction = Context.Reference<
  "bootstrap" | "access-link" | null
>("core/ThrottleAction", {
  defaultValue: () => null,
});

/** RATE_LIMITED (429, Retry-After) once an address goes over its endpoint's `ThrottleAction`. */
export class AuthThrottle extends HttpApiMiddleware.Service<AuthThrottle>()(
  "core/AuthThrottle",
  {
    error: ApiFailure,
  }
) {}

const token = { token: Schema.String };

function accessLinkEndpoints<K extends "invitation" | "recovery">(kind: K) {
  return [
    HttpApiEndpoint.get(kind, `/api/auth/${kind}/:token`, {
      params: token,
      success: AccessLinkPreview,
      error: ApiFailure,
    }).annotate(ThrottleAction, "access-link"),
    HttpApiEndpoint.post(`${kind}Options`, `/api/auth/${kind}/:token/options`, {
      params: token,
      success: RegistrationOptions,
      error: ApiFailure,
    }).annotate(ThrottleAction, "access-link"),
    HttpApiEndpoint.post(`${kind}Verify`, `/api/auth/${kind}/:token/verify`, {
      params: token,
      payload: RegistrationVerification,
      success: Done,
      error: ApiFailure,
    }).annotate(ThrottleAction, "access-link"),
  ] as const;
}

/** First-run setup, invitation and recovery links, and the local demo's setup. */
export class AccessGroup extends HttpApiGroup.make("access")
  .add(
    HttpApiEndpoint.post("bootstrapOptions", "/api/auth/bootstrap/options", {
      payload: BootstrapInput,
      success: RegistrationOptions,
      error: ApiFailure,
    }).annotate(ThrottleAction, "bootstrap"),
    HttpApiEndpoint.post("bootstrapVerify", "/api/auth/bootstrap/verify", {
      payload: RegistrationVerification,
      success: Done,
      error: ApiFailure,
    }).annotate(ThrottleAction, "bootstrap"),
    HttpApiEndpoint.post("mockBootstrap", "/api/auth/mock/bootstrap", {
      payload: BootstrapInput,
      success: Done,
      error: ApiFailure,
    }),
    ...accessLinkEndpoints("invitation"),
    ...accessLinkEndpoints("recovery")
  )
  .middleware(ReadableInput)
  .middleware(AuthThrottle) {}
