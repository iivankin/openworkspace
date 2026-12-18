/**
 * The core JSON API as an Effect HttpApi: one definition the Worker implements
 * and the browser app derives its queries and Commands from (`UiHttpApi`).
 *
 * The Schemas describe today's wire format exactly, `{ ok: true, ... }` and
 * `{ ok: false, error: { code, message } }`, so the MCP tools, the create CLI
 * and the stack tests keep reading the same bodies while endpoints move from
 * Hono to `HttpApiBuilder` one group at a time.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { ApiFailure } from "./failure.ts";
import {
  AccessGroup,
  AuthenticationResponse,
  ChallengeId,
} from "./groups/access.ts";
import { AccountGroup } from "./groups/account.ts";
import { AdminAppsGroup } from "./groups/admin-apps.ts";
import { AdminPeopleGroup } from "./groups/admin-people.ts";
import { AdminTeamsGroup } from "./groups/admin-teams.ts";
import { AdminWebhooksGroup } from "./groups/admin-webhooks.ts";
import { AdminWorkspaceGroup } from "./groups/admin-workspace.ts";
import { IdentityGroup } from "./groups/identity.ts";
import { ReadableInput } from "./readable-input.ts";
import { maxLength, minLength } from "./rules.ts";

const ok = { ok: Schema.Literal(true) };

export const SessionUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  avatarId: Schema.NullOr(Schema.String),
  role: Schema.String,
  status: Schema.String,
  permissions: Schema.Array(Schema.String),
});

export type SessionUser = typeof SessionUser.Type;

/** Who the signed-in person is to others: their address and their teams (besides Everyone), by name. */
export const BootstrapAccount = Schema.Struct({
  email: Schema.String,
  teams: Schema.Array(Schema.String),
});

export type BootstrapAccount = typeof BootstrapAccount.Type;

export const Bootstrap = Schema.Struct({
  ...ok,
  needsBootstrap: Schema.Boolean,
  setupDomains: Schema.Array(Schema.String),
  authenticated: Schema.Boolean,
  deviceBinding: Schema.NullOr(Schema.Literals(["pending", "required"])),
  sessionVersion: Schema.NullOr(Schema.Number),
  user: Schema.NullOr(SessionUser),
  /** Signed in only. */
  account: Schema.optionalKey(BootstrapAccount),
  mockAuthEnabled: Schema.Boolean,
  workspaceLogoUrl: Schema.NullOr(Schema.String),
  workspaceName: Schema.NullOr(Schema.String),
  modules: Schema.Record(Schema.String, Schema.Unknown),
});

export type Bootstrap = typeof Bootstrap.Type;

/** WebAuthn options and answers pass through as JSON: @simplewebauthn reads them. */
const PasskeyJson = Schema.Unknown;

export const LoginOptions = Schema.Struct({
  ...ok,
  options: PasskeyJson,
  challengeId: Schema.String,
});

export const SignedIn = Schema.Struct({
  ...ok,
  redirectTo: Schema.NullOr(Schema.String),
});

export const Done = Schema.Struct(ok);

/** The sign-in an OIDC or SAML app is waiting on, to resume after it. */
const identityRequest = {
  oidcRequestId: Schema.optional(Schema.String.check(minLength(1))),
  samlRequestId: Schema.optional(Schema.String.check(minLength(1))),
};

export class SessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("bootstrap", "/api/bootstrap", {
      query: {
        path: Schema.optional(Schema.String.check(maxLength(2048))),
        search: Schema.optional(Schema.String.check(maxLength(4096))),
      },
      success: Bootstrap,
      error: ApiFailure,
    })
  )
  .middleware(ReadableInput) {}

export class AuthGroup extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.post("loginOptions", "/api/auth/login/options", {
      query: identityRequest,
      success: LoginOptions,
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("loginVerify", "/api/auth/login/verify", {
      payload: Schema.Struct({
        challengeId: ChallengeId,
        response: AuthenticationResponse,
      }),
      success: SignedIn,
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("mockLogin", "/api/auth/mock/login", {
      payload: Schema.Struct({
        userId: Schema.String.check(minLength(1)),
        ...identityRequest,
      }),
      success: SignedIn,
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("logout", "/api/auth/logout", {
      success: Done,
      error: ApiFailure,
    })
  )
  // Decoded before the handler's throttle: a malformed request is a 400 and
  // doesn't use up the address's sign-in attempts.
  .middleware(ReadableInput) {}

export class CoreApi extends HttpApi.make("core")
  .add(SessionGroup)
  .add(AuthGroup)
  .add(AccessGroup)
  .add(AccountGroup)
  .add(IdentityGroup)
  .add(AdminPeopleGroup)
  .add(AdminTeamsGroup)
  .add(AdminAppsGroup)
  .add(AdminWebhooksGroup)
  .add(AdminWorkspaceGroup) {}
