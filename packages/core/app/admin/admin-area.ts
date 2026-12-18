import type { Html } from "effect/ui/html";

import type { AreaContext, AreaView } from "../modules/area.ts";
import { lazyFallback } from "../ui/code-load-failed.ts";
import { preloadedLazy } from "../ui/preloaded-lazy.ts";

/** Administration loads on its own, the first time someone opens it. */
const AdminPage = preloadedLazy("AdminPage", () =>
  import("./admin-page.ts").then((module) => module.AdminPage)
);

/**
 * Administration: /admin opens the first section the person may see,
 * /admin/:section a section, /admin/:section/:id a record in it (a person,
 * a team, an app). People, teams, single sign-on apps, webhooks, connected
 * apps, branding, backups, and modules' sections.
 */
export const AdminArea: AreaView<AreaContext> = <M>(
  h: Html.H<M>,
  context: AreaContext
) => {
  const { route } = context;

  const section =
    route._tag === "AdminSection" || route._tag === "AdminItem"
      ? route.params.section
      : null;

  const id = route._tag === "AdminItem" ? route.params.id : null;

  return AdminPage(h, {
    key: "admin",
    props: {
      route,
      path: context.path,
      search: context.search,
      dialog: context.dialog,
      origin: context.origin,
      now: context.now,
      user: context.user,
      workspaceName: context.workspaceName,
      logoUrl: context.logoUrl,
      seeds: context.seeds,
      section,
      id,
    },
    fallback: (result) =>
      h.div.class("page").children(lazyFallback(h, 4)(result)),
  });
};
