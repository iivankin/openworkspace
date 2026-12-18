import { Context, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { Handler, Hono, Context as HonoContext } from "hono";

import { CoreApi } from "../../shared/api/core-api";
import { oauthScope, oauthScopeAnyOf } from "../auth/oauth-scopes";
import type { AppEnv } from "../env";
import { authenticatedLive } from "./authenticated";
import { CoreApiHandlers } from "./core-handlers";
import { endpointsOf } from "./endpoints";
import type { MountedApi } from "./endpoints";
import { WorkerRequest } from "./request";

export type { MountedApi } from "./endpoints";

type WebHandler = {
  readonly handler: (
    request: Request,
    context: Context.Context<never>
  ) => Promise<Response>;
};

const handlers = new WeakMap<MountedApi, WebHandler>();

function webHandler(mounted: MountedApi) {
  let web = handlers.get(mounted);

  if (!web) {
    const app = HttpApiBuilder.layer(mounted.api).pipe(
      Layer.provide([
        Layer.provide(mounted.handlers, authenticatedLive(mounted.companion)),
        HttpServer.layerServices,
      ])
    );

    // SAFETY: MountedApi pairs the API with the Layer of its group handlers,
    // which needs only CurrentUser (provided here) and WorkerRequest (passed
    // with each request); its type erases both.
    web = HttpRouter.toWebHandler(app as never, {
      disableLogger: true,
    });
    handlers.set(mounted, web);
  }

  return web;
}

export const coreMountedApi: MountedApi = {
  // SAFETY: MountedApi takes any HttpApi, whose group map doesn't fit the
  // type; core serves CoreApi only with CoreApiHandlers.
  api: CoreApi as never,
  handlers: CoreApiHandlers,
};

/**
 * Serves one request with the HttpApi, then hands its answer back through
 * Hono, so headers a handler set on the context (session cookies, Retry-After,
 * DBSC registration) are kept.
 */
async function serve(
  mounted: MountedApi,
  c: HonoContext<AppEnv>,
  pathname?: string
) {
  let request = c.req.raw;

  if (pathname !== undefined && new URL(request.url).pathname !== pathname) {
    const url = new URL(request.url);
    url.pathname = pathname;
    request = new Request(url, request);
  }

  const response = await webHandler(mounted).handler(
    request,
    Context.make(WorkerRequest, c)
  );

  return c.newResponse(response.body, response);
}

/**
 * Adds a Hono route for each endpoint of the HttpApi, ahead of the Hono
 * routes it replaces. `under: "/api"` mounts only the endpoints below /api,
 * with that prefix stripped, for the account API the MCP adapter calls
 * in-process (its paths have no /api); the request keeps its full URL.
 */
export function mountHttpApi(
  router: Hono<AppEnv>,
  options: { readonly under?: "/api"; readonly mounted?: MountedApi } = {}
) {
  const mounted = options.mounted ?? coreMountedApi;

  for (const endpoint of endpointsOf(mounted.api)) {
    // The endpoint's OAuth scopes, also as the Hono marker: a Hono guard
    // registered ahead of it (core's admin routes' `requireAuth` on
    // /api/admin/*, which a module's endpoints sit under) reads them.
    const scope = endpoint.oauthScope;

    const marker = scope
      ? "allOf" in scope
        ? oauthScope(...scope.allOf)
        : oauthScopeAnyOf(...scope.anyOf)
      : null;

    const route = (path: string, handler: Handler<AppEnv>) =>
      marker
        ? router.on(endpoint.method, path, marker, handler)
        : router.on(endpoint.method, path, handler);

    if (options.under === undefined) {
      route(endpoint.path, (c) => serve(mounted, c));
    } else if (endpoint.path.startsWith(`${options.under}/`)) {
      route(endpoint.path.slice(options.under.length), (c) =>
        serve(mounted, c, `${options.under}${new URL(c.req.url).pathname}`)
      );
    }
  }

  return router;
}
