import type { Html } from "effect/ui/html";
import { encode } from "uqr";

/** A QR code, black on white in both themes, as cameras expect it. */
export function QrCode<M>(h: Html.H<M>, text: string, label: string) {
  const { data, size } = encode(text, { ecc: "M", border: 2 });

  const dark = data.flatMap((row, y) =>
    row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))
  );

  return h.svg
    .attrs({
      viewBox: `0 0 ${size} ${size}`,
      class: "cal-qr",
      role: "img",
      "aria-label": label,
      "shape-rendering": "crispEdges",
    })
    .children(h.path.attrs({ d: dark.join(""), fill: "#000" }));
}
