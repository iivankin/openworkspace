import { Effect, Schema } from "effect";
import { Command, Router } from "effect/ui";

import type { AppRoute } from "../routes.ts";

/** A route whose page reads `?dialog=`. */
const WithDialog = Schema.Struct({
  search: Schema.Struct({ dialog: Schema.optional(Schema.String) }),
});

/**
 * Opens a page's dialog, or closes it (null): the URL's `?dialog=`, which
 * every core page has. Each is a step of its own, so Back undoes it, and a
 * link opens the page with the dialog. The page reads it with `dialogOf`.
 */
export class StepDialog extends Command.Service<StepDialog>()("ui/StepDialog", {
  args: { dialog: Schema.NullOr(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ dialog }) => {
        const { route } = router.location();

        // Already where it should be: a save landing after Back closed its
        // dialog (or left the page) adds no entry.
        const open = Schema.is(WithDialog)(route)
          ? (route.search.dialog ?? null)
          : null;

        if (open === dialog) return Effect.void;

        return router
          .patchSearch(
            route,
            { dialog: dialog ?? undefined },
            { history: "push" }
          )
          .pipe(Effect.asVoid);
      };
    })
  );
}

/** The dialog the URL opens on `route` (`?dialog=`), or null. */
export const dialogOf = (route: AppRoute) => route.search.dialog ?? null;
