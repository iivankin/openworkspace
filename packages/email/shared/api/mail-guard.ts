import { ApiFailure } from "@open-workspace/core/shared/api";
import { HttpApiMiddleware } from "effect/http-api";

/**
 * The checks the Hono routes ran ahead of zod, by endpoint: the permission
 * or administrator guard the route declared (worker/api/mail-guard.ts), then
 * a payload, query or params that don't decode answered with the readable
 * 400 the zod validator gave. Add after `Authenticated` with
 * `.middleware(MailGuard).middleware(Authenticated)` (the last runs first).
 */
export class MailGuard extends HttpApiMiddleware.Service<MailGuard>()(
  "mail/MailGuard",
  { error: ApiFailure }
) {}
