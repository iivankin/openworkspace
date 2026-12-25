import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { CopyButton } from "../../ui/copy-button.ts";
import { dateLocale } from "../../ui/date-locale.ts";

const timeFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** The link is shown once, so it is brought into sight when it appears. */
const ShowLink = Mount.make(
  "admin/ShowLink",
  { args: {} },
  (card: HTMLElement) =>
    Effect.sync(() => card.scrollIntoView({ block: "nearest" })).pipe(
      Effect.as(Component.noop)
    )
);

/**
 * A one-time link to share with someone over a channel you trust: an
 * invitation (sets up their first passkey) or a recovery link (adds one to
 * an account that lost its own). Shown once; a new link ends the old.
 */
export const AccessLinkCard = <M>(
  h: Html.H<M>,
  options: {
    readonly kind: "invitation" | "recovery";
    readonly url: string;
    readonly expiresAt: string;
    readonly recipient: string;
  }
) =>
  h.section
    .class("card3 access-link")
    .onMount(ShowLink({}))
    .attr(
      "aria-label",
      options.kind === "invitation" ? "Invitation link" : "Recovery link"
    )
    .children(
      h.dl.class("facts").children(
        h.div.children(
          h.dt(
            options.kind === "invitation"
              ? `Invitation for ${options.recipient}`
              : `Recovery link for ${options.recipient}`
          ),
          h.dd.children(
            h.input.class("link-value code").attrs({
              readonly: "",
              value: options.url,
              "aria-label":
                options.kind === "invitation"
                  ? "Invitation link"
                  : "Recovery link",
            })
          ),
          CopyButton(h, {
            key: `copy-${options.url}`,
            props: { text: options.url, label: `Copy ${options.kind} link` },
          })
        )
      ),
      h.p
        .class("help access-link-help")
        .children(
          `Works once, until ${timeFormat.format(new Date(options.expiresAt))}. Send it over a channel you trust: whoever opens it can set up a passkey for this account.`
        )
    );
