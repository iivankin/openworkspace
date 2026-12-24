import { Effect } from "effect";
import { Command, Router } from "effect/ui";

/** Far more than letting a block go takes; one that stays belongs to someone else. */
const TURNS = 100;

/**
 * Runs a navigation the composer held, once nothing blocks it. The composer's
 * own block goes with the Model that needed it, but not always before that
 * update's Commands start: a retry at once could still be stopped by it, with
 * nobody left to hear of it, and Back would silently do nothing.
 */
export class RetryNavigation extends Command.Service<RetryNavigation>()(
  "mail/RetryNavigation",
  { args: { attempt: Router.Attempt }, success: Router.Outcome }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ attempt }) =>
        Effect.gen(function* () {
          for (let turn = 0; turn < TURNS && router.blocked(); turn++) {
            yield* Effect.yieldNow;
          }

          return yield* router.retry(attempt);
        });
    })
  );
}
