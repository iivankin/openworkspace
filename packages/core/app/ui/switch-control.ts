import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

/**
 * The app's switch. It's named by the `<label>` around it, or by `label` or
 * `labelledBy` (the id of what names it), as beside a line of help.
 */
export const SwitchControl = <M>(
  h: Html.H<M>,
  options: {
    readonly checked: boolean;
    readonly onToggle: (checked: boolean) => M;
    readonly disabled?: boolean | undefined;
    /** Keeps the focus and refuses a change, as while one is saved. */
    readonly readOnly?: boolean | undefined;
    readonly small?: boolean;
    readonly label?: string;
    readonly labelledBy?: string;
  }
) =>
  Switch(h, {
    props: {
      checked: options.checked,
      disabled: options.disabled ?? false,
      readOnly: options.readOnly ?? false,
    },
    onToggle: ({ checked }) => options.onToggle(checked),
    view: (parts) =>
      parts
        .root(
          h.button
            .class("switch", options.small === true && "switch-sm")
            .attrs({
              "aria-label": options.label,
              "aria-labelledby": options.labelledBy,
            })
        )
        .children(parts.thumb(h.span.class("thumb"))),
  });
