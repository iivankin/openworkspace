import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { ChevronLeft, ChevronRight } from "lucide";
import type { IconNode } from "lucide";

import { Icon } from "../components/icon.ts";
import type { HostShared } from "../modules/contract.ts";

export type SectionLink = {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly icon?: IconNode;
};

export type SectionGroup = {
  readonly label: string;
  /** A small mark before the group's name, e.g. the workspace's initial. */
  readonly mark?: string;
  readonly links: readonly SectionLink[];
  /** Listed on phones only: a desktop reaches it another way (the rail). */
  readonly phoneOnly?: boolean;
};

/**
 * Settings and Administration: a list of sections on the left of the sheet,
 * the open section on the right. On a phone the list is a screen of its own
 * with chevrons; a section has a "‹ Back" link to it.
 */
export const SectionShell = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly top?: View.Content<M, HostShared> | null;
    /** After the groups: what comes late moves none of them. */
    readonly bottom?: View.Content<M, HostShared> | null;
    readonly groups: readonly SectionGroup[];
    readonly active: string | null;
    readonly backHref: string;
  }
) =>
  h.div.class("section-body").forward((body) =>
    h.div.class("sections", options.active !== null && "in-section").children(
      h.nav
        .class("sections-nav")
        .attr("aria-label", options.title)
        .children(
          h.h2(options.title),
          options.top ?? null,
          options.groups.map((group) =>
            h.div
              .key(group.label)
              .class("sections-group", group.phoneOnly === true && "phone-only")
              .children(
                h.h4.children(
                  group.mark !== undefined &&
                    h.span.class("ws").children(group.mark),
                  group.label
                ),
                group.links.map((link) =>
                  h.a
                    .key(link.id)
                    .attrs({
                      href: link.href,
                      "aria-current":
                        link.id === options.active ? "page" : undefined,
                    })
                    .children(
                      link.icon !== undefined && Icon(h, link.icon),
                      h.span(link.label),
                      h.span.class("chev").children(Icon(h, ChevronRight))
                    )
                )
              )
          ),
          options.bottom ?? null
        ),
      h.div
        .class("sections-main")
        .children(
          h.a
            .class("sections-back")
            .attr("href", options.backHref)
            .children(Icon(h, ChevronLeft), options.title),
          body
        )
    )
  );
