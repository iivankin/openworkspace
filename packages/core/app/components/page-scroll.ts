import { Effect, Schema, Stream } from "effect";
import { Mount, Router } from "effect/ui";

/**
 * The sheet the pages scroll in: another page opens at its top, and Back
 * finds the one it returns to where it was left. The Router does the same
 * for the window, which doesn't scroll here.
 */
export const PageScroll = Mount.makeStream(
  "components/PageScroll",
  { args: { page: Schema.String } },
  (sheet: HTMLElement, args, changes) =>
    Stream.callback<never, never, Router.Router>(() =>
      Effect.gen(function* () {
        const router = yield* Router.Router;
        let { page } = args;
        const left = new Map<string, number>();

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const listening = new AbortController();

            sheet.addEventListener(
              "scroll",
              () => {
                left.set(page, sheet.scrollTop);
              },
              { passive: true, signal: listening.signal }
            );

            return listening;
          }),
          (listening) => Effect.sync(() => listening.abort())
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.page !== page) {
              page = next.page;
              sheet.scrollTop =
                router.location().action === "pop" ? (left.get(page) ?? 0) : 0;
            }
          })
        );

        return yield* Effect.never;
      })
    )
);
