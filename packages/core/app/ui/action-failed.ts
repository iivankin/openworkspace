import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

/** The button that failed may be far below: the answer comes into sight when it appears. */
const ShowFailure = Mount.make(
  "ui/ShowFailure",
  { args: {} },
  (banner: HTMLElement) =>
    Effect.sync(() => banner.scrollIntoView({ block: "nearest" })).pipe(
      Effect.as(Component.noop)
    )
);

/** What the person asked for didn't happen, and why; a dialog's title already says what, so it gives none. */
export const ActionFailed = <M>(
  h: Html.H<M>,
  options: { readonly title?: string; readonly message: string }
) =>
  h.div
    .key("action-failed")
    .class("banner banner-warn")
    .attr("role", "alert")
    .onMount(ShowFailure({}))
    .children(
      h.div.children(
        options.title !== undefined && h.b(options.title),
        h.small(options.message)
      )
    );
