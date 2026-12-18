import { Context } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

import type { SessionUser } from "./core-api.ts";
import { ApiFailure } from "./failure.ts";

/** Who a request is from, for handlers behind `Authenticated`. */
export class CurrentUser extends Context.Service<
  CurrentUser,
  {
    readonly user: SessionUser;
    /** A browser session (cookie) or an app's OAuth access token (MCP). */
    readonly authKind: "session" | "oauth";
    /** For an OAuth token, the scopes it may still use; empty for sessions. */
    readonly scopes: readonly string[];
    readonly sessionId: string;
  }
>()("core/CurrentUser") {}

/**
 * The OAuth scopes that let an app (MCP client) call an endpoint:
 * `{ allOf }` needs every one, `{ anyOf }` one of them. An endpoint without
 * this annotation refuses OAuth tokens; browser sessions aren't affected.
 *
 * ```ts
 * HttpApiEndpoint.get("state", "/api/admin/state", { ... }).annotate(OAuthScope, { allOf: [PEOPLE_READ_SCOPE] })
 * ```
 */
export const OAuthScope = Context.Reference<
  | { readonly allOf: readonly string[] }
  | { readonly anyOf: readonly string[] }
  | null
>("core/OAuthScope", { defaultValue: () => null });

/**
 * Signed in with a session cookie, or with an OAuth token whose scopes reach
 * the endpoint. Provides `CurrentUser`. Add to a group with `.middleware(Authenticated)`.
 */
export class Authenticated extends HttpApiMiddleware.Service<
  Authenticated,
  { provides: CurrentUser }
>()("core/Authenticated", { error: ApiFailure }) {}
