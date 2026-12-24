import type { Html } from "effect/ui/html";

import { textLinks } from "./text-links.ts";

/** Plain text someone wrote, with the web addresses in it as links (`.children(...linkedText(h, text))`). */
export function linkedText<M>(h: Html.H<M>, text: string) {
  const parts = [];
  let last = 0;

  for (const { index, url } of textLinks(text)) {
    parts.push(
      text.slice(last, index),
      h.a
        .attrs({ href: url, target: "_blank", rel: "noopener noreferrer" })
        .children(url)
    );
    last = index + url.length;
  }

  parts.push(text.slice(last));

  return parts;
}
