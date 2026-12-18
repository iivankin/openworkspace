import { Context, Effect, Layer } from "effect";

import {
  DeploymentManaged,
  RejectDeploymentManaged,
} from "../../shared/api/deployment-managed";
import { rejectDeploymentManaged } from "../admin/managed-apps";
import { honoGuard } from "./admin-access";
import { middlewareRequest } from "./request";

/** `RejectDeploymentManaged`'s implementation: the Hono app's `rejectDeploymentManaged` guard. */
export const RejectDeploymentManagedLive = Layer.succeed(
  RejectDeploymentManaged
)(
  RejectDeploymentManaged.of((httpEffect, { endpoint }) =>
    Effect.gen(function* () {
      const kind = Context.get(endpoint.annotations, DeploymentManaged);

      if (kind !== null) {
        const c = yield* middlewareRequest;

        yield* honoGuard(c, rejectDeploymentManaged(kind));
      }

      return yield* httpEffect;
    })
  )
);
