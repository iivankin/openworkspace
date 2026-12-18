import { Component } from "effect/ui";
import type { Html } from "effect/ui/html";

import "../styles/access.css";

import { accessFallback } from "../access/access-card.ts";
import type { AreaContext, AreaView } from "../modules/area.ts";

const SharePage = Component.lazy("SharePage", () =>
  import("./share-page.ts").then((m) => m.SharePage)
);

/**
 * /share, where the OS share sheet lands (the manifest's share_target,
 * through sw.js): the modules' share targets that take what was shared, or
 * straight to the only one.
 */
export const ShareArea: AreaView<AreaContext> = <M>(
  h: Html.H<M>,
  context: AreaContext
) =>
  SharePage(h, {
    props: { logoUrl: context.logoUrl },
    fallback: accessFallback(h),
  });
