import { CoreApi } from "@open-workspace/core/shared/api";
import { Context, Layer } from "effect";
import { HttpApiClient } from "effect/http-api";

/** The core API's typed client. Needs an `HttpClient` from the entry. */
export class CoreClient extends Context.Service<
  CoreClient,
  HttpApiClient.ForApi<typeof CoreApi>
>()("core/CoreClient") {
  static readonly layer = Layer.effect(CoreClient, HttpApiClient.make(CoreApi));
}
