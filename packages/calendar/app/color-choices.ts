import type { Html } from "effect/ui/html";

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

/** A calendar's color, picked from the eight; `labelledBy` is the id of its label. */
export const ColorChoices = <M>(
  h: Html.H<M>,
  options: {
    readonly labelledBy: string;
    readonly value: CalendarColor;
    readonly disabled?: boolean;
    readonly onPick: (color: CalendarColor) => M;
  }
) =>
  h.div
    .class("cal-colors")
    .attrs({ role: "radiogroup", "aria-labelledby": options.labelledBy })
    .children(
      calendarColors.map((color) =>
        h.button
          .key(color)
          .class("cal-color", color)
          .attrs({
            type: "button",
            role: "radio",
            "aria-checked": options.value === color ? "true" : "false",
            "aria-disabled": options.disabled === true ? "true" : undefined,
            "aria-label": colorNames[color],
          })
          .on("click", options.onPick(color))
      )
    );
