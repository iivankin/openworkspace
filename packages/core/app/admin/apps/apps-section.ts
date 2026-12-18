import type { Html } from "effect/ui/html";

import type { AreaContext, AreaView } from "../../modules/area.ts";
import { lazyFallback } from "../../ui/code-load-failed.ts";
import { dialogOf } from "../../ui/dialog-route.ts";
import { preloadedLazy } from "../../ui/preloaded-lazy.ts";

const AppsPage = preloadedLazy("AppsPage", () =>
  import("./apps-page.ts").then((m) => m.AppsPage)
);

/** Administration → Single sign-on apps: the list, `new` (the wizard) or an app's id. */
export const AppsSection: AreaView<
  AreaContext & { readonly id: string | null }
> = <M>(h: Html.H<M>, context: AreaContext & { readonly id: string | null }) =>
  AppsPage(h, {
    key: "sso-applications",
    props: {
      id: context.id,
      admin: context.user.role === "admin",
      tab:
        context.route._tag === "AdminItem"
          ? (context.route.search.tab ?? null)
          : null,
      dialog: dialogOf(context.route),
    },
    fallback: lazyFallback(h, 3),
  });
