import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

/**
 * A query's result as a screen shows it: what had loaded stays when a later
 * refresh of it fails, rather than the screen (and what is being written on
 * it) giving way to an error. `keep` says which failures may be passed over;
 * by default all.
 */
export const keepLoaded = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  keep: (error: Option.Option<E>) => boolean = () => true
) =>
  AsyncResult.isFailure(result) &&
  Option.isSome(result.previousSuccess) &&
  keep(AsyncResult.error(result))
    ? result.previousSuccess.value
    : result;
