import type { BootstrapAccount } from "@open-workspace/core/shared/api";
import type { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { avatarPath } from "../../shared/avatar.ts";
import { Avatar } from "../components/avatar.ts";
import { Icon } from "../components/icon.ts";
import type { AreaContext } from "../modules/area.ts";
import type { ClientModule, ScreenContext } from "../modules/contract.ts";
import { clientModules } from "../modules/registry.ts";
import { dateLocale } from "../ui/date-locale.ts";
import { HomeApps } from "./home-apps.ts";

function greeting(now: Date) {
  const hour = now.getHours();

  if (hour < 5) return "Good evening";

  if (hour < 12) return "Good morning";

  if (hour < 18) return "Good afternoon";

  return "Good evening";
}

const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

/** "Product", "Product and Customer care", "Design, Product and 4 more teams". */
function teamList(teams: readonly string[]) {
  if (teams.length <= 3) return listFormat.format(teams);
  const more = teams.length - 2;

  return `${teams.slice(0, 2).join(", ")} and ${more} more teams`;
}

/** The account card's second line: "sam@acme.com, in Product and Customer care". */
function accountLine(account: BootstrapAccount) {
  return account.teams.length === 0
    ? account.email
    : `${account.email}, in ${teamList(account.teams)}`;
}

const today = new Intl.DateTimeFormat(dateLocale, {
  weekday: "long",
  month: "long",
  day: "numeric",
});

/**
 * Home: a greeting, your account (the door to Account and settings), the
 * modules' panels (`ClientModule.homePanels`) and the apps you sign in to.
 */
export const HomePage = <M>(
  h: Html.H<M>,
  options: {
    readonly context: AreaContext;
    /** Address and teams from /api/bootstrap; an older server sends none. */
    readonly account: BootstrapAccount | undefined;
    readonly screen: (module: ClientModule) => ScreenContext;
  }
) => {
  const { user } = options.context;
  const now = new Date(options.context.now);
  const firstName = user.name.split(/\s+/u)[0] ?? user.name;

  const photo =
    user.avatarId === null ? null : avatarPath(user.id, user.avatarId, 256);

  return h.div.class("page home").children(
    h.header
      .class("hello")
      .children(h.h1(`${greeting(now)}, ${firstName}`), h.p(today.format(now))),
    h.a
      .class("acct")
      .attr("href", "/settings")
      .children(
        Avatar(h, { name: user.name, src: photo, size: "lg" }),
        h.span
          .class("acct-text")
          .children(
            h.b(user.name),
            h.small(
              options.account
                ? accountLine(options.account)
                : user.role === "admin"
                  ? "Administrator"
                  : "Member"
            )
          ),
        h.span
          .class("acct-go")
          .children("Account and settings", Icon(h, ChevronRight))
      ),
    h.div.class("home-panels").children(
      clientModules.flatMap((module) =>
        (module.homePanels ?? []).map((panel) =>
          h.section
            .key(`${module.name}-${panel.id}`)
            .class("panel")
            .children(panel.view(h, options.screen(module)))
        )
      )
    ),
    HomeApps(h, {
      key: `home-apps-${user.id}`,
      fallback: () => h.span.attr("hidden", ""),
    })
  );
};
