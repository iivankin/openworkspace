import { Context } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

import { ApiFailure } from "./failure.ts";

/**
 * Administration's guard, after `Authenticated`: the caller may open the
 * section the path names (administrators, or members with its permission;
 * the overview filters itself), and, for an endpoint that names a person
 * (`AdminTarget`), may act on that person. A payload that doesn't decode is
 * answered with a readable BAD_REQUEST. Add to admin groups with
 * `.middleware(AdminAccess).middleware(Authenticated)` (the last runs first).
 */
export class AdminAccess extends HttpApiMiddleware.Service<AdminAccess>()(
  "core/AdminAccess",
  {
    error: ApiFailure,
  }
) {}

/** The path parameter naming the person an admin endpoint acts on, e.g. "id". */
export const AdminTarget = Context.Reference<string | null>(
  "core/AdminTarget",
  { defaultValue: () => null }
);
