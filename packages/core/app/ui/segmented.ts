import type { Html } from "effect/ui/html";
import { RadioGroup } from "effect/ui/kit";

/** One choice of a few, side by side; the arrow keys pick too. */
export const Segmented = <M, V extends string>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    /** Its name for a screen reader, or the id of the label on the page. */
    readonly label?: string;
    readonly labelledBy?: string;
    readonly value: V;
    readonly choices: readonly (readonly [value: V, label: string])[];
    readonly disabled?: boolean;
    readonly onPick: (value: V) => M;
  }
) =>
  RadioGroup(h, {
    key: options.key,
    props: {
      value: options.value,
      items: options.choices.map(([value]) => ({ value })),
      disabled: options.disabled ?? false,
    },
    onEmit: {
      Picked: ({ value: picked }) =>
        options.onPick(
          options.choices.find(([value]) => value === picked)?.[0] ??
            options.value
        ),
    },
    view: (group) =>
      group
        .root(
          h.div.class("segm").attrs({
            "aria-label": options.label,
            "aria-labelledby": options.labelledBy,
          })
        )
        .children(
          options.choices.map(([value, label]) =>
            group.radio({ element: h.button.key(value), value }).children(label)
          )
        ),
  });
