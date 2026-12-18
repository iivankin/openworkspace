import type { Html } from "effect/ui/html";
import { RotateCw } from "lucide";

import { Icon } from "../components/icon.ts";

/**
 * Over data that is still shown after its refresh failed: what couldn't be
 * refreshed, and Retry. What the person was editing stays as it was.
 */
export const RefreshFailed = <M>(
  h: Html.H<M>,
  options: {
    readonly message: string;
    readonly busy: boolean;
    readonly onRetry: M;
  }
) =>
  h.div
    .class("banner banner-warn")
    .attr("role", "alert")
    .children(
      h.div.children(
        h.b(options.message),
        h.small("What's shown may be out of date.")
      ),
      h.button
        .class("btn btn-quiet btn-sm")
        .attr("type", "button")
        .disabled(options.busy)
        .on("click", options.onRetry)
        .children(Icon(h, RotateCw), "Retry")
    );
