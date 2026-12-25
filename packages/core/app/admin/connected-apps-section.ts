import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch, ToastProvider } from "effect/ui/kit";
import { Bot } from "lucide";

import type { McpClient } from "../../shared/api/groups/admin-workspace.ts";
import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import {
  Chip,
  EmptyState,
  Group,
  LoadingRows,
  PageHeader,
  Row,
} from "../ui/blocks.ts";
import { ConfirmDialog } from "../ui/confirm-dialog.ts";
import { FailedLoad } from "../ui/failed-load.ts";
import { addToast } from "../ui/toast.ts";
import { GetMcpClients, McpClientsTag } from "./admin-queries.ts";
import { failureMessage, formatDate, formatDateTime } from "./context.ts";

const McpClientsFailed = FailedLoad("admin/McpClientsFailed", GetMcpClients);

/** PUT /api/admin/mcp-clients/registration */
export class SetSelfRegistration extends UiHttpApi.CommandService<SetSelfRegistration>()(
  "admin/SetSelfRegistration",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "setMcpRegistration",
    invalidates: () => [McpClientsTag],
  }
) {}

/** PATCH /api/admin/mcp-clients/:id: off for everyone (its tokens and consents go), or on again. */
export class SetAppEnabled extends UiHttpApi.CommandService<SetAppEnabled>()(
  "admin/SetAppEnabled",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "setMcpClientEnabled",
    invalidates: () => [McpClientsTag],
  }
) {}

/** DELETE /api/admin/mcp-clients/:id/connections/:userId: one person's connection; they can connect again. */
export class DisconnectPerson extends UiHttpApi.CommandService<DisconnectPerson>()(
  "admin/DisconnectPerson",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "disconnectMcpClient",
    invalidates: () => [McpClientsTag],
  }
) {}

const Confirm = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("TurnOff"),
    appId: Schema.String,
    appName: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("Disconnect"),
    appId: Schema.String,
    appName: Schema.String,
    userId: Schema.String,
    personName: Schema.String,
  }),
]);

export const ConnectedAppsMessage = UiSchema.TaggedEnum({
  ToggledSelfRegistration: { allowed: Schema.Boolean },
  ClickedTurnOff: { appId: Schema.String, appName: Schema.String },
  ClickedTurnOn: { appId: Schema.String },
  ClickedDisconnect: {
    appId: Schema.String,
    appName: Schema.String,
    userId: Schema.String,
    personName: Schema.String,
  },
  RequestedCloseConfirmDialog: {},
  ClickedConfirm: {},
  Succeeded: { toast: Schema.String },
  Failed: { message: Schema.String },
});

type Msg = typeof ConnectedAppsMessage.Type;

const done = (toast: string) =>
  Command.match({
    onSuccess: () => ConnectedAppsMessage.Succeeded({ toast }),
    onFailure: (error: Parameters<typeof failureMessage>[0]) =>
      ConnectedAppsMessage.Failed({ message: failureMessage(error) }),
  });

/**
 * Administration → Connected apps: every app that registered itself (AI
 * agents, editors, mail apps) across the workspace, who connected it and
 * with what, and whether apps may register themselves at all. Each
 * person's own list is Settings → Connected apps.
 */
export const ConnectedAppsSectionNoDeps = Html.component({
  name: "ConnectedAppsSection",
  props: Schema.Struct({}),
  model: Schema.Struct({
    confirming: Schema.NullOr(Confirm),
    error: Schema.NullOr(Schema.String),
  }),
  message: ConnectedAppsMessage,
  queries: { apps: { query: GetMcpClients, args: () => ({}) } },
  restore: (model) => ({ ...model, confirming: null }),
}).make({
  init: () => ({ confirming: null, error: null }),
  update: {
    ToggledSelfRegistration: ($, { allowed }) =>
      $.evolve({ error: null }).run(
        SetSelfRegistration.make({ payload: { allowed } }).pipe(
          done(
            allowed
              ? "Apps may register themselves"
              : "Apps can no longer register themselves"
          )
        )
      ),
    ClickedTurnOff: ($, { appId, appName }) =>
      $.evolve({ confirming: { _tag: "TurnOff", appId, appName } }),
    ClickedTurnOn: ($, { appId }) =>
      $.evolve({ error: null }).run(
        SetAppEnabled.make({
          params: { id: appId },
          payload: { enabled: true },
        }).pipe(done("App turned on"))
      ),
    ClickedDisconnect: ($, { appId, appName, userId, personName }) =>
      $.evolve({
        confirming: { _tag: "Disconnect", appId, appName, userId, personName },
      }),
    RequestedCloseConfirmDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirm: ($) => {
      const { confirming } = $.model;

      if (confirming === null) return $.model;

      return $.evolve({ confirming: null, error: null }).run(
        confirming._tag === "TurnOff"
          ? SetAppEnabled.make({
              params: { id: confirming.appId },
              payload: { enabled: false },
            }).pipe(done("App turned off; everyone was disconnected"))
          : DisconnectPerson.make({
              params: { id: confirming.appId, userId: confirming.userId },
            }).pipe(done("Disconnected"))
      );
    },
    Succeeded: ($, { toast }) =>
      $.send(ToastProvider, addToast(`connected-${toast}`, toast)),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const busy =
      h.isRunning(SetSelfRegistration) ||
      h.isRunning(SetAppEnabled) ||
      h.isRunning(DisconnectPerson);

    return h.div.class("section-body").children(
      PageHeader(
        h,
        "Connected apps",
        "Apps anyone in the workspace connected to their account: who approved each, and what it may do."
      ),
      model.error !== null &&
        ActionFailed(h, { title: "That didn't work", message: model.error }),
      AsyncResult.match(h.queries.apps, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: (failure) =>
          McpClientsFailed(h, {
            key: "failed",
            props: {
              what: "connected apps",
              message: Option.match(AsyncResult.error(failure), {
                onNone: () => undefined,
                onSome: failureMessage,
              }),
            },
          }),
        onSuccess: ({ value }) =>
          h.div.class("connected").children(
            Group(h).children(
              Switch(h, {
                props: { checked: value.allowSelfRegistration, disabled: busy },
                onToggle: ({ checked }) =>
                  ConnectedAppsMessage.ToggledSelfRegistration({
                    allowed: checked,
                  }),
                view: (parts) =>
                  h.div
                    .class("row")
                    .children(
                      h.div
                        .class("grow")
                        .children(
                          h.b
                            .id("self-registration-label")
                            .children("Apps may register themselves"),
                          h.small(
                            "AI agents and editors connect without an administrator adding them first. People still approve each one."
                          )
                        ),
                      parts
                        .root(
                          h.button
                            .class("switch")
                            .attr("aria-labelledby", "self-registration-label")
                        )
                        .children(parts.thumb(h.span.class("thumb")))
                    ),
              })
            ),
            value.clients.length === 0
              ? EmptyState(h, {
                  icon: Bot,
                  title: "No apps have connected yet",
                  detail:
                    "When someone connects an AI agent or an editor to their account, it shows up here.",
                })
              : value.clients.map((app) => appCard(h, app, busy))
          ),
      }),
      ConfirmDialog(h, {
        key: "confirm",
        open: model.confirming !== null,
        title:
          model.confirming?._tag === "TurnOff"
            ? `Turn off ${model.confirming.appName}?`
            : model.confirming?._tag === "Disconnect"
              ? `Disconnect ${model.confirming.personName}?`
              : "",
        detail:
          model.confirming?._tag === "TurnOff"
            ? "Everyone is disconnected at once, and nobody can connect it again until you turn it back on."
            : model.confirming?._tag === "Disconnect"
              ? `${model.confirming.appName} loses access to ${model.confirming.personName}'s account at once. They can connect it again.`
              : "",
        confirm:
          model.confirming?._tag === "TurnOff" ? "Turn off" : "Disconnect",
        danger: true,
        busy,
        onConfirm: ConnectedAppsMessage.ClickedConfirm(),
        onCancel: ConnectedAppsMessage.RequestedCloseConfirmDialog(),
      })
    );
  },
});

function appCard(h: Html.H<Msg>, app: McpClient, busy: boolean) {
  return h.section
    .key(app.id)
    .class("card3 connected-app")
    .attr("aria-label", app.name)
    .children(
      h.header.children(
        h.span.class("ic2").children(Icon(h, Bot)),
        h.div
          .class("grow")
          .children(
            h.b(app.name),
            h.small(
              [
                app.host ?? "unknown host",
                app.registration === "metadata_document"
                  ? "metadata document"
                  : "registered itself",
                `added ${formatDate(app.createdAt)}`,
                `last used ${app.lastUsedAt === null ? "never" : formatDateTime(app.lastUsedAt)}`,
              ].join(" · ")
            )
          ),
        !app.enabled && Chip(h, "Off", "warn"),
        app.enabled
          ? h.button
              .class("link link-danger")
              .attr("type", "button")
              .disabled(busy)
              .on(
                "click",
                ConnectedAppsMessage.ClickedTurnOff({
                  appId: app.id,
                  appName: app.name,
                })
              )
              .children("Turn off for everyone")
          : h.button
              .class("link")
              .attr("type", "button")
              .disabled(busy)
              .on(
                "click",
                ConnectedAppsMessage.ClickedTurnOn({ appId: app.id })
              )
              .children("Turn on")
      ),
      app.connections.length === 0
        ? h.p.class("card-empty").children("Nobody is connected right now.")
        : h.ul
            .class("group flat")
            .attr("aria-label", `People who connected ${app.name}`)
            .children(
              app.connections.map((connection) =>
                h.li.key(connection.userId).children(
                  Row(h, {
                    title: connection.name,
                    detail: h.span.class("scopes").children(
                      h.span(
                        `Approved ${formatDate(connection.grantedAt)} · last used ${
                          connection.lastUsedAt === null
                            ? "never"
                            : formatDateTime(connection.lastUsedAt)
                        }`
                      ),
                      h.span.class("scope-chips").children(
                        connection.scopes.map((scope) =>
                          h.span
                            .key(scope.id)
                            .class(
                              "chip",
                              scope.dangerous ? "chip-warn" : "chip-quiet"
                            )
                            .attr("title", scope.id)
                            .children(scope.label)
                        )
                      )
                    ),
                    trail: h.button
                      .class("link link-danger")
                      .attrs({
                        type: "button",
                        "aria-label": `Disconnect ${connection.name} from ${app.name}`,
                      })
                      .disabled(busy)
                      .on(
                        "click",
                        ConnectedAppsMessage.ClickedDisconnect({
                          appId: app.id,
                          appName: app.name,
                          userId: connection.userId,
                          personName: connection.name,
                        })
                      )
                      .children("Disconnect"),
                  })
                )
              )
            )
    );
}

export const ConnectedAppsSection = ConnectedAppsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetMcpClients.layer,
      SetSelfRegistration.layer,
      SetAppEnabled.layer,
      DisconnectPerson.layer
    ).pipe(Layer.provide(CoreClient.layer))
  )
);
