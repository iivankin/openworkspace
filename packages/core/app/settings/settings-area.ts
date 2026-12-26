import {
  Bell,
  Bot,
  Building2,
  KeyRound,
  Plug,
  ShieldCheck,
  UserRound,
} from "lucide";

import "../styles/settings.css";

import { managesWorkspace } from "../admin/sections.ts";
import type { AreaContext, AreaView } from "../modules/area.ts";
import type { ScreenContext } from "../modules/contract.ts";
import { clientModules } from "../modules/registry.ts";
import { AppRoute } from "../routes.ts";
import { lazyFallback } from "../ui/code-load-failed.ts";
import { dialogOf } from "../ui/dialog-route.ts";
import { preloadedLazy } from "../ui/preloaded-lazy.ts";
import { SectionShell } from "../ui/section-shell.ts";
import type { SectionGroup } from "../ui/section-shell.ts";

const AccountCard = preloadedLazy("AccountCard", () =>
  import("./account-card.ts").then((m) => m.AccountCard)
);

const ProfileSection = preloadedLazy("ProfileSection", () =>
  import("./profile-section.ts").then((m) => m.ProfileSection)
);

const NotificationsSection = preloadedLazy("NotificationsSection", () =>
  import("./notifications-section.ts").then((m) => m.NotificationsSection)
);

const SessionsSection = preloadedLazy("SessionsSection", () =>
  import("./sessions-section.ts").then((m) => m.SessionsSection)
);

const McpSection = preloadedLazy("McpSection", () =>
  import("./mcp-section.ts").then((m) => m.McpSection)
);

const ConnectedAppsSection = preloadedLazy("ConnectedAppsSection", () =>
  import("./connected-apps-section.ts").then((m) => m.ConnectedAppsSection)
);

const AppPasswordsSection = preloadedLazy("AppPasswordsSection", () =>
  import("./app-passwords-section.ts").then((m) => m.AppPasswordsSection)
);

const href = (section: string) =>
  AppRoute.Settings.href({ params: { section } });

const coreLinks = [
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "sessions", label: "Sessions", icon: ShieldCheck },
  { id: "mcp", label: "MCP", icon: Bot },
  { id: "connected-apps", label: "Connected apps", icon: Plug },
  { id: "app-passwords", label: "App passwords", icon: KeyRound },
] as const;

/** What the browser tab calls a section of Settings. */
export const settingsTitle = (section: string) =>
  [
    ...coreLinks,
    ...clientModules.flatMap((module) => module.settings ?? []),
  ].find((item) => item.id === section)?.label ?? "Settings";

/**
 * Core's sections under "You", each module's under its app's name, then the
 * workspace's Administration for people who may manage some of it.
 */
function settingsGroups(context: AreaContext) {
  const workspace = context.workspaceName ?? "Workspace";

  const manages = managesWorkspace(context.user);

  const groups: readonly SectionGroup[] = [
    {
      label: "You",
      links: coreLinks.map((link) => ({ ...link, href: href(link.id) })),
    },
    ...clientModules.flatMap((module) =>
      module.settings !== undefined && module.settings.length > 0
        ? [
            {
              label: module.app?.label ?? module.name,
              links: module.settings.map((section) => ({
                id: section.id,
                label: section.label,
                href: href(section.id),
                icon: section.icon,
              })),
            },
          ]
        : []
    ),
    ...(manages
      ? [
          {
            label: workspace,
            mark: workspace.trim().charAt(0).toUpperCase() || "W",
            // A desktop has Administration in the rail; a phone's tab bar doesn't.
            phoneOnly: true,
            links: [
              {
                id: "administration",
                label: "Administration",
                href: AppRoute.AdminIndex.href(),
                icon: Building2,
              },
            ],
          },
        ]
      : []),
  ];

  return groups;
}

/**
 * Settings: profile, notifications, sessions, MCP, connected apps, app
 * passwords, and modules' sections. `/settings` is the list of sections on a phone; on a
 * desktop it shows the profile beside the list.
 */
export const SettingsArea: AreaView<AreaContext> = (h, context) => {
  const { route } = context;
  const section = route._tag === "Settings" ? route.params.section : null;
  const screen: ScreenContext = { ...context, seed: null };

  const body = (() => {
    switch (section ?? "profile") {
      case "profile": {
        return ProfileSection(h, {
          key: "profile",
          props: { user: context.user },
          fallback: lazyFallback(h),
        });
      }

      case "notifications": {
        return h.div.children(
          NotificationsSection(h, {
            key: "notifications",
            props: {},
            fallback: lazyFallback(h),
          }),
          clientModules.flatMap((module) =>
            (module.notifications ?? []).map((block) =>
              h.div
                .key(`${module.name}-${block.id}`)
                .class("module-block")
                .children(block.view(h, screen))
            )
          )
        );
      }

      case "sessions": {
        return SessionsSection(h, {
          key: "sessions",
          props: { now: context.now },
          fallback: lazyFallback(h),
        });
      }

      case "mcp": {
        return McpSection(h, {
          key: "mcp",
          props: { origin: context.origin },
          fallback: lazyFallback(h),
        });
      }

      case "connected-apps": {
        return ConnectedAppsSection(h, {
          key: "connected-apps",
          props: { admin: context.user.role === "admin", now: context.now },
          fallback: lazyFallback(h),
        });
      }

      case "app-passwords": {
        return AppPasswordsSection(h, {
          key: "app-passwords",
          props: {
            dialog: dialogOf(route),
            origin: context.origin,
            now: context.now,
          },
          fallback: lazyFallback(h),
        });
      }

      default: {
        const owned = clientModules.flatMap((module) =>
          (module.settings ?? [])
            .filter((item) => item.id === section)
            .map((item) => ({ module, item }))
        )[0];

        return owned === undefined
          ? h.div
              .class("settings-section empty")
              .children(
                h.h1("Nothing here"),
                h.p(
                  "This settings page doesn't exist. Pick a section from the list."
                ),
                h.a
                  .class("btn btn-quiet")
                  .attr("href", href("profile"))
                  .children("Open your profile")
              )
          : h.div
              .key(`${owned.module.name}-${owned.item.id}`)
              .children(owned.item.view(h, { ...screen, id: null }));
      }
    }
  })();

  return h.div.class("settings", section === null && "settings-index").children(
    SectionShell(h, {
      title: "Settings",
      top: AccountCard(h, {
        key: "account",
        props: { user: context.user },
        fallback: () => h.div.class("acct-mini skel"),
      }),
      groups: settingsGroups(context),
      active: section,
      backHref: AppRoute.SettingsIndex.href(),
    }).children(body)
  );
};
