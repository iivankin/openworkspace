import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Bot, Plug, ShieldAlert, ShieldCheck } from "lucide";

import type { ConnectedApp } from "../../shared/api/groups/account.ts";
import { groupScopes } from "../../shared/oidc.ts";
import { Icon } from "../components/icon.ts";
import { clientModules } from "../modules/registry.ts";
import { AppRoute } from "../routes.ts";
import { CoreClient } from "../services/core-client.ts";
import { failureMessage } from "../session/sign-in-page.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import { EmptyState, LoadingRows, PageHeader } from "../ui/blocks.ts";
import { ConfirmDialog } from "../ui/confirm-dialog.ts";
import { FailedLoad } from "../ui/failed-load.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { addToast } from "../ui/toast.ts";
import { ConnectedAppsTag, GetConnectedApps } from "./account-queries.ts";
import { fullDate, shortDate } from "./format.ts";

const ConnectedAppsFailed = FailedLoad(
  "settings/ConnectedAppsFailed",
  GetConnectedApps
);

/** DELETE /api/auth/connected-apps/:clientId: tokens, consent and sign-ins in progress end at once. */
export class DisconnectApp extends UiHttpApi.CommandService<DisconnectApp>()(
  "settings/DisconnectApp",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "disconnectApp",
    invalidates: () => [ConnectedAppsTag],
  }
) {}

const Confirming = Schema.Struct({
  clientId: Schema.String,
  name: Schema.String,
});

export const ConnectedAppsMessage = UiSchema.TaggedEnum({
  ClickedDisconnect: { app: Confirming },
  RequestedCloseDisconnectDialog: {},
  ClickedConfirmDisconnect: {},
  SucceededDisconnectApp: { name: Schema.String },
  FailedDisconnectApp: { message: Schema.String },
});

/** An app that asks only for one module's scopes (a mail app) shows that module's icon; anything else is an agent. */
function appIcon(app: ConnectedApp) {
  const modules = new Set(
    app.scopes
      .filter((scope) => scope.group !== "identity")
      .map((scope) => scope.module)
  );

  const [only] = modules;

  if (modules.size !== 1 || only === undefined) return Bot;

  return clientModules.find((module) => module.name === only)?.app?.icon ?? Bot;
}

/**
 * Settings → Connected apps: every app the person approved to use their
 * account (AI agents, editors, mail apps), what each may do, and a way to
 * disconnect it. One an administrator added has no Disconnect: administrators
 * manage it under Single sign-on apps.
 */
export const ConnectedAppsSectionNoDeps = Html.component({
  name: "ConnectedAppsSection",
  props: Schema.Struct({
    admin: Schema.Boolean,
    /** The time, to the minute, for the dates' years. */
    now: Schema.Number,
  }),
  model: Schema.Struct({
    confirming: Schema.NullOr(Confirming),
    error: Schema.NullOr(Schema.String),
  }),
  message: ConnectedAppsMessage,
  queries: { apps: { query: GetConnectedApps, args: () => ({}) } },
  restore: (model) => ({ ...model, confirming: null }),
}).make({
  init: () => ({ confirming: null, error: null }),
  update: {
    ClickedDisconnect: ($, { app }) =>
      $.evolve({ confirming: app, error: null }),
    RequestedCloseDisconnectDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDisconnect: ($) => {
      const app = $.model.confirming;

      if (app === null) return $.model;

      return $.evolve({ confirming: null }).run(
        DisconnectApp.make({ params: { clientId: app.clientId } }).pipe(
          Command.match({
            onSuccess: () =>
              ConnectedAppsMessage.SucceededDisconnectApp({ name: app.name }),
            onFailure: (error) =>
              ConnectedAppsMessage.FailedDisconnectApp({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededDisconnectApp: ($, { name }) =>
      $.send(
        ToastProvider,
        addToast("app-disconnected", `${name} disconnected`)
      ),
    FailedDisconnectApp: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(DisconnectApp);
    const { confirming } = model;

    return h.div.class("settings-section").children(
      PageHeader(
        h,
        "Connected apps",
        "Apps you allowed to use your account. Each can do only what you allowed."
      ),
      model.error !== null &&
        ActionFailed(h, {
          title: "The app wasn't disconnected",
          message: model.error,
        }),
      AsyncResult.match(keepLoaded(h.queries.apps), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          ConnectedAppsFailed(h, {
            key: "failed",
            props: { what: "your connected apps" },
          }),
        onSuccess: ({ value }) =>
          value.apps.length === 0
            ? h.div.class("group").children(
                EmptyState(h, {
                  icon: Plug,
                  title: "No apps connected",
                  detail:
                    "When you let an AI agent, an editor or another app use your account, it shows up here, and you can disconnect it at any time.",
                  action: h.a
                    .class("btn btn-quiet btn-sm")
                    .attr(
                      "href",
                      AppRoute.Settings.href({ params: { section: "mcp" } })
                    )
                    .children(Icon(h, Bot), "Connect an AI agent"),
                })
              )
            : h.ul
                .class("group apps")
                .attr("aria-label", "Connected apps")
                .children(
                  value.apps.map((app) => appRow(h, app, busy, h.props.now))
                ),
      }),
      // With the list, or it would move as that comes.
      h.props.admin &&
        !AsyncResult.isInitial(h.queries.apps) &&
        h.p.class("note-plain").children(
          "Only your own approvals are listed. Apps connected by anyone in the workspace are under ",
          h.a
            .class("inline-link")
            .attr(
              "href",
              AppRoute.AdminSection.href({
                params: { section: "connected-apps" },
              })
            )
            .children("Administration, Connected apps"),
          "."
        ),
      ConfirmDialog(h, {
        key: "disconnect",
        open: confirming !== null,
        title: `Disconnect ${confirming?.name ?? "app"}?`,
        detail: `${confirming?.name ?? "The app"} loses access to your account at once. To use it again, connect it and approve it again.`,
        confirm: "Disconnect",
        danger: true,
        busy,
        onConfirm: ConnectedAppsMessage.ClickedConfirmDisconnect(),
        onCancel: ConnectedAppsMessage.RequestedCloseDisconnectDialog(),
      })
    );
  },
});

function appRow(
  h: Html.H<typeof ConnectedAppsMessage.Type>,
  app: ConnectedApp,
  busy: boolean,
  now: number
) {
  const grouped = groupScopes(app.scopes.map((scope) => ({ ...scope })));

  // What the person approved, by group (Mail, People, Administration), their profile last.
  const groups = [
    ...grouped.filter(({ group }) => group !== "identity"),
    ...grouped.filter(({ group }) => group === "identity"),
  ];

  return h.li
    .key(app.clientId)
    .class("connected-app")
    .attr("aria-label", app.name)
    .children(
      h.div.class("row").children(
        h.span.class("ic2").children(Icon(h, appIcon(app))),
        h.div.class("grow").children(
          h.b(app.name),
          app.host !== null && h.small.class("code").children(app.host),
          h.small(
            "Connected ",
            h.time
              .attrs({
                datetime: app.grantedAt,
                title: fullDate(app.grantedAt),
              })
              .children(shortDate(app.grantedAt, now)),
            ", ",
            app.lastUsedAt === null
              ? "not used yet"
              : h.span(
                  "last used ",
                  h.time
                    .attrs({
                      datetime: app.lastUsedAt,
                      title: fullDate(app.lastUsedAt),
                    })
                    .children(shortDate(app.lastUsedAt, now))
                )
          )
        ),
        // The workspace's own app, added by an administrator, stays connected.
        app.registration === "admin"
          ? h.small("Managed by an administrator")
          : h.button
              .class("link link-danger")
              .attrs({ type: "button", "aria-label": `Disconnect ${app.name}` })
              .disabled(busy)
              .on(
                "click",
                ConnectedAppsMessage.ClickedDisconnect({
                  app: { clientId: app.clientId, name: app.name },
                })
              )
              .children("Disconnect")
      ),
      groups.length > 0 &&
        h.dl
          .class("scopes")
          .attr("aria-label", `What ${app.name} may do`)
          .children(
            groups.map(({ group, title, scopes }) =>
              h.div.key(group).children(
                h.dt(title),
                h.dd.children(
                  h.ul.children(
                    scopes.map((scope) =>
                      h.li
                        .key(scope.id)
                        .class(scope.dangerous && "danger")
                        .attr("title", scope.id)
                        .children(
                          Icon(h, scope.dangerous ? ShieldAlert : ShieldCheck),
                          scope.label
                        )
                    )
                  )
                )
              )
            )
          )
    );
}

export const ConnectedAppsSection = ConnectedAppsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetConnectedApps.layer, DisconnectApp.layer).pipe(
      Layer.provide(CoreClient.layer)
    )
  )
);
