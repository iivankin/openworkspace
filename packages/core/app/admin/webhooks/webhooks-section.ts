import type { Html } from "effect/ui/html";

import type { AreaContext, AreaView } from "../../modules/area.ts";
import { lazyFallback } from "../../ui/code-load-failed.ts";
import { preloadedLazy } from "../../ui/preloaded-lazy.ts";

const WebhooksPage = preloadedLazy("WebhooksPage", () =>
  import("./webhooks-page.ts").then((m) => m.WebhooksPage)
);

/** Administration → Webhooks: the list, with `new` or an endpoint's id open in the editor. */
export const WebhooksSection: AreaView<
  AreaContext & { readonly id: string | null }
> = <M>(h: Html.H<M>, context: AreaContext & { readonly id: string | null }) =>
  WebhooksPage(h, {
    key: "webhooks",
    props: { id: context.id },
    fallback: lazyFallback(h, 3),
  });
