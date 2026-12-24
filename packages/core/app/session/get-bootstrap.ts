import { CoreApi } from "@open-workspace/core/shared/api";
import { Effect, Layer, Schedule, Schema } from "effect";
import { HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { AsyncResult } from "effect/reactivity";
import { Query, UiHttpApi } from "effect/ui";

import { CoreClient } from "../services/core-client.ts";

/** Everything that depends on who is signed in carries this tag. */
export const SessionTag = Query.Tag("session");

/**
 * The address the app opened at (`search` with its "?", or ""). The session
 * check carries it, so modules add what that first screen shows; it stays
 * the check's key for the app's life, so navigating doesn't check again.
 */
export const AppEntry = Schema.Struct({
  path: Schema.String,
  search: Schema.String,
});

export type AppEntry = typeof AppEntry.Type;

/**
 * GET /api/bootstrap: whether the workspace is set up, who is signed in, and
 * the workspace's name and logo. The shell watches it; signing in or out
 * invalidates `SessionTag`.
 */
export class GetBootstrap extends UiHttpApi.QueryService<GetBootstrap>()(
  "session/GetBootstrap",
  {
    api: CoreApi,
    client: CoreClient,
    group: "session",
    endpoint: "bootstrap",
    staleTime: "15 seconds",
    // Just signed in where sessions must be bound to the device: ask again
    // every second until the browser has bound it (or the server says it won't).
    refetchInterval: (result) =>
      AsyncResult.isSuccess(result) && result.value.deviceBinding === "pending"
        ? "1 second"
        : undefined,
    tags: [SessionTag],
  }
) {}

/** When this page last signed out, or null: a check that fails after it doesn't bring the account back. */
export class GetSignedOutAt extends Query.Service<GetSignedOutAt>()(
  "session/GetSignedOutAt",
  { args: {}, success: Schema.NullOr(Schema.Number), staleTime: "Infinity" }
) {
  static readonly layer = this.toLayer(() => Effect.succeed(null));
}

/**
 * The core client the shell's session check uses: a dropped connection or a
 * server that answers 5xx is tried twice more before the check fails.
 */
export const BootstrapClientLayer = Layer.effect(
  CoreClient,
  HttpApiClient.make(CoreApi, {
    transformClient: HttpClient.retryTransient({
      times: 2,
      schedule: Schedule.exponential("200 millis"),
    }),
  })
);
