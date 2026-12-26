import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import { makeRadioGroup } from "effect/ui/kit";

import { calendarColors } from "../shared/module";
import type { CalendarColor } from "../shared/module";

const colorNames: Record<CalendarColor, string> = {
  c1: "Blue",
  c2: "Orange",
  c3: "Green",
  c4: "Purple",
  c5: "Grey",
  c6: "Yellow",
  c7: "Red",
  c8: "Teal",
};

const ColorRadioGroup = makeRadioGroup({
  value: Schema.Literals(calendarColors),
});

const items = calendarColors.map((value) => ({ value }));

/** A calendar's color, picked from the eight; `labelledBy` is the id of its label. */
export const ColorChoices = <M>(
  h: Html.H<M>,
  options: {
    readonly labelledBy: string;
    readonly value: CalendarColor;
    /** A pick is being saved: another waits. */
    readonly busy?: boolean;
    readonly onPick: (color: CalendarColor) => M;
  }
) =>
  ColorRadioGroup(h, {
    key: "color",
    // Read-only while it saves, not disabled: it would lose focus.
    props: { value: options.value, items, readOnly: options.busy ?? false },
    onEmit: { Picked: ({ value }) => options.onPick(value) },
    view: (group) =>
      group
        .root(
          h.div.class("cal-colors").attr("aria-labelledby", options.labelledBy)
        )
        .children(
          calendarColors.map((color) =>
            group
              .radio({ element: h.button.key(color), value: color })
              .class("cal-color", color)
              .attr("aria-label", colorNames[color])
          )
        ),
  });
