import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { RotateCw } from "lucide";

import { Icon } from "../components/icon.ts";
import { BrowserNavigation } from "../services/browser.ts";
import { LoadingRows } from "./blocks.ts";

const CodeLoadFailedMessage = UiSchema.TaggedEnum({ ClickedReload: {} });

/** Loads the page again, with the code the server has now. */
class ReloadPage extends Command.Service<ReloadPage>()("ui/ReloadPage", {
  args: {},
}) {
  static readonly layer = this.toLayer(
    BrowserNavigation.useSync((navigation) => () => navigation.reload)
  ).pipe(Layer.provide(BrowserNavigation.layerBrowser));
}

/**
 * What a lazily loaded screen shows when its code didn't load: a deploy
 * removed the chunks this tab was built with (main.ts already reloaded once),
 * or the connection dropped. A reload is the way out of both.
 */
export const CodeLoadFailedNoDeps = Html.component({
  name: "CodeLoadFailed",
  model: Schema.Null,
  message: CodeLoadFailedMessage,
}).make({
  init: () => null,
  update: {
    ClickedReload: ($) => $.run(ReloadPage.make({})),
  },
  view: (h) =>
    h.div
      .class("banner banner-warn code-load-failed")
      .attr("role", "alert")
      .children(
        h.div.children(
          h.h2.children(h.b("A new version is available")),
          h.small(
            "OpenWorkspace was updated while this page was open. Reload to continue with the new version."
          )
        ),
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .on("click", CodeLoadFailedMessage.ClickedReload())
          .children(Icon(h, RotateCw), "Reload")
      ),
});

export const CodeLoadFailed = CodeLoadFailedNoDeps.pipe(
  Component.provide(ReloadPage.layer)
);

/**
 * A `Component.lazy` child's `fallback`: rows while its code loads, and
 * `CodeLoadFailed` if it didn't load.
 *
 *     NotesPage(h, { key: "notes", fallback: lazyFallback(h) })
 */
export const lazyFallback =
  <M>(h: Html.H<M>, rows = 2) =>
  (result: Component.Lazy.Result) =>
    AsyncResult.isFailure(result)
      ? CodeLoadFailed(h, { key: "code-load-failed" })
      : LoadingRows(h, rows);
