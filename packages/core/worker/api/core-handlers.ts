import { and, eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../shared/api/core-api";
import type { Bootstrap } from "../../shared/api/core-api";
import { apiFailure } from "../../shared/api/failure";
import { AuthRequestError } from "../auth/errors";
import { mockAuthAllowed } from "../auth/mock";
import { rateLimitAuth } from "../auth/routes";
import { beginLogin, finishLogin } from "../auth/service";
import { destroySession } from "../auth/session";
import { completeSignIn } from "../auth/sign-in";
import { loadBootstrap } from "../bootstrap";
import { createDb } from "../db/client";
import { users } from "../db/schema";
import { runModuleHooks } from "../modules";
import { OidcError } from "../oidc/errors";
import { browserLoginTransaction } from "../oidc/transaction";
import { SamlError } from "../saml/errors";
import { browserSamlTransaction } from "../saml/transaction";
import { AccessHandlers } from "./handlers/access";
import { AccountHandlers } from "./handlers/account";
import { AdminAppsHandlers } from "./handlers/admin-apps";
import { AdminPeopleHandlers } from "./handlers/admin-people";
import { AdminTeamsHandlers } from "./handlers/admin-teams";
import { AdminWebhooksHandlers } from "./handlers/admin-webhooks";
import { AdminWorkspaceHandlers } from "./handlers/admin-workspace";
import { IdentityHandlers } from "./handlers/identity";
import { ReadableInputLive } from "./readable-input";
import {
  fail,
  plainJson,
  requireSession,
  run,
  translateErrors,
  WorkerRequest,
} from "./request";

// The sign-in ceremonies' own errors, as `signInError` answers them.
translateErrors((error) => {
  if (error instanceof AuthRequestError) {
    return apiFailure(error.code, error.message);
  }

  if (
    (error instanceof OidcError || error instanceof SamlError) &&
    error.status < 500
  ) {
    return apiFailure("WEBAUTHN_FAILED", error.message);
  }

  return undefined;
});

/** Per-address throttle for passkey sign-in; RATE_LIMITED with Retry-After when over. */
const throttleSignIn = Effect.gen(function* () {
  const c = yield* WorkerRequest;
  const limited = yield* run(() => rateLimitAuth(c));

  if (limited) {
    return yield* fail("RATE_LIMITED", "Too many authentication attempts");
  }
});

const SessionHandlers = HttpApiBuilder.group(CoreApi, "session", (handlers) =>
  handlers.handle("bootstrap", ({ query }) =>
    Effect.gen(function* () {
      const c = yield* WorkerRequest;
      const boot = yield* run(() => loadBootstrap(c, query));

      // Modules' startup data is whatever they return; send it as JSON would.
      return {
        ...boot,
        // SAFETY: `boot.modules` is an object keyed by module name, and its
        // JSON parses back to one.
        modules: plainJson(boot.modules) as Bootstrap["modules"],
      };
    })
  )
);

const AuthHandlers = HttpApiBuilder.group(CoreApi, "auth", (handlers) =>
  handlers
    .handle("loginOptions", ({ query }) =>
      Effect.gen(function* () {
        yield* throttleSignIn;
        const c = yield* WorkerRequest;

        if (query.oidcRequestId && query.samlRequestId) {
          return yield* fail(
            "BAD_REQUEST",
            "Only one identity request may be resumed"
          );
        }

        return yield* run(async () => {
          const db = createDb(c.env.DB);

          if (query.oidcRequestId) {
            await browserLoginTransaction(db, c, query.oidcRequestId);
          }

          if (query.samlRequestId) {
            await browserSamlTransaction(db, c, query.samlRequestId);
          }

          const result = await beginLogin(db, c.env, query);

          // WebAuthn options leave keys undefined; send them as JSON drops them.
          return {
            ok: true as const,
            options: plainJson(result.options),
            challengeId: result.challenge.id,
          };
        });
      })
    )
    .handle("loginVerify", ({ payload }) =>
      Effect.gen(function* () {
        yield* throttleSignIn;
        const c = yield* WorkerRequest;

        return yield* run(async () => {
          const db = createDb(c.env.DB);

          const result = await finishLogin(
            db,
            payload.challengeId,
            payload.response
          );

          return {
            ok: true as const,
            ...(await completeSignIn(db, c, result.userId, result)),
          };
        });
      })
    )
    .handle("mockLogin", ({ payload }) =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;

        if (!mockAuthAllowed(c)) return yield* fail("NOT_FOUND", "Not found");

        const signedIn = yield* run(async () => {
          const db = createDb(c.env.DB);

          if (payload.oidcRequestId) {
            await browserLoginTransaction(db, c, payload.oidcRequestId);
          }

          if (payload.samlRequestId) {
            await browserSamlTransaction(db, c, payload.samlRequestId);
          }

          const [user] = await db
            .select({ id: users.id })
            .from(users)
            .where(
              and(eq(users.id, payload.userId), eq(users.status, "active"))
            )
            .limit(1);

          if (!user) return null;

          if (user.id === "usr_demo_admin") {
            await runModuleHooks("seedDemo", c.env, { db, userId: user.id });
          }

          return completeSignIn(db, c, user.id, payload);
        });

        if (!signedIn) return yield* fail("NOT_FOUND", "User not found");

        return { ok: true as const, ...signedIn };
      })
    )
    .handle("logout", () =>
      Effect.gen(function* () {
        const session = yield* requireSession;
        const c = yield* WorkerRequest;
        yield* run(() =>
          destroySession(createDb(c.env.DB), c, {
            sessionId: session.id,
            userId: session.user.id,
          })
        );

        return { ok: true as const };
      })
    )
);

export const CoreApiHandlers = Layer.mergeAll(
  SessionHandlers.pipe(Layer.provide(ReadableInputLive)),
  AuthHandlers.pipe(Layer.provide(ReadableInputLive)),
  AccessHandlers,
  AccountHandlers,
  IdentityHandlers,
  AdminPeopleHandlers,
  AdminTeamsHandlers,
  AdminAppsHandlers,
  AdminWebhooksHandlers,
  AdminWorkspaceHandlers
);
