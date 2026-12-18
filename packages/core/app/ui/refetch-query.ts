import { Effect } from "effect";
import { Command, Component } from "effect/ui";
import type { Query } from "effect/ui";

/**
 * The Retry under a query that couldn't be loaded: a Command that
 * invalidates `query`, so it loads again. `h.isRunning` on it shows the
 * Retry as busy.
 */
export const RefetchQuery = <const Name extends string>(
  name: Name,
  query: { invalidate(): Effect.Effect<void, never, Query.Cache> }
) =>
  Command.make(name, {}, () => Effect.as(query.invalidate(), Component.noop));
