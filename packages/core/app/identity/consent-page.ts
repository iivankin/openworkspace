import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Checkbox } from "effect/ui/kit";
import { Ban, ChevronDown, ShieldAlert, TriangleAlert } from "lucide";

import type {
  ConsentRequest,
  ConsentScope,
} from "../../shared/api/groups/identity.ts";
import { ACCESS_SCOPE, allowsEnough, groupScopes } from "../../shared/oidc.ts";
import {
  AccessAlert,
  AccessCard,
  AccessHeading,
  AccessLoading,
  AccessUnavailable,
  accessFailure,
} from "../access/access-card.ts";
import { Icon } from "../components/icon.ts";
import { OpenAddress } from "../services/browser.ts";
import { CoreClient } from "../services/core-client.ts";
import { DecideConsent, GetConsent } from "./identity-queries.ts";

export const ConsentMessage = UiSchema.TaggedEnum({
  ToggledScopeCheckbox: { id: Schema.String, checked: Schema.Boolean },
  ToggledGroupCheckbox: { group: Schema.String, checked: Schema.Boolean },
  ClickedGroup: { group: Schema.String },
  ClickedAllow: {},
  ClickedDeny: {},
  SucceededDecideConsent: { redirectTo: Schema.String },
  FailedDecideConsent: { message: Schema.String },
});

/** The scopes allowed now: the person's choice, or until they change something, the defaults. */
const chosenScopes = (
  request: ConsentRequest,
  chosen: readonly string[] | null
) =>
  chosen ??
  request.scopes.filter((scope) => scope.allowed).map((scope) => scope.id);

export const ConsentPageNoDeps = Html.component({
  name: "ConsentPage",
  props: Schema.Struct({
    requestId: Schema.String,
    logoUrl: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    /** Null until the person changes something: until then, the defaults. */
    chosen: Schema.NullOr(Schema.Array(Schema.String)),
    /** Groups unfolded or folded by hand; the rest follow the default (unfolded when there's one). */
    toggled: Schema.Array(Schema.String),
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** Where an app of its own scheme (cursor://…) is opened: this page stays behind it. */
    returnTo: Schema.NullOr(Schema.String),
  }),
  message: ConsentMessage,
  queries: {
    consent: {
      query: GetConsent,
      args: ({ props }) => ({ params: { id: props.requestId } }),
    },
  },
  restore: (model) => ({ ...model, submitting: false, error: null }),
}).make({
  init: () => ({
    chosen: null,
    toggled: [],
    submitting: false,
    error: null,
    returnTo: null,
  }),
  update: ($, message) => {
    const request = AsyncResult.isSuccess($.queries.consent)
      ? $.queries.consent.value.request
      : null;

    const choose = (ids: readonly string[], allowed: boolean) => {
      if (request === null) return $.model;
      const chosen = chosenScopes(request, $.model.chosen);

      return $.evolve({
        chosen: allowed
          ? [...new Set([...chosen, ...ids])]
          : chosen.filter((id) => !ids.includes(id)),
      });
    };

    const decide = (scopes: readonly string[] | null) =>
      $.model.submitting
        ? $.model
        : $.evolve({ submitting: true, error: null }).run(
            DecideConsent.make({
              params: { id: $.props.requestId },
              payload:
                scopes === null
                  ? { approved: false }
                  : { approved: true, scopes },
            }).pipe(
              Command.match({
                onSuccess: ({ redirectTo }) =>
                  ConsentMessage.SucceededDecideConsent({ redirectTo }),
                onFailure: (error) =>
                  ConsentMessage.FailedDecideConsent({
                    message: accessFailure(error),
                  }),
              })
            )
          );

    return ConsentMessage.match(message, {
      ToggledScopeCheckbox: ({ id, checked }) => choose([id], checked),
      ToggledGroupCheckbox: ({ group, checked }) =>
        choose(
          (request?.scopes ?? [])
            .filter((scope) => scope.group === group && !scope.required)
            .map((scope) => scope.id),
          checked
        ),
      ClickedGroup: ({ group }) =>
        $.evolve({
          toggled: (toggled) =>
            toggled.includes(group)
              ? toggled.filter((g) => g !== group)
              : [...toggled, group],
        }),
      ClickedAllow: () =>
        request === null
          ? $.model
          : decide(chosenScopes(request, $.model.chosen)),
      ClickedDeny: () => decide(null),
      SucceededDecideConsent: ({ redirectTo }) =>
        $.evolve({
          returnTo: /^https?:/iu.test(redirectTo) ? null : redirectTo,
        }).run(OpenAddress.make({ url: redirectTo })),
      FailedDecideConsent: ({ message: failure }) =>
        $.evolve({ submitting: false, error: failure }),
    });
  },
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.consent)
        ? `Allow ${queries.consent.value.request.clientName}?`
        : "Allow access"
    ),
  ],
  view: (h, model) => {
    const scopeRow = (scope: ConsentScope, chosen: readonly string[]) =>
      Checkbox(h, {
        key: `scope-${scope.id}`,
        props: { checked: chosen.includes(scope.id), disabled: scope.required },
        onEmit: {
          Toggled: ({ checked }) =>
            ConsentMessage.ToggledScopeCheckbox({ id: scope.id, checked }),
        },
        view: (checkbox) =>
          // The scope's name only as a tooltip: people read what it does.
          h.label
            .class(
              "scope-item",
              scope.required && "locked",
              scope.dangerous && "danger"
            )
            .attr("title", scope.id)
            .children(
              checkbox
                .root(h.button.class("check"))
                .children(checkbox.indicator(h.span)),
              h.span.class("text").children(scope.label),
              scope.isNew && h.span.class("chip chip-blue").children("New")
            ),
      });

    const section = (
      group: { readonly group: string; readonly title: string },
      scopes: readonly ConsentScope[],
      chosen: readonly string[],
      single: boolean
    ) => {
      const choices = scopes.filter((scope) => !scope.required);
      const count = scopes.filter((scope) => chosen.includes(scope.id)).length;
      const all = count === scopes.length;
      const open = single !== model.toggled.includes(group.group);
      const listId = h.id("scopes", group.group);

      return h.section
        .key(group.group)
        .attr("aria-label", group.title)
        .children(
          h.div.class("scope-head").children(
            Checkbox(h, {
              key: `group-${group.group}`,
              props: {
                checked: all,
                indeterminate: count > 0 && !all,
                disabled: choices.length === 0,
              },
              onEmit: {
                Toggled: () =>
                  ConsentMessage.ToggledGroupCheckbox({
                    group: group.group,
                    checked: !all,
                  }),
              },
              view: (checkbox) =>
                checkbox
                  .root(
                    h.button
                      .class("check")
                      .attr(
                        "aria-label",
                        `Allow everything under ${group.title}`
                      )
                  )
                  .children(checkbox.indicator(h.span)),
            }),
            h.button
              .class("scope-toggle")
              .attrs({
                type: "button",
                "aria-expanded": open ? "true" : "false",
                "aria-controls": listId,
              })
              .on("click", ConsentMessage.ClickedGroup({ group: group.group }))
              .children(
                h.span(group.title),
                scopes.some((scope) => scope.isNew) &&
                  h.span.class("chip chip-blue").children("New"),
                h.span.class("count").children(`${count} of ${scopes.length}`),
                h.span.class("chev").children(Icon(h, ChevronDown))
              )
          ),
          h.ul
            .id(listId)
            .class("scope-list")
            .attr("hidden", open ? undefined : "")
            .children(
              scopes.map((scope) =>
                h.li.key(scope.id).children(scopeRow(scope, chosen))
              )
            )
        );
    };

    const page = (request: ConsentRequest) => {
      const selfRegistered = request.clientRegistration !== "admin";

      const workspaceAccess = request.scopes.some(
        (scope) => scope.group !== "identity"
      );

      const nothingToGrant = request.scopes.length === 0;
      const chosen = chosenScopes(request, model.chosen);
      const groups = groupScopes(request.scopes);
      const busy = model.submitting;

      return h.div.class("consent-body").children(
        selfRegistered
          ? [
              AccessHeading(
                h,
                `Allow ${request.clientName} to use your account?`,
                "An app wants to work with your workspace through OpenWorkspace, on your behalf."
              ),
              // Hosts wrap, never cut: their end names who it is.
              h.dl
                .class("consent-facts")
                .children(
                  request.clientHost !== null &&
                    h.div.children(
                      h.dt("Published by"),
                      h.dd(request.clientHost)
                    ),
                  h.div.children(
                    h.dt("Returns you to"),
                    h.dd(request.redirectHost)
                  )
                ),
              h.p
                .class("consent-note")
                .children(
                  Icon(h, TriangleAlert),
                  h.span.children(
                    request.redirectElsewhere
                      ? [
                          "It sends you back to ",
                          h.span.class("code").children(request.redirectHost),
                          ", not to ",
                          h.span
                            .class("code")
                            .children(request.clientHost ?? ""),
                          ", which published it. That is normal for apps on your own computer; otherwise it may be an impostor. ",
                        ]
                      : request.clientHost === null
                        ? "The app named itself; OpenWorkspace has not verified it. "
                        : null,
                    "Continue only if you just connected it yourself. You can disconnect it any time in Settings → Connected apps."
                  )
                ),
            ]
          : AccessHeading(
              h,
              `Continue to ${request.clientName}`,
              workspaceAccess
                ? "This application wants to work with your workspace for you, besides confirming who you are."
                : "This application is asking OpenWorkspace to confirm your identity."
            ),
        nothingToGrant
          ? h.p
              .class("consent-empty")
              .children(
                `Nothing ${request.clientName} asked for is available to you, so there is nothing to allow.`
              )
          : [
              h.p
                .class("consent-label")
                .children(`Choose what ${request.clientName} may do`),
              h.div
                .class("consent-scopes")
                .attr("aria-label", "Requested permissions")
                .children(
                  groups.map((group) =>
                    section(
                      group,
                      request.scopes.filter(
                        (scope) => scope.group === group.group
                      ),
                      chosen,
                      groups.length === 1
                    )
                  )
                ),
              chosen.includes(ACCESS_SCOPE) &&
                h.div
                  .class("consent-danger")
                  .attrs({
                    role: "note",
                    "aria-label": "Account takeover risk",
                  })
                  .children(
                    h.b.children(
                      Icon(h, ShieldAlert),
                      "Full control over people's access"
                    ),
                    h.span(
                      `${request.clientName} could make anyone an administrator, change what people may manage, and create recovery links that take over their accounts, including yours. Allow this only for an app you trust with the whole workspace.`
                    ),
                    h.span.class("code").children(ACCESS_SCOPE)
                  ),
            ],
        request.unavailableScopes.length > 0 &&
          h.section
            .class("consent-unavailable")
            .attr("aria-label", "Not available to you")
            .children(
              h.h2("Not available to you"),
              h.ul.children(
                request.unavailableScopes.map((scope) =>
                  h.li.key(scope.id).children(Icon(h, Ban), h.span(scope.label))
                )
              ),
              h.p("Your role doesn't include these, so the app won't get them.")
            ),
        model.error !== null && AccessAlert(h, model.error),
        nothingToGrant
          ? h.button
              .class("btn btn-quiet btn-wide")
              .disabled(busy)
              .on("click", ConsentMessage.ClickedDeny())
              .children("Back to the app")
          : h.div.class("consent-actions").children(
              h.button
                .class("btn btn-quiet")
                .disabled(busy)
                .on("click", ConsentMessage.ClickedDeny())
                .children("Deny"),
              h.button
                .class("btn btn-primary")
                .disabled(
                  busy ||
                    !allowsEnough(
                      request.scopes.map((scope) => scope.id),
                      chosen
                    )
                )
                .on("click", ConsentMessage.ClickedAllow())
                .children(
                  selfRegistered || workspaceAccess ? "Allow" : "Continue"
                )
            )
      );
    };

    const body = AsyncResult.match(h.queries.consent, {
      onInitial: () => AccessLoading(h),
      onFailure: () =>
        h.div.class("consent-body").children(
          AccessUnavailable(h, {
            title: "Request expired",
            detail:
              "This authorization request expired or belongs to another session. Go back to the app and try again.",
            action: "Go to OpenWorkspace",
          })
        ),
      onSuccess: ({ value: { request } }) =>
        model.returnTo === null
          ? page(request)
          : h.div
              .class("consent-body")
              .children(
                AccessHeading(
                  h,
                  `Return to ${request.clientName}`,
                  "You're done here and can close this page. If the app didn't open, open it below."
                ),
                h.a
                  .class("btn btn-primary btn-wide")
                  .attr("href", model.returnTo)
                  .children(`Open ${request.clientName}`)
              ),
    });

    return AccessCard(h, {
      logoUrl: h.props.logoUrl,
      wide: true,
      body: [body],
    });
  },
});

export const ConsentPage = ConsentPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Layer.mergeAll(GetConsent.layer, DecideConsent.layer).pipe(
        Layer.provide(CoreClient.layer)
      ),
      OpenAddress.layer
    )
  )
);
