import type { SessionUser } from "@open-workspace/core/shared/api";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Building2, House, Search } from "lucide";
import type { IconNode } from "lucide";

import { avatarPath } from "../../shared/avatar.ts";
import type { HostShared } from "../modules/contract.ts";
import { Avatar } from "./avatar.ts";
import { Brand } from "./brand.ts";
import { Icon } from "./icon.ts";
import { PageScroll } from "./page-scroll.ts";

/** One place in the rail: a module's app, or Home. */
export type RailItem<M> = {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly icon: IconNode;
  /** A count or mark drawn on the icon (a module's `app.badge`). */
  readonly badge?: View.Content<M, HostShared> | null;
};

/**
 * The app frame: one glass island on the left (desktop) or a floating tab
 * bar (phone), and the page on a white sheet. The rail is the same on every
 * page: logo, search, the apps, Administration for those who manage
 * something, and your photo, which opens your account.
 */
export const IslandLayout = <M>(
  h: Html.H<M>,
  options: {
    readonly active: string;
    /** The page's path, and what is searched for on it: another one opens at its top. */
    readonly page: string;
    readonly user: SessionUser;
    readonly logoUrl: string | null;
    /** Whether the person manages some of the workspace: Administration sits above the photo (desktop). */
    readonly admin: boolean;
    readonly items: readonly RailItem<M>[];
    /**
     * Where the logo leads: Home, or the first app when Home has too little
     * to show (then the rail has no Home, and the phone's tab bar gets your
     * account in its place).
     */
    readonly home: { readonly shown: boolean; readonly href: string };
    readonly onSearch: M;
  }
) => {
  const items: readonly RailItem<M>[] = options.home.shown
    ? [{ id: "home", label: "Home", href: "/", icon: House }, ...options.items]
    : options.items;

  const photo =
    options.user.avatarId === null
      ? null
      : avatarPath(options.user.id, options.user.avatarId, 128);

  return h.main
    .class("sheet")
    .attr("id", "main")
    .onMount(PageScroll({ page: options.page }))
    .forward((sheet) =>
      h.div.class("frame").children(
        h.nav
          .class("rail island")
          .attr("aria-label", "Apps")
          .children(
            h.a
              .class("rail-logo")
              // Without Home it repeats the first app's link: kept out of the tab order and the accessibility tree.
              .attrs(
                options.home.shown
                  ? { href: "/", "aria-label": "Home" }
                  : {
                      href: options.home.href,
                      "aria-hidden": "true",
                      tabindex: "-1",
                    }
              )
              .children(Brand(h, { logoUrl: options.logoUrl, size: 30 })),
            h.button
              .class("rail-item rail-find")
              .attrs({
                type: "button",
                "aria-label": "Search",
                title: "Search  /",
              })
              .on("click", options.onSearch)
              .children(Icon(h, Search)),
            h.span.class("rail-sep").attr("aria-hidden", "true"),
            items.map((item) =>
              h.a
                .key(item.id)
                .class("rail-item")
                .attrs({
                  href: item.href,
                  "aria-label": item.label,
                  title: item.label,
                  "aria-current":
                    item.id === options.active ? "page" : undefined,
                })
                .children(
                  h.span
                    .class("rail-icon")
                    .children(Icon(h, item.icon), item.badge ?? null),
                  h.span.class("rail-label").children(item.label)
                )
            ),
            // Phone only (the tab bar has no photo): your account where Home would be.
            !options.home.shown &&
              h.a
                .class("rail-item rail-account")
                .attrs({
                  href: "/settings",
                  "aria-label": "Account",
                  "aria-current":
                    options.active === "settings" ? "page" : undefined,
                })
                .children(
                  h.span.class("rail-icon").children(
                    Avatar(h, {
                      name: options.user.name,
                      src: photo,
                      size: "sm",
                    })
                  ),
                  h.span.class("rail-label").children("Account")
                ),
            options.admin &&
              h.a
                .class("rail-item rail-admin")
                .attrs({
                  href: "/admin",
                  "aria-label": "Administration",
                  title: "Administration",
                  "aria-current":
                    options.active === "admin" ? "page" : undefined,
                })
                .children(
                  h.span.class("rail-icon").children(Icon(h, Building2))
                ),
            h.a
              .class("rail-me")
              .attrs({
                href: "/settings",
                title: "Your account and settings",
                "aria-label": "Your account and settings",
                "aria-current":
                  options.active === "settings" ? "page" : undefined,
              })
              .children(
                Avatar(h, { name: options.user.name, src: photo, size: "sm" })
              )
          ),
        sheet
      )
    );
};
