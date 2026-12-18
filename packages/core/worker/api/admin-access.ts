import { Context, Effect, Layer } from "effect";
import type { Context as HonoContext, MiddlewareHandler } from "hono";

import { AdminAccess, AdminTarget } from "../../shared/api/admin";
import type { ApiFailure } from "../../shared/api/failure";
import { adminAccessGuard } from "../admin/access-guard";
import { guardUserTarget } from "../admin/target-guard";
import type { AppEnv } from "../env";
import { middlewareRequest, run } from "./request";
import { readableDecodeErrors } from "./validation";

/**
 * Runs one of the Hono app's guard middlewares on the request: the refusal
 * it answers with becomes the call's failure (its body is already
 * `{ ok: false, error }`; headers it set, such as WWW-Authenticate, stay on
 * the context and reach the response).
 */
export const honoGuard = (
  c: HonoContext<AppEnv>,
  guard: MiddlewareHandler<AppEnv>
) =>
  run(async () => {
    let passed = false;

    const answer = await guard(c, () => {
      passed = true;

      return Promise.resolve();
    });

    if (passed) return null;

    // A guard that neither let the request on nor answered refused it too.
    if (!(answer instanceof Response)) {
      return {
        ok: false,
        error: { code: "FORBIDDEN", message: "Access was refused" },
      } satisfies ApiFailure;
    }

    // SAFETY: a guard that refuses answers with `apiError(…)`'s
    // `{ ok: false, error: { code, message } }`, ApiFailure's encoded form.
    return (await answer.json()) as ApiFailure;
  }).pipe(
    Effect.flatMap((refusal) => (refusal ? Effect.fail(refusal) : Effect.void))
  );

/**
 * The checks the Hono admin router ran ahead of each route: the section
 * guard, and the person the route names (`AdminTarget`). Runs after
 * `Authenticated`, before the payload is decoded, as the Hono middlewares did
 * before zod; a payload that doesn't decode reads as zod's did.
 */
export const AdminAccessLive = Layer.succeed(AdminAccess)(
  AdminAccess.of((httpEffect, { endpoint }) =>
    Effect.gen(function* () {
      const c = yield* middlewareRequest;

      yield* honoGuard(c, adminAccessGuard);
      const target = Context.get(endpoint.annotations, AdminTarget);

      if (target !== null) yield* honoGuard(c, guardUserTarget(target));

      return yield* readableDecodeErrors(httpEffect);
    })
  )
);
