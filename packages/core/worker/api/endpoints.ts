import { Context } from "effect";
import type { Layer } from "effect";
import { HttpApi } from "effect/http-api";

import { OAuthScope } from "../../shared/api/auth";
import type { SessionCompanion } from "../auth/session";

/**
 * An HttpApi and the Layer of its group handlers. Core's own, and each
 * module's (`WorkspaceModule.httpApi`). Handlers may require `WorkerRequest`
 * and `CurrentUser` (behind `Authenticated`); everything else they need is
 * provided in the Layer.
 */
export type MountedApi = {
  readonly api: HttpApi.Top;
  readonly handlers: Layer.Layer<never, never, unknown>;
  /**
   * A statement to run in the session lookup's D1 batch (as Hono's
   * `requireAuthWith(companion)`); its rows are on `c.get("authCompanion")`.
   */
  readonly companion?: SessionCompanion;
};

/** Every endpoint's method, path, and the OAuth scopes it declares (`OAuthScope`). */
export function endpointsOf(api: HttpApi.Top) {
  const endpoints: {
    readonly method: string;
    readonly path: string;
    readonly oauthScope: (typeof OAuthScope)["Service"];
  }[] = [];

  HttpApi.reflect(api, {
    onGroup: () => {},
    onEndpoint: ({ endpoint }) =>
      endpoints.push({
        method: endpoint.method,
        path: endpoint.path,
        oauthScope: Context.get(endpoint.annotations, OAuthScope),
      }),
  });

  return endpoints;
}
