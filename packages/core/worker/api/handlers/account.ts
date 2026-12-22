import { urlBase64ToUint8Array } from "@mmmike/web-push/vapid";
import { and, desc, eq, ne } from "drizzle-orm";
import { Effect, Schema, SchemaIssue } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import {
  AppPasswordError,
  appPasswordResources,
  createAppPassword,
  listAppPasswords,
  revokeAppPassword,
} from "../../auth/app-passwords";
import { clearAuthCookies } from "../../auth/session";
import { revokeUserSession, sessionsForUser } from "../../auth/session-records";
import { createDb } from "../../db/client";
import {
  oidcClients,
  oidcGrants,
  users,
  webPushSubscriptions,
} from "../../db/schema";
import { createId } from "../../lib/ids";
import { disconnectFromClient } from "../../oidc/backchannel-logout";
import { clientHost, lastAppUse } from "../../oidc/mcp-clients";
import { scopeInfo } from "../../oidc/scopes";
import { isPublicPushEndpoint, vapidStatus } from "../../push/vapid";
import { launchableApps } from "../../sso/launch";
import {
  fail,
  failThrown,
  requireSession,
  run,
  WorkerRequest,
} from "../request";

/*
 * Every endpoint here is for the signed-in browser only (`requireSession`,
 * as the Hono routes' `requireSessionAuth`): a session cookie, never an
 * OAuth token, answering 401 "Sign in is required" otherwise.
 */

const iso = (date: Date) => date.toISOString();

/** A string field's rules with the sentences the API has always answered with. */
const text = (
  label: string,
  rules: { readonly min?: number; readonly max: number }
) => {
  const string = Schema.String.annotate({
    message: `${label}: Invalid input: expected string`,
  });

  const max = Schema.isMaxLength(rules.max, {
    message: `${label} can be at most ${rules.max} characters`,
  });

  return (
    rules.min === undefined
      ? string.check(max)
      : string.check(
          Schema.isMinLength(rules.min, { message: `${label} is required` }),
          max
        )
  ).pipe(Schema.annotateKey({ messageMissingKey: `${label} is required` }));
};

const isUrl = (label: string) =>
  Schema.makeFilter((value: string) => URL.canParse(value), {
    message: `${label}: Invalid URL`,
  });

const decodesTo = (value: string, check: (bytes: Uint8Array) => boolean) => {
  try {
    return check(urlBase64ToUint8Array(value));
  } catch {
    return false;
  }
};

/**
 * What PUT /api/push/subscriptions accepts. The Worker POSTs to the endpoint
 * for every notification, so it must be a public HTTPS URL, never a relay
 * into the network.
 */
const PushSubscriptionBody = Schema.Struct({
  endpoint: text("Endpoint", { max: 4096 }).check(
    isUrl("Endpoint"),
    Schema.makeFilter(isPublicPushEndpoint, {
      message: "Endpoint: Push endpoint must be a public HTTPS URL",
    })
  ),
  keys: Schema.Struct({
    p256dh: text("P256dh", { min: 1, max: 512 }).check(
      Schema.makeFilter(
        (value: string) =>
          decodesTo(value, (key) => key.length === 65 && key[0] === 4),
        {
          message: "P256dh: p256dh must be an uncompressed P-256 public key",
        }
      )
    ),
    auth: text("Auth", { min: 1, max: 512 }).check(
      Schema.makeFilter(
        (value: string) => decodesTo(value, (key) => key.length >= 16),
        {
          message: "Auth: auth must contain at least 16 bytes",
        }
      )
    ),
  })
    .annotate({ message: "Keys: Invalid input: expected object" })
    .pipe(Schema.annotateKey({ messageMissingKey: "Keys is required" })),
}).annotate({ message: "Value: Invalid input: expected object" });

const PushEndpointBody = Schema.Struct({
  endpoint: text("Endpoint", { max: 4096 }).check(isUrl("Endpoint")),
}).annotate({ message: "Value: Invalid input: expected object" });

const firstMessage = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * The JSON body decoded with `schema`, or BAD_REQUEST with the first
 * problem in the API's words. Read here rather than by the HttpApi, whose
 * own decode failure answers an empty 400.
 */
const jsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    const body = yield* request.json.pipe(
      Effect.catch(() => fail("BAD_REQUEST", "Malformed JSON in request body"))
    );

    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.catch((error) =>
        fail(
          "BAD_REQUEST",
          firstMessage(error.issue).issues[0]?.message ??
            "The request is not valid"
        )
      )
    );
  });

/** `run`, with an app password's refusal answered in its words. */
const appPasswordRun = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: (cause) => cause }).pipe(
    Effect.catch((cause) =>
      cause instanceof AppPasswordError
        ? fail(cause.code, cause.message)
        : failThrown(cause)
    )
  );

export const AccountHandlers = HttpApiBuilder.group(
  CoreApi,
  "account",
  (handlers) =>
    handlers
      .handle("sessions", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const sessions = yield* run(() =>
            sessionsForUser(createDb(c.env.DB), session.user.id, session.id)
          );

          return {
            ok: true as const,
            sessions: sessions.map((row) => ({
              ...row,
              createdAt: iso(row.createdAt),
              expiresAt: iso(row.expiresAt),
            })),
          };
        })
      )
      .handle("revokeSession", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const revoked = yield* run(() =>
            revokeUserSession(createDb(c.env.DB), session.user.id, params.id)
          );

          if (!revoked) return yield* fail("NOT_FOUND", "Session not found");
          const current = params.id === session.id;

          if (current) clearAuthCookies(c);

          return { ok: true as const, revokedSessionId: params.id, current };
        })
      )
      .handle("appPasswords", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;
          const db = createDb(c.env.DB);

          const [passwords, [person]] = yield* run(() =>
            Promise.all([
              listAppPasswords(db, session.user.id),
              db
                .select({ email: users.email })
                .from(users)
                .where(eq(users.id, session.user.id)),
            ])
          );

          return {
            ok: true as const,
            passwords: passwords.map((row) => ({
              ...row,
              createdAt: iso(row.createdAt),
              lastUsedAt: row.lastUsedAt === null ? null : iso(row.lastUsedAt),
            })),
            resources: appPasswordResources(),
            username: person?.email ?? "",
          };
        })
      )
      .handle("createAppPassword", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const created = yield* appPasswordRun(() =>
            createAppPassword(createDb(c.env.DB), session.user.id, payload)
          );

          return { ok: true as const, ...created };
        })
      )
      .handle("revokeAppPassword", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          yield* appPasswordRun(() =>
            revokeAppPassword(createDb(c.env.DB), session.user.id, params.id)
          );

          return { ok: true as const };
        })
      )
      .handle("apps", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const apps = yield* run(() =>
            launchableApps(createDb(c.env.DB), c.env, session.user.id)
          );

          return { ok: true as const, apps };
        })
      )
      .handle("connectedApps", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;
          const userId = session.user.id;

          return yield* run(async () => {
            const db = createDb(c.env.DB);

            const [apps, lastUse] = await Promise.all([
              db
                .select({
                  clientId: oidcClients.id,
                  name: oidcClients.name,
                  registration: oidcClients.registration,
                  redirectUris: oidcClients.redirectUris,
                  grantedAt: oidcGrants.grantedAt,
                  scopes: oidcGrants.scopes,
                })
                .from(oidcGrants)
                .innerJoin(oidcClients, eq(oidcGrants.clientId, oidcClients.id))
                .where(
                  and(
                    eq(oidcGrants.userId, userId),
                    ne(oidcClients.registration, "admin")
                  )
                )
                .orderBy(desc(oidcGrants.grantedAt)),
              lastAppUse(db, userId),
            ]);

            return {
              ok: true as const,
              apps: apps.map(({ redirectUris, scopes, grantedAt, ...app }) => {
                const lastUsedAt = lastUse(app.clientId, userId);

                return {
                  ...app,
                  grantedAt: iso(grantedAt),
                  /** What the person approved; apps still get no more than the person may do. */
                  scopes: scopeInfo(scopes),
                  host: clientHost({
                    id: app.clientId,
                    registration: app.registration,
                    redirectUris,
                  }),
                  lastUsedAt: lastUsedAt === null ? null : iso(lastUsedAt),
                };
              }),
            };
          });
        })
      )
      .handle("disconnectApp", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;
          const userId = session.user.id;
          const db = createDb(c.env.DB);

          const [client] = yield* run(() =>
            db
              .select({ registration: oidcClients.registration })
              .from(oidcClients)
              .where(eq(oidcClients.id, params.clientId))
              .limit(1)
          );

          if (!client || client.registration === "admin") {
            return yield* fail("NOT_FOUND", "Connected app not found");
          }

          // Tokens and consent, and sign-ins in progress, so none can finish later.
          yield* run(() =>
            disconnectFromClient(c.env, db, {
              clientId: params.clientId,
              userId,
              actorUserId: userId,
            })
          );

          return { ok: true as const };
        })
      )
      .handle("pushConfig", () =>
        Effect.gen(function* () {
          yield* requireSession;
          const c = yield* WorkerRequest;
          const status = yield* run(() => vapidStatus(c.env));

          return {
            ok: true as const,
            enabled: Boolean(status.configuration),
            publicKey: status.configuration?.publicKey ?? null,
            error: status.error,
          };
        })
      )
      // Raw: the body is decoded here, so bad input answers with the API's sentences.
      .handleRaw("savePushSubscription", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;
          const input = yield* jsonBody(PushSubscriptionBody);
          const now = new Date();
          // Bound to this session, so revoking or signing out of it ends the
          // device's notifications. The app registers again on every start, so
          // after a new sign-in on the device the row follows the new session.
          yield* run(() =>
            createDb(c.env.DB)
              .insert(webPushSubscriptions)
              .values({
                id: createId("push"),
                userId: session.user.id,
                sessionId: session.id,
                endpoint: input.endpoint,
                p256dh: input.keys.p256dh,
                auth: input.keys.auth,
                createdAt: now,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: webPushSubscriptions.endpoint,
                set: {
                  userId: session.user.id,
                  sessionId: session.id,
                  p256dh: input.keys.p256dh,
                  auth: input.keys.auth,
                  updatedAt: now,
                },
              })
          );

          return { ok: true as const };
        })
      )
      .handleRaw("removePushSubscription", () =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;
          const { endpoint } = yield* jsonBody(PushEndpointBody);
          yield* run(() =>
            createDb(c.env.DB)
              .delete(webPushSubscriptions)
              .where(
                and(
                  eq(webPushSubscriptions.userId, session.user.id),
                  eq(webPushSubscriptions.endpoint, endpoint)
                )
              )
          );

          return { ok: true as const };
        })
      )
);
