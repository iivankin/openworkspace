import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight, FileKey2, Plus, Shield } from "lucide";

import "../../styles/admin-apps.css";

import type { AdminState } from "../../../shared/api/groups/admin-people.ts";
import { Icon } from "../../components/icon.ts";
import { AppRoute } from "../../routes.ts";
import { CoreClient } from "../../services/core-client.ts";
import {
  Banner,
  Chip,
  DashedPrompt,
  LoadingRows,
  PageHeader,
} from "../../ui/blocks.ts";
import { StepDialog } from "../../ui/dialog-route.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import {
  OneTimeSecretDialog,
  Secret,
} from "../../ui/one-time-secret-dialog.ts";
import { GetAdminState } from "../admin-queries.ts";
import { AppDetail } from "./app-detail.ts";
import { AppWizard } from "./app-wizard.ts";
import {
  CreateOidcClient,
  CreateSamlApplication,
  DeleteOidcClient,
  DeleteSamlApplication,
  GetOidcProvisioning,
  GetSamlApplication,
  GetSamlProvisioning,
  ParseSamlMetadata,
  RemoveOidcProvisioning,
  RemoveSamlProvisioning,
  RotateOidcClientSecret,
  SaveOidcProvisioning,
  SaveSamlProvisioning,
  SyncOidcProvisioning,
  SyncSamlProvisioning,
  TestOidcProvisioning,
  TestSamlProvisioning,
  UpdateOidcClient,
  UpdateSamlApplication,
} from "./apps-queries.ts";

const AppsFailed = FailedLoad("admin/AppsFailed", GetAdminState);

export const AppsPageMessage = UiSchema.TaggedEnum({
  ReceivedSecret: { secret: Secret },
  ClosedSecretDialog: {},
});

const appHref = (id: string) =>
  AppRoute.AdminItem.href({ params: { section: "sso-applications", id } });

/**
 * Administration → Single sign-on apps: the list, the "new" wizard and each
 * app's page. Stays mounted across them, so a new client secret is shown
 * once in a dialog that outlives the step that made it.
 */
export const AppsPageNoDeps = Html.component({
  name: "AppsPage",
  props: Schema.Struct({
    id: Schema.NullOr(Schema.String),
    admin: Schema.Boolean,
    /** The open app's tab: the URL's `?tab=`. */
    tab: Schema.NullOr(Schema.String),
    /** The open app's dialog: the URL's `?dialog=`. */
    dialog: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ secret: Schema.NullOr(Secret) }),
  message: AppsPageMessage,
  queries: { state: { query: GetAdminState, args: () => ({}) } },
  // A secret is shown once, never brought back by Back.
  restore: () => ({ secret: null }),
}).make({
  init: () => ({ secret: null }),
  update: {
    ReceivedSecret: ($, { secret }) => $.evolve({ secret }),
    ClosedSecretDialog: ($) => $.evolve({ secret: null }),
  },
  view: (h, model) => {
    const { id } = h.props;

    return h.div.class("apps-section").children(
      id === "new"
        ? AppWizard(h, {
            key: "new",
            props: { admin: h.props.admin },
            onEmit: {
              ReceivedSecret: ({ secret }) =>
                AppsPageMessage.ReceivedSecret({ secret }),
            },
          })
        : id === null
          ? AsyncResult.match(keepLoaded(h.queries.state), {
              onInitial: () =>
                h.div.children(
                  PageHeader(h, "Single sign-on apps"),
                  LoadingRows(h, 3)
                ),
              onFailure: () =>
                h.div.children(
                  PageHeader(h, "Single sign-on apps"),
                  AppsFailed(h, { key: "failed", props: { what: "the apps" } })
                ),
              onSuccess: ({ value }) => AppList(h, value),
            })
          : AppDetail(h, {
              key: `app-${id}`,
              props: {
                id,
                admin: h.props.admin,
                tab: h.props.tab,
                dialog: h.props.dialog,
              },
              onEmit: {
                ReceivedSecret: ({ secret }) =>
                  AppsPageMessage.ReceivedSecret({ secret }),
              },
            }),
      OneTimeSecretDialog(h, {
        key: "secret",
        secret: model.secret,
        what: "client secret",
        where: "the app's single sign-on settings",
        onClose: AppsPageMessage.ClosedSecretDialog(),
      })
    );
  },
});

function AppList<M>(h: Html.H<M>, state: AdminState) {
  const rows = [
    ...state.oidcClients.map((app) => ({
      protocol: "oidc" as const,
      id: app.id,
      name: app.name,
      detail: app.redirectUris[0] ?? app.id,
      managed: app.managedBy === "deployment",
      enabled: app.enabled,
    })),
    ...state.samlApplications.map((app) => ({
      protocol: "saml" as const,
      id: app.id,
      name: app.name,
      detail: app.entityId,
      managed: app.managedBy === "deployment",
      enabled: app.enabled,
    })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const notReady = [
    state.oidcProvider.configured ? null : "OpenID Connect",
    state.samlProvider.configured ? null : "SAML",
  ].filter((item) => item !== null);

  const add = h.a
    .class("btn btn-primary btn-sm")
    .attr("href", appHref("new"))
    .children(Icon(h, Plus), "Add an app");

  return h.div.children(
    h.header
      .class("ph ph-row")
      .children(
        h.div.children(
          h.h1("Single sign-on apps"),
          h.p
            .class("lede")
            .children("Apps people sign in to with their workspace account.")
        ),
        rows.length > 0 && add
      ),
    notReady.length > 0 &&
      Banner(h, {
        title: `${notReady.join(" and ")} sign-in isn't set up in this deployment yet`,
        detail:
          "Apps can be added, but nobody can sign in to them until it is.",
      }),
    rows.length === 0
      ? DashedPrompt(h, {
          title: "No apps yet",
          detail:
            "Add an app to let people sign in to it with their workspace account.",
          action: add,
        })
      : h.ul
          .class("group app-list")
          .attr("aria-label", "Single sign-on apps")
          .children(
            rows.map((row) =>
              h.li.key(row.id).children(
                h.a
                  .class("row app-row")
                  .attr("href", appHref(row.id))
                  .children(
                    h.span
                      .class("app-mark")
                      .children(
                        Icon(h, row.protocol === "oidc" ? Shield : FileKey2)
                      ),
                    h.span
                      .class("grow")
                      .children(
                        h.b(row.name),
                        h.small.class("code").children(row.detail)
                      ),
                    h.span
                      .class("chips")
                      .children(
                        Chip(
                          h,
                          row.protocol === "oidc" ? "OIDC" : "SAML",
                          "blue"
                        ),
                        row.managed && Chip(h, "Managed by deployment"),
                        !row.enabled && Chip(h, "Off", "warn")
                      ),
                    h.span.class("chev").children(Icon(h, ChevronRight))
                  )
              )
            )
          )
  );
}

export const AppsPage = AppsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetAdminState.layer,
      GetSamlApplication.layer,
      GetOidcProvisioning.layer,
      GetSamlProvisioning.layer,
      CreateOidcClient.layer,
      UpdateOidcClient.layer,
      DeleteOidcClient.layer,
      RotateOidcClientSecret.layer,
      ParseSamlMetadata.layer,
      CreateSamlApplication.layer,
      UpdateSamlApplication.layer,
      DeleteSamlApplication.layer,
      SaveOidcProvisioning.layer,
      SaveSamlProvisioning.layer,
      RemoveOidcProvisioning.layer,
      RemoveSamlProvisioning.layer,
      SyncOidcProvisioning.layer,
      SyncSamlProvisioning.layer,
      TestOidcProvisioning.layer,
      TestSamlProvisioning.layer,
      Router.Push.layer,
      StepDialog.layer
    ).pipe(Layer.provide(CoreClient.layer))
  )
);
