import type { SessionUser } from "@open-workspace/core/shared/api";
import { Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "effect/ui";
import type { View } from "effect/ui";
import {
  Html,
  HtmlSubscription,
  Markdown,
  MarkdownParser,
} from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import type { IconNode } from "lucide";
import {
  ArrowUpCircle,
  Bot,
  DatabaseBackup,
  KeyRound,
  Palette,
  UserRound,
  UsersRound,
  Webhook,
} from "lucide";

import type { Updates } from "../../shared/api/groups/admin-workspace.ts";
import { Icon } from "../components/icon.ts";
import type { ClientModule, HostShared } from "../modules/contract.ts";
import { clientModules } from "../modules/registry.ts";
import { AppRoute } from "../routes.ts";
import { CoreClient } from "../services/core-client.ts";
import { dialogOf, StepDialog } from "../ui/dialog-route.ts";
import { SectionShell } from "../ui/section-shell.ts";
import type { SectionGroup } from "../ui/section-shell.ts";
import {
  DismissUpdate,
  GetDismissedUpdate,
  GetUpdates,
} from "./admin-queries.ts";
import { AppsSection } from "./apps/apps-section.ts";
import { BackupsSection } from "./backups-section.ts";
import { BrandingSection } from "./branding-section.ts";
import { ConnectedAppsSection } from "./connected-apps-section.ts";
import { AdminContext } from "./context.ts";
import { PeopleSection } from "./people/people-section.ts";
import { PersonPage } from "./people/person-page.ts";
import { TeamPage } from "./teams/team-page.ts";
import { TeamsSection } from "./teams/teams-section.ts";
import { WebhooksSection } from "./webhooks/webhooks-section.ts";

import "../styles/admin.css";

type CoreSection = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  /** Who else may open it; without one, administrators only. */
  readonly permission?: string;
};

/** Core's sections, under the workspace's name; each module's follow under its app's name. */
const coreSections: readonly CoreSection[] = [
  { id: "branding", label: "Branding", icon: Palette },
  {
    id: "people",
    label: "People",
    icon: UserRound,
    permission: "manage_people",
  },
  { id: "teams", label: "Teams", icon: UsersRound, permission: "manage_teams" },
  {
    id: "sso-applications",
    label: "Single sign-on apps",
    icon: KeyRound,
    permission: "manage_apps",
  },
  {
    id: "webhooks",
    label: "Webhooks",
    icon: Webhook,
    permission: "manage_webhooks",
  },
  { id: "connected-apps", label: "Connected apps", icon: Bot },
  { id: "backups", label: "Backups", icon: DatabaseBackup },
];

const mayOpen = (user: SessionUser, permission: string | undefined) =>
  user.role === "admin" ||
  (permission !== undefined && user.permissions.includes(permission));

type ModuleSection = NonNullable<ClientModule["admin"]>[number];

/** The groups of sections this person may open, in navigation order. */
function adminGroups(user: SessionUser, workspaceName: string | null) {
  const workspace = workspaceName ?? "Workspace";

  const groups: {
    label: string;
    mark?: string;
    sections: readonly (CoreSection | ModuleSection)[];
  }[] = [
    {
      label: workspace,
      mark: workspace.trim().charAt(0).toUpperCase() || "W",
      sections: coreSections.filter((section) =>
        mayOpen(user, section.permission)
      ),
    },
    ...clientModules.flatMap((module) => {
      const sections = (module.admin ?? []).filter((section) =>
        mayOpen(user, section.permission)
      );

      return sections.length
        ? [{ label: module.app?.label ?? module.name, sections }]
        : [];
    }),
  ];

  return groups.filter((group) => group.sections.length > 0);
}

function moduleSection(id: string) {
  for (const module of clientModules) {
    const section = module.admin?.find((candidate) => candidate.id === id);

    if (section) return section;
  }

  return undefined;
}

export const AdminPageProps = Schema.Struct({
  ...AdminContext.fields,
  /** The open section, or null at /admin. */
  section: Schema.NullOr(Schema.String),
  /** A record in it: a person, a team, an app. */
  id: Schema.NullOr(Schema.String),
});

export const AdminPageMessage = UiSchema.TaggedEnum({
  FoundNoSuchSection: { to: Schema.NullOr(Schema.String) },
  ClickedUpdateNotice: {},
  RequestedCloseUpdateDialog: {},
  ClickedDismissUpdate: { version: Schema.String },
  ChangedViewport: { phone: Schema.Boolean },
  OpenedTeam: { teamId: Schema.String },
});

/** The team open now, if any. */
const openTeam = (props: typeof AdminPageProps.Type) =>
  props.section === "teams" && props.id !== null ? props.id : null;

/** Where /admin, or a section this person may not open, leads: their first section, or home. */
function redirectTarget(props: typeof AdminPageProps.Type) {
  const groups = adminGroups(props.user, props.workspaceName);

  const allowed = groups.flatMap((group) =>
    group.sections.map((section) => section.id)
  );

  if (props.section !== null && allowed.includes(props.section)) {
    return undefined;
  }

  return allowed[0] ?? null;
}

/**
 * Administration: the sections this person may open on the left (a screen
 * of its own on a phone), the open one on the right, and for administrators
 * a notice when a newer release is out.
 */
export const AdminPageNoDeps = Html.component({
  name: "AdminPage",
  props: AdminPageProps,
  model: Schema.Struct({
    /** A phone shows the list of sections at /admin; null until known. */
    phone: Schema.NullOr(Schema.Boolean),
    /**
     * The team opened last. Its page stays bound after the administrator
     * leaves it, so a save on its way still finishes and says so.
     */
    team: Schema.NullOr(Schema.String),
  }),
  message: AdminPageMessage,
  children: ($) => {
    const teamId = openTeam($.props) ?? $.model.team;

    return {
      team:
        teamId !== null &&
        Component.child(TeamPage, {
          key: `team-${teamId}`,
          props: { teamId, user: $.props.user, context: context($.props) },
        }),
    };
  },
  queries: {
    updates: {
      query: GetUpdates,
      args: ({ props }) => (props.user.role === "admin" ? {} : undefined),
    },
    dismissed: { query: GetDismissedUpdate, args: () => ({}) },
  },
}).make({
  init: ($) => ({ phone: null, team: openTeam($.props) }),
  onPropsChange: (props) => {
    const teamId = openTeam(props);

    return teamId === null
      ? undefined
      : AdminPageMessage.OpenedTeam({ teamId });
  },
  update: {
    FoundNoSuchSection: ($, { to }) =>
      $.run(
        (to === null
          ? Router.replace(AppRoute, AppRoute.Home())
          : Router.replace(
              AppRoute,
              AppRoute.AdminSection({ params: { section: to } })
            )
        ).pipe(Command.asNoop)
      ),
    ChangedViewport: ($, { phone }) => $.evolve({ phone }),
    OpenedTeam: ($, { teamId }) =>
      $.model.team === teamId ? $.model : $.evolve({ team: teamId }),
    // The release notes are `?dialog=update`: Back closes them.
    ClickedUpdateNotice: ($) => $.run(StepDialog.make({ dialog: "update" })),
    RequestedCloseUpdateDialog: ($) => $.run(StepDialog.make({ dialog: null })),
    ClickedDismissUpdate: ($, { version }) =>
      $.run(DismissUpdate.make({ version }), StepDialog.make({ dialog: null })),
  },
  subscriptions: ({ props, model }) => {
    const to = redirectTarget(props);

    return [
      HtmlSubscription.onMediaQuery("(max-width: 760px)", (phone) =>
        AdminPageMessage.ChangedViewport({ phone })
      ),
      // /admin opens the first section on a wider screen; a phone lists them.
      to !== undefined &&
        (props.section !== null || to === null || model.phone === false) &&
        Subscription.make("redirect", `${props.section}->${to}`, () =>
          Stream.make(AdminPageMessage.FoundNoSuchSection({ to }))
        ),
    ];
  },
  head: ({ props }) => {
    const section = coreSections.find(
      (candidate) => candidate.id === props.section
    );

    return [
      Head.title(
        section?.label ??
          moduleSection(props.section ?? "")?.title ??
          "Administration"
      ),
    ];
  },
  view: (h) => {
    const { props } = h;
    const groups = adminGroups(props.user, props.workspaceName);

    const shellGroups: readonly SectionGroup[] = groups.map((group) => {
      const { label, mark } = group;

      const links = group.sections.map((section) => ({
        id: section.id,
        label: section.label,
        href: AppRoute.AdminSection.href({ params: { section: section.id } }),
        icon: section.icon,
      }));

      return mark === undefined ? { label, links } : { label, mark, links };
    });

    const { updates } = h.queries;

    const dismissed = AsyncResult.isSuccess(h.queries.dismissed)
      ? h.queries.dismissed.value
      : null;

    const notice =
      AsyncResult.isSuccess(updates) &&
      updates.value.releases.length > 0 &&
      dismissed !== updates.value.latest
        ? updates.value
        : null;

    const open = redirectTarget(props) === undefined ? props.section : null;

    // The release notes sit outside the shell: a phone hides the open
    // section while it shows the list, where the notice is.
    return h.div
      .class("admin-page")
      .style({ display: "contents" })
      .children(
        SectionShell(h, {
          title: "Administration",
          top:
            notice === null
              ? null
              : h.button
                  .class("update-notice")
                  .attr("type", "button")
                  .on("click", AdminPageMessage.ClickedUpdateNotice())
                  .children(Icon(h, ArrowUpCircle), h.span("Update available")),
          groups: shellGroups,
          active: open,
          backHref: AppRoute.AdminIndex.href(),
        }).children(
          open === null
            ? null
            : sectionView(h, props, open, () => h.children.team())
        ),
        notice !== null &&
          updateDialog(h, notice, dialogOf(props.route) === "update")
      );
  },
});

const context = (props: typeof AdminPageProps.Type) => ({
  route: props.route,
  path: props.path,
  search: props.search,
  dialog: props.dialog,
  origin: props.origin,
  now: props.now,
  user: props.user,
  workspaceName: props.workspaceName,
  logoUrl: props.logoUrl,
  seeds: props.seeds,
});

function sectionView(
  h: Html.H<typeof AdminPageMessage.Type>,
  props: typeof AdminPageProps.Type,
  section: string,
  /** Places the open team's page, bound by the component. */
  team: () => View.Content<typeof AdminPageMessage.Type, HostShared> | null
) {
  const { id } = props;

  switch (section) {
    case "people": {
      // /admin/people/invite opens the list with Invite person.
      return id === null || id === "invite"
        ? PeopleSection(h, {
            key: "people",
            props: {
              user: props.user,
              invite: id === "invite",
              q:
                props.route._tag === "AdminSection"
                  ? (props.route.search.q ?? "")
                  : "",
            },
          })
        : PersonPage(h, {
            key: `person-${id}`,
            props: { personId: id, user: props.user, context: context(props) },
          });
    }

    case "teams": {
      return id === null
        ? TeamsSection(h, {
            key: "teams",
            props: { user: props.user, dialog: dialogOf(props.route) },
          })
        : team();
    }

    case "sso-applications": {
      return AppsSection(h, { ...context(props), id });
    }

    case "webhooks": {
      return WebhooksSection(h, { ...context(props), id });
    }

    case "connected-apps": {
      return ConnectedAppsSection(h, { key: "connected-apps", props: {} });
    }

    case "branding": {
      return BrandingSection(h, {
        key: "branding",
        props: {
          workspaceName: props.workspaceName,
          logoUrl: props.logoUrl,
          dialog: dialogOf(props.route),
        },
      });
    }

    case "backups": {
      return BackupsSection(h, { key: "backups", props: {} });
    }

    default: {
      const owned = moduleSection(section);

      return owned
        ? owned.view(h, { ...context(props), seed: null, id })
        : null;
    }
  }
}

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

const releaseDate = (value: string) => {
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date);
};

/** "Version X is available": what changed since this one, and how to update. */
function updateDialog(
  h: Html.H<typeof AdminPageMessage.Type>,
  updates: Updates,
  open: boolean
) {
  return Dialog(h, {
    key: "update",
    props: { open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => AdminPageMessage.RequestedCloseUpdateDialog(),
      Settled: () => undefined,
    },
    view: (dialog) =>
      h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("viewport")).children(
            dialog.popup(h.div.class("dlg dlg-notes")).children(
              dialog
                .title(h.h3)
                .children(`Version ${updates.latest} is available`),
              dialog.description(h.p.class("sub2")).children(
                `This workspace runs ${updates.current}. After reading what changed, run `,
                h.code("bun run update"),
                " in your workspace's project. ",
                h.a
                  .attrs({
                    href: "https://openworkspace.dev/docs/deploy#update",
                    target: "_blank",
                    rel: "noreferrer",
                  })
                  .children("How to update")
              ),
              h.div
                .class("release-notes")
                .children(
                  updates.releases.map((release) =>
                    h.section
                      .key(release.version)
                      .children(
                        h.h4.children(
                          release.version,
                          releaseDate(release.date) !== null &&
                            h.span
                              .class("sub2")
                              .children(` ${releaseDate(release.date)}`)
                        ),
                        Markdown.view(
                          h,
                          MarkdownParser.parseMarkdown(release.notes)
                        )
                      )
                  )
                ),
              h.footer.children(
                h.button
                  .class("btn btn-quiet")
                  .attr("type", "button")
                  .on(
                    "click",
                    AdminPageMessage.ClickedDismissUpdate({
                      version: updates.latest,
                    })
                  )
                  .children("Dismiss"),
                dialog
                  .close(
                    h.button.class("btn btn-primary").attr("type", "button")
                  )
                  .children("Close")
              )
            )
          )
        )
      ),
  });
}

export const AdminPage = AdminPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      StepDialog.layer,
      GetUpdates.layer.pipe(Layer.provide(CoreClient.layer)),
      GetDismissedUpdate.layer,
      DismissUpdate.layer
    )
  )
);
