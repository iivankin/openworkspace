import { Context, Effect, Layer, Ref } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { D1_BOOKMARK_HEADER } from "../../shared/d1-bookmark.ts";
import { EndedSession, notingEndedSession } from "./ended-session.ts";

/**
 * The newest D1 bookmark this tab has seen (bookmarks sort by age), from a
 * response or from a realtime message about a write made elsewhere. Requests
 * carry it, so reads may use a replica yet still see every write this tab
 * has seen.
 */
export class D1Bookmark extends Context.Service<
  D1Bookmark,
  {
    /** Keeps `bookmark` when it is newer than the one kept. */
    readonly note: (bookmark: string | null | undefined) => Effect.Effect<void>;
    readonly newest: Effect.Effect<string | null>;
  }
>()("core/D1Bookmark") {
  /** One record per app: a fresh page (or a Play test) starts with none, and the server starts on the primary. */
  static readonly layer = Layer.effect(
    D1Bookmark,
    Effect.map(Ref.make<string | null>(null), (newest) => ({
      note: (bookmark) =>
        bookmark
          ? Ref.update(newest, (kept) =>
              kept === null || bookmark > kept ? bookmark : kept
            )
          : Effect.void,
      newest: Ref.get(newest),
    }))
  );
}

/**
 * The browser's HTTP client for the workspace's API: each request carries
 * the newest D1 bookmark, each response's bookmark is kept, and a refusal
 * for want of a sign-in is passed on (`EndedSession`).
 */
export const BookmarkedHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const bookmark = yield* D1Bookmark;

    return (yield* notingEndedSession(client)).pipe(
      HttpClient.mapRequestEffect((request) =>
        Effect.map(bookmark.newest, (newest) =>
          newest === null
            ? request
            : HttpClientRequest.setHeader(request, D1_BOOKMARK_HEADER, newest)
        )
      ),
      HttpClient.tap((response) =>
        bookmark.note(response.headers[D1_BOOKMARK_HEADER])
      )
    );
  })
).pipe(
  Layer.provideMerge(Layer.merge(D1Bookmark.layer, EndedSession.layer)),
  Layer.provide(FetchHttpClient.layer)
);
