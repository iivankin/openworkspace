import { Context, Effect } from "effect";
import type { Context as HonoContext } from "hono";

import { apiFailure } from "../../shared/api/failure";
import type { ApiFailure, ApiFailureCode } from "../../shared/api/failure";
import { setSessionContext } from "../auth/middleware";
import { readSessionFromContext } from "../auth/session";
import type { AppEnv } from "../env";

/**
 * The Hono context of the request an HttpApi handler serves. Handlers reuse
 * the Worker's existing functions, which read bindings, cookies and the
 * session from it, and set response headers (cookies) on it: the mount
 * copies those onto the HttpApi's response.
 */
export class WorkerRequest extends Context.Service<
  WorkerRequest,
  HonoContext<AppEnv>
>()("core/WorkerRequest") {}

/** Fails the call with `{ ok: false, error: { code, message } }`. */
export const fail = (code: ApiFailureCode, message: string) =>
  Effect.fail(apiFailure(code, message));

/**
 * Runs one of the Worker's async functions. An error it throws that carries
 * an API code and status (sign-in, OIDC and SAML errors) becomes that
 * failure; anything else is logged and answered as INTERNAL_ERROR, as the
 * Hono app's `onError` does.
 */
export const run = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: (cause) => cause }).pipe(
    Effect.catch(failThrown)
  );

/** What `run` answers for an error the function threw. */
export function failThrown(cause: unknown) {
  const known = knownFailure(cause);

  if (known) return Effect.fail(known);
  console.error(cause);

  return fail("INTERNAL_ERROR", "Something went wrong");
}

/** Hooks for errors with an API code, registered by the modules that throw them. */
const translators: ((cause: unknown) => ApiFailure | undefined)[] = [];

export function translateErrors(
  translate: (cause: unknown) => ApiFailure | undefined
) {
  translators.push(translate);
}

function knownFailure(cause: unknown) {
  for (const translate of translators) {
    const failure = translate(cause);

    if (failure) return failure;
  }

  return undefined;
}

/** The signed-in person (cookie session), or UNAUTHORIZED. Sets the session on the context. */
export const requireSession = Effect.gen(function* () {
  const c = yield* WorkerRequest;
  const session = yield* run(() => readSessionFromContext(c));

  if (!session) return yield* fail("UNAUTHORIZED", "Sign in is required");
  setSessionContext(c, session);

  return session;
});

/** A value as JSON carries it: undefined keys gone, Dates as strings. For `Schema.Unknown` fields. */
export const plainJson = <T>(value: T) => {
  // A JSON round trip, not structuredClone, which would keep both.
  const text = JSON.stringify(value);
  const plain: unknown = JSON.parse(text);

  return plain;
};

/**
 * The request's Hono context inside an HttpApi middleware. It arrives with
 * the web handler call (mount.ts), outside the middleware's declared
 * requirements.
 */
export const middlewareRequest =
  // SAFETY: mount.ts passes WorkerRequest with every request it serves, and
  // middlewares run within that call.
  Effect.service(WorkerRequest) as Effect.Effect<HonoContext<AppEnv>>;
