import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import { destroySession } from "../../auth/session";
import { createDb } from "../../db/client";
import { consentView } from "../../oidc/consent";
import { OidcError, oidcError } from "../../oidc/errors";
import { resolveLogoutRequest, withIssuer } from "../../oidc/routes";
import {
  findGrant,
  finishAuthorizationRequest,
  getAuthorizationRequest,
} from "../../oidc/service";
import { browserLoginTransaction } from "../../oidc/transaction";
import { samlError } from "../../saml/errors";
import { browserSamlTransaction } from "../../saml/transaction";
import { ReadableInputLive } from "../readable-input";
import { failThrown, requireSession, WorkerRequest } from "../request";

const failureBody = (code: string, message: string, status: number) =>
  HttpServerResponse.jsonUnsafe(
    { ok: false, error: { code, message } },
    { status }
  );

/**
 * Runs one of the OIDC functions. Whatever it throws answers as the Hono
 * app's `oidcApiError` did: the OAuth error's code and status, or
 * `server_error` (500) for anything else.
 */
const runOidc = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: (error) => error }).pipe(
    Effect.catch((error) => {
      const normalized = oidcError(error);

      return Effect.succeed(
        failureBody(normalized.code, normalized.message, normalized.status)
      );
    })
  );

const isResponse = HttpServerResponse.isHttpServerResponse;

export const IdentityHandlers = HttpApiBuilder.group(
  CoreApi,
  "identity",
  (handlers) =>
    handlers
      .handle("oidcLogin", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const transaction = yield* runOidc(() =>
            browserLoginTransaction(createDb(c.env.DB), c, params.id)
          );

          if (isResponse(transaction)) return transaction;

          return {
            ok: true as const,
            transaction: {
              id: transaction.id,
              clientName: transaction.clientName,
              expiresAt: transaction.expiresAt.toISOString(),
            },
          };
        })
      )
      .handle("consent", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const request = yield* runOidc(async () => {
            const db = createDb(c.env.DB);

            const pending = await getAuthorizationRequest(
              db,
              params.id,
              session.user.id
            );

            return consentView(
              pending,
              session.user,
              await findGrant(db, pending.clientId, session.user.id)
            );
          });

          if (isResponse(request)) return request;

          return {
            ok: true as const,
            request: { ...request, expiresAt: request.expiresAt.toISOString() },
          };
        })
      )
      .handle("decideConsent", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const location = yield* runOidc(() =>
            finishAuthorizationRequest(c.env, createDb(c.env.DB), {
              requestId: params.id,
              userId: session.user.id,
              allowed: payload.approved ? [...payload.scopes] : null,
            })
          );

          if (isResponse(location)) return location;

          return { ok: true as const, redirectTo: withIssuer(c, location) };
        })
      )
      .handle("logout", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireSession;
          const c = yield* WorkerRequest;

          const redirectTo = yield* runOidc(async () => {
            const db = createDb(c.env.DB);

            const resolved = await resolveLogoutRequest(
              c.env,
              db,
              session.user.id,
              {
                ...(payload.client_id !== undefined && {
                  clientId: payload.client_id,
                }),
                ...(payload.id_token_hint !== undefined && {
                  idTokenHint: payload.id_token_hint,
                }),
                ...(payload.post_logout_redirect_uri !== undefined && {
                  postLogoutRedirectUri: payload.post_logout_redirect_uri,
                }),
                ...(payload.state !== undefined && { state: payload.state }),
              },
              { confirmed: true }
            );

            if (resolved.kind === "error") throw resolved.error;

            if (resolved.kind !== "complete") {
              throw new OidcError(
                "server_error",
                "Logout confirmation could not be completed",
                500
              );
            }

            await destroySession(db, c, {
              sessionId: session.id,
              userId: session.user.id,
            });

            return resolved.redirectTo;
          });

          if (isResponse(redirectTo)) return redirectTo;

          return { ok: true as const, redirectTo };
        })
      )
      .handle("samlLogin", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const transaction = yield* Effect.tryPromise({
            try: () => browserSamlTransaction(createDb(c.env.DB), c, params.id),
            catch: (error) => error,
          }).pipe(
            Effect.catch((error) => {
              const normalized = samlError(error);

              // Its own failures as BAD_REQUEST with their status, as the Hono route answered.
              if (normalized.status < 500) {
                const status =
                  normalized.status === 403
                    ? 403
                    : normalized.status === 409
                      ? 409
                      : 400;

                return Effect.succeed(
                  failureBody("BAD_REQUEST", normalized.message, status)
                );
              }

              return failThrown(error);
            })
          );

          if (isResponse(transaction)) return transaction;

          return {
            ok: true as const,
            transaction: { applicationName: transaction.applicationName },
          };
        })
      )
).pipe(Layer.provide(ReadableInputLive));
