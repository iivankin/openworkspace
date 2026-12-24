import { Context, Effect, Layer, PubSub, Stream } from "effect";
import { HttpClient } from "effect/http";

/**
 * The workspace refused a request because no one is signed in (401): the
 * session ended elsewhere (signed out on another device, or expired). The
 * Shell checks the session again and shows the sign-in.
 */
export class EndedSession extends Context.Service<
  EndedSession,
  {
    readonly note: Effect.Effect<void>;
    readonly refusals: Stream.Stream<null>;
  }
>()("core/EndedSession") {
  static readonly layer = Layer.effect(
    EndedSession,
    // Requests refused together are one refusal.
    Effect.map(PubSub.sliding<null>(1), (refused) => ({
      note: Effect.asVoid(PubSub.publish(refused, null)),
      refusals: Stream.fromPubSub(refused),
    }))
  );
}

/** Tells `EndedSession` when the workspace answers 401. */
export const notingEndedSession = (client: HttpClient.HttpClient) =>
  Effect.map(EndedSession, (ended) =>
    client.pipe(
      HttpClient.tap((response) =>
        response.status === 401 ? ended.note : Effect.void
      )
    )
  );
