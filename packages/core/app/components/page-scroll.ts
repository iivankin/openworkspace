import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

/**
 * The sheet the pages scroll in: another page opens at its top, and Back
 * finds the one it returns to where it was left. The Router does the same
 * for the window, which doesn't scroll here.
 */
export const PageScroll = Mount.makeStream(
  "components/PageScroll",
  { args: { path: Schema.String } },
  (sheet: HTMLElement, args, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        let { path } = args;
        let wentBack = false;
        const left = new Map<string, number>();

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const listening = new AbortController();
            const { signal } = listening;

            sheet.addEventListener(
              "scroll",
              () => {
                left.set(path, sheet.scrollTop);
              },
              { passive: true, signal }
            );
            // Ahead of the Router, which hears it on the window too.
            window.addEventListener(
              "popstate",
              () => {
                wentBack = true;
              },
              { capture: true, signal }
            );

            return listening;
          }),
          (listening) => Effect.sync(() => listening.abort())
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.path !== path) {
              path = next.path;
              sheet.scrollTop = wentBack ? (left.get(path) ?? 0) : 0;
            }

            wentBack = false;
          })
        );

        return yield* Effect.never;
      })
    )
);
