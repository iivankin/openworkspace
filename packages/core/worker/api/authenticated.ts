import { Context, Effect, Layer } from "effect";

import { Authenticated, CurrentUser, OAuthScope } from "../../shared/api/auth";
import { apiFailure } from "../../shared/api/failure";
import {
  bearerToken,
  mcpResources,
  setSessionContext,
} from "../auth/middleware";
import { readSessionFromContext } from "../auth/session";
import type { SessionCompanion } from "../auth/session";
import { createDb } from "../db/client";
import { timed } from "../lib/server-timing";
import { authenticateAccessToken } from "../oidc/mcp-clients";
import { middlewareRequest, run } from "./request";
import { readableDecodeErrors } from "./validation";

/**
 * `Authenticated`'s implementation: the session cookie first, then an MCP
 * client's bearer token checked against the endpoint's `OAuthScope`. Sets the
 * Hono context's variables too, so the Worker's existing functions (which
 * read `c.get("user")`) work inside handlers. A request that doesn't decode
 * is a BAD_REQUEST with a readable sentence, not HttpApi's empty 400.
 */
export const authenticatedLive = (companion?: SessionCompanion) =>
  Layer.succeed(Authenticated)(
    Authenticated.of((httpEffect, { endpoint }) =>
      Effect.gen(function* () {
        const c = yield* middlewareRequest;
        const readable = readableDecodeErrors(httpEffect);

        const session = yield* run(() =>
          timed(c, "d1", "session", () => readSessionFromContext(c, companion))
        );

        if (session) {
          setSessionContext(c, session);
          c.set("authCompanion", session.companion);

          return yield* Effect.provideService(readable, CurrentUser, {
            user: session.user,
            authKind: "session",
            scopes: [],
            sessionId: session.id,
          });
        }

        const token = bearerToken(c.req.raw);

        const identity = token
          ? yield* run(() =>
              authenticateAccessToken(
                createDb(c.env.DB),
                token,
                mcpResources(c)
              )
            )
          : null;

        if (!identity) {
          c.header("www-authenticate", 'Bearer realm="OpenWorkspace API"');

          return yield* Effect.fail(
            apiFailure("UNAUTHORIZED", "Authentication is required")
          );
        }

        const required = Context.get(endpoint.annotations, OAuthScope);

        if (required === null) {
          return yield* Effect.fail(
            apiFailure(
              "FORBIDDEN",
              "This is not available to apps signed in with OAuth"
            )
          );
        }

        const granted = new Set(identity.scopes);

        const missing =
          "allOf" in required
            ? required.allOf.filter((scope) => !granted.has(scope))
            : required.anyOf.some((scope) => granted.has(scope))
              ? []
              : [required.anyOf.join(" ")];

        if (missing.length > 0) {
          c.header(
            "www-authenticate",
            `Bearer error="insufficient_scope", scope="${missing.join(" ")}"`
          );

          return yield* Effect.fail(
            apiFailure(
              "FORBIDDEN",
              `This app was not given access to this (it needs ${missing.join(", ")})`
            )
          );
        }

        c.set("user", identity.user);
        c.set("authKind", "oauth");
        c.set("oauthScopes", identity.scopes);
        c.set("sessionId", identity.familyId);
        c.set("sessionTokenHash", identity.tokenHash);

        return yield* Effect.provideService(readable, CurrentUser, {
          user: identity.user,
          authKind: "oauth",
          scopes: identity.scopes,
          sessionId: identity.familyId,
        });
      })
    )
  );
