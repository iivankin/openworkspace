import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { oidcClientRegistrations } from "../../oidc.ts";
import { ApiFailure } from "../failure.ts";
import { ReadableInput } from "../readable-input.ts";
import { maxItems, maxLength } from "../rules.ts";

const ok = { ok: Schema.Literal(true) };

/** As many scopes as one authorization request may ask for (worker/oidc/constants.ts). */
const MAX_SCOPE_COUNT = 32;

/**
 * The OIDC screens' API answers with OAuth's own error codes
 * (`invalid_request`, `access_denied`, `server_error`…) and the status the
 * error carries; the browser reads the sentence.
 */
const oidcFailure = (status: 400 | 401 | 403 | 409 | 429 | 500 | 503) =>
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  }).pipe(HttpApiSchema.status(status));

/** ApiFailure first: the server encodes with the first schema that fits. */
export const IdentityFailure = [
  ...ApiFailure,
  oidcFailure(400),
  oidcFailure(401),
  oidcFailure(403),
  oidcFailure(409),
  oidcFailure(429),
  oidcFailure(500),
  oidcFailure(503),
] as const;

/** A scope as the consent screen asks it. */
export const ConsentScope = Schema.Struct({
  id: Schema.String,
  group: Schema.String,
  groupTitle: Schema.String,
  module: Schema.optionalKey(Schema.String),
  label: Schema.String,
  dangerous: Schema.Boolean,
  /** `openid`: the sign-in itself, not a choice. */
  required: Schema.Boolean,
  /** Allowed to begin with: as answered before, or by default. */
  allowed: Schema.Boolean,
  /** Asked for now, never before by this app. */
  isNew: Schema.Boolean,
});

export type ConsentScope = typeof ConsentScope.Type;

/** What the consent screen shows for a pending authorization (worker/oidc/consent.ts). Dates are ISO strings. */
export const ConsentRequest = Schema.Struct({
  id: Schema.String,
  clientName: Schema.String,
  clientRegistration: Schema.Literals(oidcClientRegistrations),
  clientHost: Schema.NullOr(Schema.String),
  redirectHost: Schema.String,
  redirectElsewhere: Schema.Boolean,
  scopes: Schema.Array(ConsentScope),
  unavailableScopes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      group: Schema.String,
      groupTitle: Schema.String,
      module: Schema.optionalKey(Schema.String),
      label: Schema.String,
      dangerous: Schema.Boolean,
    })
  ),
  expiresAt: Schema.String,
});

export type ConsentRequest = typeof ConsentRequest.Type;

export const ConsentDecision = Schema.Union([
  Schema.Struct({ approved: Schema.Literal(false) }),
  Schema.Struct({
    approved: Schema.Literal(true),
    /** The scopes the person allowed, of those asked for. */
    scopes: Schema.Array(Schema.String.check(maxLength(100))).check(
      maxItems(MAX_SCOPE_COUNT)
    ),
  }),
]);

const Continue = Schema.Struct({ ...ok, redirectTo: Schema.String });

/** The RP-initiated logout request's parameters (OpenID Connect RP-Initiated Logout 1.0). */
export const LogoutRequest = Schema.Struct({
  client_id: Schema.optionalKey(Schema.String),
  id_token_hint: Schema.optionalKey(Schema.String),
  post_logout_redirect_uri: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
});

const id = { id: Schema.String };

/** The SPA's OIDC/SAML screens: the sign-in request to resume, consent, RP-initiated logout. */
export class IdentityGroup extends HttpApiGroup.make("identity")
  .add(
    HttpApiEndpoint.get("oidcLogin", "/api/oidc/login/:id", {
      params: id,
      success: Schema.Struct({
        ...ok,
        transaction: Schema.Struct({
          id: Schema.String,
          clientName: Schema.String,
          expiresAt: Schema.String,
        }),
      }),
      error: IdentityFailure,
    }),
    HttpApiEndpoint.get("consent", "/api/oidc/consent/:id", {
      params: id,
      success: Schema.Struct({ ...ok, request: ConsentRequest }),
      error: IdentityFailure,
    }),
    HttpApiEndpoint.post("decideConsent", "/api/oidc/consent/:id", {
      params: id,
      payload: ConsentDecision,
      success: Continue,
      error: IdentityFailure,
    }),
    HttpApiEndpoint.post("logout", "/api/oidc/logout", {
      payload: LogoutRequest,
      success: Continue,
      error: IdentityFailure,
    }),
    HttpApiEndpoint.get("samlLogin", "/api/saml/login/:id", {
      params: id,
      success: Schema.Struct({
        ...ok,
        transaction: Schema.Struct({ applicationName: Schema.String }),
      }),
      error: IdentityFailure,
    })
  )
  .middleware(ReadableInput) {}
