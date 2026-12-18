import { Context, Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import {
  AuthThrottle,
  ThrottleAction,
} from "../../../shared/api/groups/access";
import type { AccessLinkKind } from "../../../shared/auth";
import { mockAuthAllowed } from "../../auth/mock";
import { rateLimitAuth } from "../../auth/routes";
import {
  beginAccessLinkRegistration,
  beginBootstrap,
  createFirstAdministrator,
  finishAccessLinkRegistration,
  finishBootstrap,
  getAccessLinkPreview,
} from "../../auth/service";
import { establishSession } from "../../auth/session";
import { createDb } from "../../db/client";
import { applyDeclarations } from "../../declarations";
import { normalizeEmail } from "../../lib/ids";
import { accessChanged } from "../../sso/access";
import {
  deferWebhookTask,
  queueUserWebhookEvent,
} from "../../webhooks/service";
import { ReadableInputLive } from "../readable-input";
import {
  fail,
  middlewareRequest,
  plainJson,
  run,
  WorkerRequest,
} from "../request";

const messages = {
  bootstrap: "Too many setup attempts",
  "access-link": "Too many attempts with this link",
} as const;

/** `AuthThrottle`: the endpoint's `ThrottleAction`, counted per client address before anything else. */
const AuthThrottleLive = Layer.succeed(AuthThrottle)(
  AuthThrottle.of((httpEffect, { endpoint }) =>
    Effect.gen(function* () {
      const action = Context.get(endpoint.annotations, ThrottleAction);

      if (action !== null) {
        const c = yield* middlewareRequest;

        // rateLimitAuth sets Retry-After on the context, which the mount keeps.
        const limited = yield* run(() => rateLimitAuth(c, action));

        if (limited) return yield* fail("RATE_LIMITED", messages[action]);
      }

      return yield* httpEffect;
    })
  )
);

const options = (result: {
  readonly options: unknown;
  readonly challenge: { readonly id: string };
}) => ({
  ok: true as const,
  // WebAuthn options leave keys undefined; send them as JSON drops them.
  options: plainJson(result.options),
  challengeId: result.challenge.id,
});

const preview = (kind: AccessLinkKind, token: string) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    const accessLink = yield* run(() =>
      getAccessLinkPreview(createDb(c.env.DB), token, kind)
    ).pipe(
      // A link that doesn't lead anywhere is a 404 here, not a failed ceremony.
      Effect.catch((failure) =>
        failure.error.code === "WEBAUTHN_FAILED" ||
        failure.error.code === "CONFLICT"
          ? fail("NOT_FOUND", failure.error.message)
          : Effect.fail(failure)
      )
    );

    return { ok: true as const, accessLink };
  });

const begin = (kind: AccessLinkKind, token: string) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    return options(
      yield* run(() =>
        beginAccessLinkRegistration(createDb(c.env.DB), c.env, token, kind)
      )
    );
  });

const verify = (
  kind: AccessLinkKind,
  input: { readonly challengeId: string; readonly response: unknown }
) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;
    yield* run(async () => {
      const db = createDb(c.env.DB);

      const userId = await finishAccessLinkRegistration(
        c.env,
        db,
        input.challengeId,
        // SAFETY: the WebAuthn library verifies the response against the
        // stored challenge before anything is written.
        input.response as never,
        kind
      );

      await establishSession(db, c, userId);

      if (kind === "invitation") {
        // Newly active people may be due in provisioned applications.
        await accessChanged(c.env);
        deferWebhookTask((eventId) =>
          queueUserWebhookEvent(c.env, "user.joined", userId, eventId)
        );
      }
    });

    return { ok: true as const };
  });

export const AccessHandlers = HttpApiBuilder.group(
  CoreApi,
  "access",
  (handlers) =>
    handlers
      .handle("bootstrapOptions", ({ payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          return options(
            yield* run(() =>
              beginBootstrap(createDb(c.env.DB), c.env, {
                name: payload.name,
                email: normalizeEmail(payload.email),
              })
            )
          );
        })
      )
      .handle("bootstrapVerify", ({ payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* run(async () => {
            const db = createDb(c.env.DB);

            const userId = await finishBootstrap(
              db,
              payload.challengeId,
              // SAFETY: the WebAuthn library verifies the response against the
              // stored challenge before anything is written.
              payload.response as never
            );

            await establishSession(db, c, userId);
            // What alchemy.run.ts declares needed an administrator to own it.
            await applyDeclarations(c.env);
          });

          return { ok: true as const };
        })
      )
      .handle("mockBootstrap", ({ payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          if (!mockAuthAllowed(c)) return yield* fail("NOT_FOUND", "Not found");
          yield* run(async () => {
            const db = createDb(c.env.DB);

            const userId = await createFirstAdministrator(db, {
              name: payload.name,
              email: normalizeEmail(payload.email),
            });

            await establishSession(db, c, userId);
            await applyDeclarations(c.env);
          });

          return { ok: true as const };
        })
      )
      .handle("invitation", ({ params }) => preview("invitation", params.token))
      .handle("invitationOptions", ({ params }) =>
        begin("invitation", params.token)
      )
      .handle("invitationVerify", ({ payload }) =>
        verify("invitation", payload)
      )
      .handle("recovery", ({ params }) => preview("recovery", params.token))
      .handle("recoveryOptions", ({ params }) =>
        begin("recovery", params.token)
      )
      .handle("recoveryVerify", ({ payload }) => verify("recovery", payload))
).pipe(Layer.provide([ReadableInputLive, AuthThrottleLive]));
