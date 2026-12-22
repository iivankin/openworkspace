import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { oidcClientRegistrations } from "../../oidc.ts";
import { ApiFailure } from "../failure.ts";

const ok = { ok: Schema.Literal(true) };

/** One of the signed-in person's sessions (a browser or app sign-in). Dates are ISO strings. */
export const AccountSession = Schema.Struct({
  id: Schema.String,
  userAgent: Schema.NullOr(Schema.String),
  /** "City, Region, CC" as Cloudflare saw it at sign-in. */
  location: Schema.NullOr(Schema.String),
  ipAddress: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  isCurrent: Schema.Boolean,
});

export type AccountSession = typeof AccountSession.Type;

/** A scope as the consent screen and settings show it (shared/oidc.ts `ScopeInfo`). */
export const ScopeInfo = Schema.Struct({
  id: Schema.String,
  group: Schema.String,
  groupTitle: Schema.String,
  module: Schema.optionalKey(Schema.String),
  label: Schema.String,
  dangerous: Schema.Boolean,
});

/** An app the person approved to use their account, and what it may do. */
export const ConnectedApp = Schema.Struct({
  clientId: Schema.String,
  name: Schema.String,
  registration: Schema.Literals(oidcClientRegistrations),
  grantedAt: Schema.String,
  scopes: Schema.Array(ScopeInfo),
  host: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
});

export type ConnectedApp = typeof ConnectedApp.Type;

/** A protected resource that takes app passwords, e.g. the calendar's CalDAV at "/caldav". */
export const AppPasswordResource = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
});

/** One of the person's app passwords (never the password itself). Dates are ISO strings. */
export const AppPassword = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  resources: Schema.Array(AppPasswordResource),
  createdAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
});

export type AppPassword = typeof AppPassword.Type;

export const AppPasswords = Schema.Struct({
  ...ok,
  passwords: Schema.Array(AppPassword),
  /** What an app password may be made for here; empty when nothing takes them. */
  resources: Schema.Array(AppPasswordResource),
  /** The user name apps sign in with: the person's address. */
  username: Schema.String,
});

export type AppPasswords = typeof AppPasswords.Type;

/** A single sign-on app the person may open from Home. */
export const LaunchableApp = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  protocol: Schema.Literals(["oidc", "saml"]),
  /** Opens the app: signed in through /saml/launch, or at the app's own site. */
  launchUrl: Schema.String,
});

export type LaunchableApp = typeof LaunchableApp.Type;

export const PushConfig = Schema.Struct({
  ...ok,
  /** The server can send Web Push (VAPID keys are set and valid). */
  enabled: Schema.Boolean,
  publicKey: Schema.NullOr(Schema.String),
  /** Why Web Push doesn't work, when it is configured wrong. */
  error: Schema.NullOr(Schema.String),
});

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. The server checks it further. */
export const PushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String,
  keys: Schema.Struct({ p256dh: Schema.String, auth: Schema.String }),
});

/**
 * The signed-in person's own settings: sessions, connected apps, app
 * passwords, and this browser's push subscription. Browser sessions only: an OAuth token is not
 * a device and may not manage sign-ins. (The avatar upload is multipart and
 * stays on Hono.)
 */
export class AccountGroup extends HttpApiGroup.make("account").add(
  HttpApiEndpoint.get("sessions", "/api/auth/sessions", {
    success: Schema.Struct({ ...ok, sessions: Schema.Array(AccountSession) }),
    error: ApiFailure,
  }),
  HttpApiEndpoint.delete("revokeSession", "/api/auth/sessions/:id", {
    params: { id: Schema.String },
    success: Schema.Struct({
      ...ok,
      revokedSessionId: Schema.String,
      current: Schema.Boolean,
    }),
    error: ApiFailure,
  }),
  HttpApiEndpoint.get("connectedApps", "/api/auth/connected-apps", {
    success: Schema.Struct({ ...ok, apps: Schema.Array(ConnectedApp) }),
    error: ApiFailure,
  }),
  HttpApiEndpoint.delete(
    "disconnectApp",
    "/api/auth/connected-apps/:clientId",
    {
      params: { clientId: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }
  ),
  HttpApiEndpoint.get("appPasswords", "/api/auth/app-passwords", {
    success: AppPasswords,
    error: ApiFailure,
  }),
  /** The password comes back once, here; only its hash is kept. */
  HttpApiEndpoint.post("createAppPassword", "/api/auth/app-passwords", {
    payload: Schema.Struct({
      name: Schema.String,
      resources: Schema.Array(Schema.String),
    }),
    success: Schema.Struct({
      ...ok,
      id: Schema.String,
      password: Schema.String,
    }),
    error: ApiFailure,
  }),
  HttpApiEndpoint.delete("revokeAppPassword", "/api/auth/app-passwords/:id", {
    params: { id: Schema.String },
    success: Schema.Struct(ok),
    error: ApiFailure,
  }),
  /** The enabled SSO apps the person's teams admit them to, by name. */
  HttpApiEndpoint.get("apps", "/api/auth/apps", {
    success: Schema.Struct({ ...ok, apps: Schema.Array(LaunchableApp) }),
    error: ApiFailure,
  }),
  HttpApiEndpoint.get("pushConfig", "/api/push/config", {
    success: PushConfig,
    error: ApiFailure,
  }),
  HttpApiEndpoint.put("savePushSubscription", "/api/push/subscriptions", {
    payload: PushSubscriptionInput,
    success: Schema.Struct(ok),
    error: ApiFailure,
  }),
  HttpApiEndpoint.delete("removePushSubscription", "/api/push/subscriptions", {
    payload: Schema.Struct({ endpoint: Schema.String }),
    success: Schema.Struct(ok),
    error: ApiFailure,
  })
) {}
