import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { initials } from "./format.ts";

/** A logo that can't be loaded leaves the initials under it. */
const HideWhenBroken = Mount.make(
  "mail/HideBrokenLogo",
  {},
  (logo: HTMLImageElement) =>
    Effect.sync(() => {
      const hide = () => {
        logo.hidden = true;
      };

      logo.addEventListener("error", hide, { once: true });

      if (logo.complete && logo.naturalWidth === 0) hide();
    }).pipe(Effect.as(Component.noop))
);

/**
 * What a sender's round face shows: their initials, and over them their
 * domain's own logo (BIMI) when DMARC let the message have one.
 */
export const senderFace = <M>(
  h: Html.H<M>,
  name: string,
  logoUrl: string | null
) => [
  initials(name),
  logoUrl !== null &&
    h.img
      .key(logoUrl)
      .class("mx-face-logo")
      .attrs({ src: logoUrl, alt: "", draggable: "false" })
      .onMount(HideWhenBroken({})),
];
