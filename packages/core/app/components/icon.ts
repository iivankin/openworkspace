import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

/**
 * A Lucide icon (the `lucide` package's icon nodes), drawn inline at the
 * size and colour of its text. Import icons by name from "lucide" at the
 * call site: `Icon(h, Mail)`. Brand marks use their official paths instead.
 */
export const Icon = <M>(h: Html.H<M>, node: IconNode, label?: string) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      class: "icon",
      role: label === undefined ? undefined : "img",
      "aria-label": label,
      "aria-hidden": label === undefined ? "true" : undefined,
    })
    .children(
      node.map(([tag, attrs]) => svgElement(h, tag).attrs(stringAttrs(attrs)))
    );

function stringAttrs(attrs: Record<string, string | number | undefined>) {
  const out: Record<string, string> = {};

  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && key !== "key") out[key] = String(value);
  }

  return out;
}

function svgElement<M>(h: Html.H<M>, tag: string) {
  switch (tag) {
    case "circle": {
      return h.circle;
    }

    case "rect": {
      return h.rect;
    }

    case "line": {
      return h.line;
    }

    case "polyline": {
      return h.polyline;
    }

    case "polygon": {
      return h.polygon;
    }

    case "ellipse": {
      return h.ellipse;
    }

    default: {
      return h.path;
    }
  }
}
