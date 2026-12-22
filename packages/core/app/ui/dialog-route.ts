import { Effect, Schema } from "effect";
import { Command, Router } from "effect/ui";

import type { AppRoute } from "../routes.ts";

/** The query keys that open something over a page: a dialog, the finder. */
type StepKey = "dialog" | "find";

/** A route whose page reads `?dialog=` and `?find=`. */
const WithSteps = Schema.Struct({
  search: Schema.Struct({
    dialog: Schema.optional(Schema.String),
    find: Schema.optional(Schema.String),
  }),
});

/**
 * The history entry each key's opening pushed, per Router, by its index and
 * URL: closing from that entry goes Back to the page under it, so Back
 * afterwards doesn't open it again (iOS's swipe and the back button land on
 * the page before). After Back and a new page, another entry has the same
 * index; its URL tells it apart, and closing there stays put.
 */
type Pushed = { readonly index: number; readonly url: string };

const openedAt = new WeakMap<object, Map<StepKey, Pushed>>();

const step = (
  router: Router.Router,
  key: StepKey,
  value: string | undefined
) => {
  const { route, index, url } = router.location();
  const pushed = openedAt.get(router) ?? new Map<StepKey, Pushed>();

  openedAt.set(router, pushed);

  // Already where it should be: a save landing after Back closed its
  // dialog (or left the page) adds no entry.
  const open = Schema.is(WithSteps)(route) ? route.search[key] : undefined;

  if (open === value) return Effect.void;

  if (value === undefined) {
    const entry = pushed.get(key);
    const back = entry?.index === index && entry.url === url;

    pushed.delete(key);

    return back
      ? router.back.pipe(Effect.asVoid)
      : // Opened by a link or reached through history: the page takes its place.
        router
          .patchSearch(route, { [key]: undefined }, { history: "replace" })
          .pipe(Effect.asVoid);
  }

  // Switching one dialog for another (or typing in the finder) replaces
  // the entry: closing still goes Back once.
  if (open !== undefined) {
    const entry = pushed.get(key);

    return router
      .patchSearch(route, { [key]: value }, { history: "replace" })
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (entry?.index === index && entry.url === url) {
              pushed.set(key, { index, url: router.location().url });
            }
          })
        ),
        Effect.asVoid
      );
  }

  return router.patchSearch(route, { [key]: value }, { history: "push" }).pipe(
    Effect.tap((outcome) =>
      Effect.sync(() => {
        if (outcome === "navigated") {
          const { index: at, url: where } = router.location();

          pushed.set(key, { index: at, url: where });
        }
      })
    ),
    Effect.asVoid
  );
};

/**
 * Opens a page's dialog, or closes it (null): the URL's `?dialog=`, which
 * every core page has. Opening is a step of its own, so Back closes it, and
 * a link opens the page with the dialog; closing goes Back to the page, so
 * Back afterwards doesn't open it again. The page reads it with `dialogOf`.
 */
export class StepDialog extends Command.Service<StepDialog>()("ui/StepDialog", {
  args: { dialog: Schema.NullOr(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ dialog }) => step(router, "dialog", dialog ?? undefined);
    })
  );
}

/**
 * Opens the finder with `text`, or closes it (undefined): the URL's
 * `?find=`, a step like a dialog's. Typing in it replaces the entry.
 */
export class StepFind extends Command.Service<StepFind>()("ui/StepFind", {
  args: { text: Schema.optional(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ text }) => step(router, "find", text);
    })
  );
}

/** The dialog the URL opens on `route` (`?dialog=`), or null. */
export const dialogOf = (route: AppRoute) => route.search.dialog ?? null;
