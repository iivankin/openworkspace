import { Effect, Schema } from "effect";
import { Command, Router } from "effect/ui";

import type { AppRoute } from "../routes.ts";

/** A route with a query: its keys open something over the page (a dialog, the finder, a sheet). */
const WithSearch = Schema.Struct({
  search: Schema.Record(Schema.String, Schema.Unknown),
});

/**
 * The history entry each key's opening pushed, per Router, by its index and
 * URL: closing from that entry goes Back to the page under it, so Back
 * afterwards doesn't open it again (iOS's swipe and the back button land on
 * the page before). After Back and a new page, another entry has the same
 * index; its URL tells it apart, and closing there stays put.
 */
type Pushed = { readonly index: number; readonly url: string };

const openedAt = new WeakMap<object, Map<string, Pushed>>();

const step = (
  router: Router.Router,
  key: string,
  value: string | undefined
) => {
  const { route, index, url } = router.location();
  const pushed = openedAt.get(router) ?? new Map<string, Pushed>();

  openedAt.set(router, pushed);

  // Already where it should be: a save landing after Back closed its
  // dialog (or left the page) adds no entry.
  const open = Schema.is(WithSearch)(route) ? route.search[key] : undefined;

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

/**
 * Opens something a module keeps under a query key of its own
 * (`ClientModule.search`), or closes it (null): a step like a dialog's.
 */
export class StepSearch extends Command.Service<StepSearch>()("ui/StepSearch", {
  args: { key: Schema.String, value: Schema.NullOr(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ key, value }) => step(router, key, value ?? undefined);
    })
  );
}

/** The dialog the URL opens on `route` (`?dialog=`), or null. */
export const dialogOf = (route: AppRoute) => route.search.dialog ?? null;
