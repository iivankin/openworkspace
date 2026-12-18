import { plainJson, run, WorkerRequest } from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import type { ApiFailure } from "@open-workspace/core/shared/api";
import { Effect, Predicate } from "effect";
import type { Context } from "hono";

const isFailure = (value: unknown): value is ApiFailure =>
  Predicate.isObjectOrArray(value) && "ok" in value && value.ok === false;

/**
 * Runs one of the Worker's functions that answers a body or a failure body
 * (`{ ok: false, error }`): the failure fails the call, the body is answered
 * as JSON carries it (Dates as ISO strings) for the endpoint's Schema.
 */
export const operation = <A>(f: (c: Context<AppEnv>) => Promise<A>) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;
    const result = yield* run(() => f(c));

    if (isFailure(result)) return yield* Effect.fail(result);

    // SAFETY: the endpoint's success schema describes the body's JSON form
    // (Dates as ISO strings), and HttpApi checks it when encoding the response.
    return plainJson(result) as never;
  });
