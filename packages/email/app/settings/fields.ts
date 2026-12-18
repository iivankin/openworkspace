/** Small view helpers the mail settings and administration forms share. */
import type { HostShared } from "@open-workspace/core/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

/** A labelled switch on a row: what it does, a line under it, the switch on the right. */
export const SwitchRow = <M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly detail?: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: (checked: boolean) => M;
  }
) =>
  Switch(h, {
    props: { checked: options.checked, disabled: options.disabled ?? false },
    onToggle: ({ checked }) => options.onToggle(checked),
    view: (parts) =>
      h.div
        .class("check-row")
        .children(
          h.span
            .class("grow")
            .children(
              h.b.id(`${options.id}-label`).children(options.label),
              options.detail !== undefined && h.small(options.detail)
            ),
          parts
            .root(
              h.button
                .class("switch")
                .attr("aria-labelledby", `${options.id}-label`)
            )
            .children(parts.thumb(h.span.class("thumb")))
        ),
  });

/** A card's header: icon, title, the line under it, and an action on the right. */
export const CardHeader = <M>(
  h: Html.H<M>,
  options: {
    readonly icon: View.Content<M, HostShared>;
    readonly title: string;
    readonly detail?: string;
    readonly action?: View.Content<M, HostShared> | false | null;
  }
) =>
  h.header.children(
    h.span.class("ic2").children(options.icon),
    h.div
      .class("grow")
      .children(
        h.b(options.title),
        options.detail !== undefined &&
          options.detail !== "" &&
          h.small(options.detail)
      ),
    options.action ?? null
  );

/** A short, stable key for content, so a read-only editor restarts when it changes. */
export function contentKey(text: string) {
  let hash = 5381;

  for (let index = 0; index < text.length; index++) {
    hash = (hash * 33) ^ text.charCodeAt(index);
  }

  return `${text.length}-${(hash >>> 0).toString(36)}`;
}
