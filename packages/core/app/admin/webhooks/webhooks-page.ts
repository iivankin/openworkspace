import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight, Plus, Webhook } from "lucide";

import type { WebhookSettings } from "../../../shared/api/groups/admin-webhooks.ts";

import "../../styles/admin-apps.css";

import { Icon } from "../../components/icon.ts";
import { AppRoute } from "../../routes.ts";
import { CoreClient } from "../../services/core-client.ts";
import {
  Chip,
  DashedPrompt,
  LoadFailed,
  LoadingRows,
} from "../../ui/blocks.ts";
import { dateLocale } from "../../ui/date-locale.ts";
import { OneTimeSecretDialog } from "../../ui/one-time-secret-dialog.ts";
import { RefetchQuery } from "../../ui/refetch-query.ts";
import { RefreshFailed } from "../../ui/refresh-failed.ts";
import { offeredEvents, WebhookEditor } from "./webhook-editor.ts";
import {
  CreateWebhook,
  DeleteWebhook,
  GetWebhooks,
  RotateWebhookSecret,
  TestWebhook,
  UpdateWebhook,
} from "./webhooks-queries.ts";

const AppNavigation = Router.navigable(AppRoute);

export const WebhooksPageMessage = UiSchema.TaggedEnum({
  ReceivedSecret: { secret: Schema.String },
  ClosedSecretDialog: {},
  RequestedCloseEditor: {},
  /** An editor opened over the list. */
  OpenedEditor: {},
  ClickedRetry: {},
});

/** Loads the webhook settings again after they couldn't be refreshed. */
const RetryWebhooks = RefetchQuery("admin/RetryWebhooks", GetWebhooks);

const hookHref = (id: string) =>
  AppRoute.AdminItem.href({ params: { section: "webhooks", id } });

const when = (value: string | null) =>
  value === null
    ? "Not attempted"
    : new Date(value).toLocaleString(dateLocale, {
        dateStyle: "medium",
        timeStyle: "short",
      });

/** Back to the list the editor was opened from, or in its place when a link opened it. */
const closeEditor = (openedHere: boolean) =>
  openedHere
    ? Router.Back.make({}).pipe(Command.asNoop)
    : AppNavigation.AdminSection.replace({
        params: { section: "webhooks" },
      }).pipe(Command.asNoop);

/**
 * Administration → Webhooks: endpoints and their recent deliveries; `new`
 * or an endpoint's id opens it in a dialog over the list. A signing secret
 * is shown once, in a dialog that outlives the editor.
 */
export const WebhooksPageNoDeps = Html.component({
  name: "WebhooksPage",
  props: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    secret: Schema.NullOr(Schema.String),
    /** The editor opened over the list: closing it goes Back. */
    openedHere: Schema.Boolean,
  }),
  message: WebhooksPageMessage,
  queries: { settings: { query: GetWebhooks, args: () => ({}) } },
  restore: (model) => ({ ...model, secret: null }),
}).make({
  init: () => ({ secret: null, openedHere: false }),
  onPropsChange: ({ id }, previous) =>
    id !== null && previous.id === null
      ? WebhooksPageMessage.OpenedEditor()
      : undefined,
  update: {
    // A new endpoint's secret closes its editor, which is done; a rotated one keeps it open.
    ReceivedSecret: ($, { secret }) =>
      $.props.id === "new"
        ? $.evolve({ secret, openedHere: false }).run(
            closeEditor($.model.openedHere)
          )
        : $.evolve({ secret }),
    ClosedSecretDialog: ($) => $.evolve({ secret: null }),
    ClickedRetry: ($) => $.run(RetryWebhooks.make({})),
    RequestedCloseEditor: ($) =>
      $.evolve({ openedHere: false }).run(closeEditor($.model.openedHere)),
    OpenedEditor: ($) => $.evolve({ openedHere: true }),
  },
  view: (h, model) =>
    h.div.class("apps-section").children(
      AsyncResult.match(h.queries.settings, {
        onInitial: () => h.div.children(Header(h, false), LoadingRows(h, 2)),
        // A failed refresh keeps the page, and an open editor's unsaved changes.
        onFailure: (failure) =>
          Option.match(AsyncResult.value(failure), {
            onNone: () =>
              h.div.children(
                Header(h, false),
                LoadFailed(
                  h,
                  "webhook settings",
                  undefined,
                  WebhooksPageMessage.ClickedRetry()
                )
              ),
            onSome: (value) =>
              settingsView(
                h,
                h.props.id,
                value,
                RefreshFailed(h, {
                  message: "Could not refresh webhook settings.",
                  busy: h.isRunning(RetryWebhooks),
                  onRetry: WebhooksPageMessage.ClickedRetry(),
                })
              ),
          }),
        onSuccess: ({ value }) => settingsView(h, h.props.id, value, null),
      }),
      OneTimeSecretDialog(h, {
        key: "secret",
        secret: model.secret,
        what: "signing secret",
        where: "the receiving service",
        onClose: WebhooksPageMessage.ClosedSecretDialog(),
      })
    ),
});

function settingsView(
  h: Html.H<typeof WebhooksPageMessage.Type>,
  id: string | null,
  value: WebhookSettings,
  refreshFailed: ReturnType<
    typeof RefreshFailed<typeof WebhooksPageMessage.Type>
  > | null
) {
  const editing =
    id === null
      ? undefined
      : id === "new"
        ? null
        : value.webhooks.find((hook) => hook.id === id);

  return h.div.class("apps-page").children(
    Header(h, value.webhooks.length > 0),
    // An open editor says so itself, where it can be reached.
    editing === undefined && refreshFailed,
    List(h, value),
    Deliveries(h, value),
    editing !== undefined &&
      WebhookEditor(h, {
        key: `editor-${id}`,
        props: {
          initial: editing,
          choices: value.resources,
          stale: refreshFailed !== null,
        },
        onEmit: {
          RequestedClose: () => WebhooksPageMessage.RequestedCloseEditor(),
          RequestedRefresh: () => WebhooksPageMessage.ClickedRetry(),
          ReceivedSecret: ({ secret }) =>
            WebhooksPageMessage.ReceivedSecret({ secret }),
        },
      }),
    id !== null &&
      editing === undefined &&
      h.p
        .class("inline-warn")
        .attr("role", "alert")
        .children("This webhook wasn't found. It may have been deleted.")
  );
}

type Msg = typeof WebhooksPageMessage.Type;

function Header(h: Html.H<Msg>, add: boolean) {
  return h.header
    .class("ph ph-row")
    .children(
      h.div.children(
        h.h1("Webhooks"),
        h.p.class("lede").children("Systems that receive workspace events.")
      ),
      add &&
        h.a
          .class("btn btn-primary btn-sm")
          .attr("href", hookHref("new"))
          .children(Icon(h, Plus), "Add a webhook")
    );
}

function List(h: Html.H<Msg>, settings: WebhookSettings) {
  if (settings.webhooks.length === 0) {
    return DashedPrompt(h, {
      title: "No endpoints yet",
      detail:
        "Add an endpoint to send workspace events, such as a person joining, to another system.",
      action: h.a
        .class("btn btn-primary btn-sm")
        .attr("href", hookHref("new"))
        .children(Icon(h, Plus), "Add a webhook"),
    });
  }

  return h.ul
    .class("group hook-list")
    .attr("aria-label", "Webhook endpoints")
    .children(
      settings.webhooks.map((hook) =>
        h.li.key(hook.id).children(
          h.a
            .class("row app-row")
            .attr("href", hookHref(hook.id))
            .children(
              h.span.class("app-mark").children(Icon(h, Webhook)),
              h.span
                .class("grow")
                .children(
                  h.b(hook.name),
                  h.small.class("code").children(hook.url),
                  h.small(
                    `${hook.events.length} ${hook.events.length === 1 ? "event" : "events"}`
                  ),
                  unavailableLine(h, hook)
                ),
              h.span
                .class("chips")
                .children(
                  hook.managedBy === "deployment" &&
                    Chip(h, "Managed by deployment"),
                  hook.resources.some((resource) => !resource.available) &&
                    Chip(h, "Partly unavailable", "warn"),
                  !hook.enabled && Chip(h, "Paused", "warn")
                ),
              h.span.class("chev").children(Icon(h, ChevronRight))
            )
        )
      )
    );
}

/** How much of what an endpoint covers no longer gets its events. */
function unavailableLine<M>(
  h: Html.H<M>,
  hook: WebhookSettings["webhooks"][number]
) {
  const lost = hook.resources.filter((resource) => !resource.available);

  return (
    lost.length > 0 &&
    h.small
      .class("lost")
      .children(
        `Events about ${lost.length} of ${hook.resources.length} are not delivered`
      )
  );
}

function Deliveries<M>(h: Html.H<M>, settings: WebhookSettings) {
  if (settings.webhooks.length === 0) return null;
  const offered = offeredEvents();
  const names = new Map(settings.webhooks.map((hook) => [hook.id, hook.name]));

  return h.section
    .class("group")
    .attr("aria-label", "Recent deliveries")
    .children(
      h.header
        .class("card-head")
        .children(
          h.div
            .class("grow")
            .children(
              h.b("Recent deliveries"),
              h.small("The last 50, kept for 30 days.")
            )
        ),
      settings.deliveries.length === 0
        ? h.p.class("empty-line").children("No deliveries yet")
        : h.ul.class("deliveries").children(
            settings.deliveries.map((delivery) =>
              h.li
                .key(delivery.id)
                .class("delivery")
                .children(
                  h.span.children(
                    h.b(
                      delivery.eventType === "webhook.test"
                        ? "Webhook test"
                        : (offered.get(delivery.eventType)?.label ??
                            delivery.eventType)
                    ),
                    h.small(
                      ` · ${names.get(delivery.webhookId) ?? "Deleted endpoint"}`
                    )
                  ),
                  Chip(
                    h,
                    delivery.status === "delivered"
                      ? "Delivered"
                      : delivery.status === "failed"
                        ? "Failed"
                        : "Pending",
                    delivery.status === "delivered"
                      ? "ok"
                      : delivery.status === "failed"
                        ? "warn"
                        : "quiet"
                  ),
                  h.small(
                    `${when(delivery.lastAttemptAt)}${delivery.attempts > 1 ? ` · ${delivery.attempts} attempts` : ""}${delivery.responseStatus === null ? "" : ` · HTTP ${delivery.responseStatus}`}${delivery.error === null ? "" : ` · ${delivery.error}`}`
                  )
                )
            )
          )
    );
}

export const WebhooksPage = WebhooksPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetWebhooks.layer,
      CreateWebhook.layer,
      UpdateWebhook.layer,
      DeleteWebhook.layer,
      RotateWebhookSecret.layer,
      TestWebhook.layer,
      Router.Push.layer,
      Router.Replace.layer,
      Router.Back.layer
    ).pipe(Layer.provide(CoreClient.layer))
  )
);
