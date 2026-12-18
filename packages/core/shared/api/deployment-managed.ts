import { Context } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

import { ApiFailure } from "./failure.ts";

/**
 * Which kind of record an endpoint's `:id` names, where records declared in
 * alchemy.run.ts are read-only: a call to it answers 409 CONFLICT
 * ("This is declared in alchemy.run.ts; change it there and deploy").
 */
export const DeploymentManaged = Context.Reference<
  "oidc" | "saml" | "webhook" | null
>("core/DeploymentManaged", {
  defaultValue: () => null,
});

/**
 * Refuses `DeploymentManaged` endpoints for declared records, before the
 * payload is read, as the Hono router did. Add before `AdminAccess`:
 * `.middleware(RejectDeploymentManaged).middleware(AdminAccess).middleware(Authenticated)`.
 */
export class RejectDeploymentManaged extends HttpApiMiddleware.Service<RejectDeploymentManaged>()(
  "core/RejectDeploymentManaged",
  { error: ApiFailure }
) {}
