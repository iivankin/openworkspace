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
 * The history entry each key's opening pushed, per Router: closing from that
 * entry goes Back to the page under it, so Back afterwards doesn't open it
 * again (iOS's swipe and the back button land on the page before).
 */
const openedAt = new WeakMap<object, Map<StepKey, number>>();

const step = (
  router: Router.Router,
  key: StepKey,
  value: string | undefined
) => {
  const { route, index } = router.location();
  const pushed = openedAt.get(router) ?? new Map<StepKey, number>();

  openedAt.set(router, pushed);

  // Already where it should be: a save landing after Back closed its
  // dialog (or left the page) adds no entry.
  const open = Schema.is(WithSteps)(route) ? route.search[key] : undefined;

  if (open === value) return Effect.void;

  if (value === undefined) {
    const back = pushed.get(key) === index;

    pushed.delete(key);

    return back
      ? router.back.pipe(Effect.asVoid)
      : // Opened by a link or reached through history: the page takes its place.
        router
          .patchSearch(route, { [key]: undefined }, { history: "replace" })
          .pipe(Effect.asVoid);
  }

  // Switching one dialog for another replaces it: closing still goes Back once.
  if (open !== undefined) {
    return router
      .patchSearch(route, { [key]: value }, { history: "replace" })
      .pipe(Effect.asVoid);
  }

  return router.patchSearch(route, { [key]: value }, { history: "push" }).pipe(
    Effect.tap((outcome) =>
      Effect.sync(() => {
        if (outcome === "navigated") pushed.set(key, router.location().index);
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
