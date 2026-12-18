import { HttpApiMiddleware } from "effect/http-api";

import { ApiFailure } from "./failure.ts";

/**
 * Answers params, a query or a payload that don't decode the way the Hono
 * app's zod validator did: 400 BAD_REQUEST with a readable sentence instead
 * of HttpApi's empty 400. For endpoints anyone may call; `Authenticated`
 * groups get the same from their middleware.
 */
export class ReadableInput extends HttpApiMiddleware.Service<ReadableInput>()(
  "core/ReadableInput",
  {
    error: ApiFailure,
  }
) {}
