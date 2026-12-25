import { Effect, Option, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, FormFocusInvalid, RadioGroup } from "effect/ui/kit";
import { Check, ChevronLeft } from "lucide";

import { SamlMetadataDraft } from "../../../shared/api/groups/admin-apps.ts";
import { Icon } from "../../components/icon.ts";
import { AppRoute } from "../../routes.ts";
import { failureMessage } from "../../session/sign-in-page.ts";
import { ActionFailed } from "../../ui/action-failed.ts";
import { LoadingRows } from "../../ui/blocks.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { verbatim } from "../../ui/text-field.ts";
import { GetAdminState } from "../admin-queries.ts";
import type { SamlValues } from "./app-form.ts";
import {
  AccessTeamDraft,
  newOidcValues,
  newSamlValues,
  oidcPayload,
  oidcAdvancedInvalid,
  OidcForm,
  Protocol,
  refusedField,
  samlAdvancedInvalid,
  samlLaunchUrl,
  samlPayload,
  SamlForm,
  samlValuesFromMetadata,
  testSignIn,
} from "./app-form.ts";
import {
  CreateOidcClient,
  CreateSamlApplication,
  ParseSamlMetadata,
} from "./apps-queries.ts";
import {
  Advanced,
  OidcProviderDetails,
  SamlProviderDetails,
  TestSignIn,
} from "./fields.ts";
import {
  changeOidc,
  applyAttributePreset,
  changeSaml,
  OidcAccessFields,
  OidcAdvancedFields,
  OidcFlag,
  OidcNameField,
  OidcRedirectField,
  OidcText,
  SamlAccessFields,
  SamlAdvancedFields,
  SamlConnectionFields,
  SamlFlag,
  SamlText,
} from "./forms.ts";
import type { OidcEdits, SamlEdits } from "./forms.ts";

const WizardTeamsFailed = FailedLoad("admin/WizardTeamsFailed", GetAdminState);

const AppNavigation = Router.navigable(AppRoute);

const WizardForm = Html.ref("AppWizardForm", "form");

/** The second step is read from its top, not from where "Add app" was pressed. */
const ShowSecondStep = Mount.make(
  "admin/ShowSecondStep",
  { args: {} },
  (header: HTMLElement) =>
    Effect.sync(() => header.scrollIntoView({ block: "center" })).pipe(
      Effect.as(Component.noop)
    )
);

const MetadataMode = Schema.Literals(["url", "xml"]);

const Created = Schema.Struct({
  protocol: Protocol,
  id: Schema.String,
  name: Schema.String,
  clientType: Schema.Literals(["public", "confidential"]),
  appUrls: Schema.Array(Schema.String),
  allowIdpInitiated: Schema.Boolean,
});

const AttributeNames = Schema.Struct({
  emailAttributeName: Schema.String,
  nameAttributeName: Schema.String,
  groupsAttributeName: Schema.String,
  firstNameAttributeName: Schema.String,
  lastNameAttributeName: Schema.String,
});

export const AppWizardMessage = UiSchema.TaggedEnum({
  PickedProtocol: { protocol: Protocol },
  UpdatedOidcText: { name: OidcText, value: Schema.String },
  LeftOidcField: { name: OidcText },
  ToggledOidcFlag: { name: OidcFlag, checked: Schema.Boolean },
  PickedClientType: { value: Schema.Literals(["public", "confidential"]) },
  ChangedOidcScopes: { value: Schema.Array(Schema.String) },
  ChangedOidcAccessTeams: { value: Schema.Array(AccessTeamDraft) },
  UpdatedSamlText: { name: SamlText, value: Schema.String },
  LeftSamlField: { name: SamlText },
  ToggledSamlFlag: { name: SamlFlag, checked: Schema.Boolean },
  PickedNameIdFormat: { value: Schema.Literals(["email", "persistent"]) },
  ChangedSamlAccessTeams: { value: Schema.Array(AccessTeamDraft) },
  PickedAttributePreset: { value: AttributeNames },
  ToggledAdvanced: { open: Schema.Boolean },
  PickedMetadataMode: { mode: MetadataMode },
  UpdatedMetadataSource: { value: Schema.String },
  ClickedImportMetadata: {},
  SucceededParseMetadata: { draft: SamlMetadataDraft },
  FailedParseMetadata: { message: Schema.String },
  SubmittedWizard: {},
  SucceededCreateApp: {
    created: Created,
    secret: Schema.NullOr(Schema.String),
  },
  FailedCreateApp: { message: Schema.String },
  ClickedOpenApp: {},
});

type Message = typeof AppWizardMessage.Type;

/** What the wizard tells the page: a new app's client secret, shown once there. */
export const AppWizardEvents = UiSchema.TaggedEnum({
  ReceivedSecret: { secret: Schema.String },
});

const protocols = [
  {
    value: "oidc",
    label: "OpenID Connect (OIDC, OAuth)",
    detail:
      "The app's SSO settings ask for a client ID and secret, an issuer, or a discovery URL.",
  },
  {
    value: "saml",
    label: "SAML",
    detail:
      "The app's SSO settings mention SAML, an entity ID, an ACS URL, metadata, or a certificate.",
  },
] as const;

const oidcEdits: OidcEdits<Message> = {
  text: (name, value) => AppWizardMessage.UpdatedOidcText({ name, value }),
  blur: (name) => AppWizardMessage.LeftOidcField({ name }),
  flag: (name, checked) => AppWizardMessage.ToggledOidcFlag({ name, checked }),
  clientType: (value) => AppWizardMessage.PickedClientType({ value }),
  scopes: (value) => AppWizardMessage.ChangedOidcScopes({ value }),
  accessTeams: (value) => AppWizardMessage.ChangedOidcAccessTeams({ value }),
};

const samlEdits: SamlEdits<Message> = {
  text: (name, value) => AppWizardMessage.UpdatedSamlText({ name, value }),
  blur: (name) => AppWizardMessage.LeftSamlField({ name }),
  flag: (name, checked) => AppWizardMessage.ToggledSamlFlag({ name, checked }),
  nameIdFormat: (value) => AppWizardMessage.PickedNameIdFormat({ value }),
  accessTeams: (value) => AppWizardMessage.ChangedSamlAccessTeams({ value }),
  attributes: (value) => AppWizardMessage.PickedAttributePreset({ value }),
};

/**
 * Adding an app: say how it signs people in, fill in what it shows on its
 * SSO settings page, then give it this workspace's values and test sign-in.
 */
export const AppWizard = Html.component({
  name: "AppWizard",
  props: Schema.Struct({ admin: Schema.Boolean }),
  model: Schema.Struct({
    protocol: Schema.NullOr(Protocol),
    oidc: OidcForm.State,
    saml: SamlForm.State,
    advanced: Schema.Boolean,
    metadataMode: MetadataMode,
    metadataSource: Schema.String,
    metadataError: Schema.NullOr(Schema.String),
    metadataWarnings: Schema.Array(Schema.String),
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    created: Schema.NullOr(Created),
  }),
  message: AppWizardMessage,
  events: AppWizardEvents,
  queries: { state: { query: GetAdminState, args: () => ({}) } },
  restore: (model) => ({ ...model, submitting: false }),
}).make({
  init: () => ({
    protocol: null,
    oidc: OidcForm.init(newOidcValues()),
    saml: SamlForm.init(newSamlValues()),
    advanced: false,
    metadataMode: "url" as const,
    metadataSource: "",
    metadataError: null,
    metadataWarnings: [],
    submitting: false,
    error: null,
    created: null,
  }),
  update: {
    PickedProtocol: ($, { protocol }) => $.evolve({ protocol, error: null }),
    UpdatedOidcText: ($, { name, value }) =>
      $.evolve({ oidc: (s) => changeOidc(s, name, value) }),
    LeftOidcField: ($, { name }) =>
      $.evolve({ oidc: (s) => OidcForm.blur(s, name) }),
    ToggledOidcFlag: ($, { name, checked }) =>
      $.evolve({ oidc: (s) => changeOidc(s, name, checked) }),
    PickedClientType: ($, { value }) =>
      $.evolve({
        oidc: (s) => {
          const next = changeOidc(s, "clientType", value);

          return value === "public"
            ? changeOidc(next, "requirePkce", true)
            : next;
        },
      }),
    ChangedOidcScopes: ($, { value }) =>
      $.evolve({ oidc: (s) => changeOidc(s, "allowedScopes", value) }),
    ChangedOidcAccessTeams: ($, { value }) =>
      $.evolve({ oidc: (s) => changeOidc(s, "accessTeams", value) }),
    UpdatedSamlText: ($, { name, value }) =>
      $.evolve({ saml: (s) => changeSaml(s, name, value) }),
    LeftSamlField: ($, { name }) =>
      $.evolve({ saml: (s) => SamlForm.blur(s, name) }),
    ToggledSamlFlag: ($, { name, checked }) =>
      $.evolve({ saml: (s) => changeSaml(s, name, checked) }),
    PickedNameIdFormat: ($, { value }) =>
      $.evolve({ saml: (s) => changeSaml(s, "nameIdFormat", value) }),
    ChangedSamlAccessTeams: ($, { value }) =>
      $.evolve({ saml: (s) => changeSaml(s, "accessTeams", value) }),
    PickedAttributePreset: ($, { value }) =>
      $.evolve({ saml: (s) => applyAttributePreset(s, value) }),
    ToggledAdvanced: ($, { open }) => $.evolve({ advanced: open }),
    PickedMetadataMode: ($, { mode }) =>
      $.evolve({ metadataMode: mode, metadataSource: "", metadataError: null }),
    UpdatedMetadataSource: ($, { value }) =>
      $.evolve({ metadataSource: value, metadataError: null }),
    ClickedImportMetadata: ($) => {
      const source = $.model.metadataSource.trim();

      if (source === "") {
        return $.evolve({
          metadataError: "Paste the app's metadata URL or its XML",
        });
      }

      return $.evolve({ metadataError: null }).run(
        ParseSamlMetadata.make({
          payload:
            $.model.metadataMode === "url" ? { url: source } : { xml: source },
        }).pipe(
          Command.match({
            onSuccess: ({ draft }) =>
              AppWizardMessage.SucceededParseMetadata({ draft }),
            onFailure: (error) =>
              AppWizardMessage.FailedParseMetadata({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededParseMetadata: ($, { draft }) => {
      const values = samlValuesFromMetadata($.model.saml.values, draft);

      const changeIfDifferent = <K extends keyof SamlValues>(
        state: typeof $.model.saml,
        key: K
      ) =>
        state.values[key] === values[key]
          ? state
          : changeSaml(state, key, values[key]);

      let { saml } = $.model;

      for (const key of Struct.keys(values)) {
        saml = changeIfDifferent(saml, key);
      }

      return $.evolve({
        saml,
        metadataWarnings: draft.warnings,
        metadataSource: "",
      });
    },
    FailedParseMetadata: ($, { message }) =>
      $.evolve({ metadataError: message }),
    SubmittedWizard: ($) => {
      if ($.model.submitting || $.model.protocol === null) return $.model;

      if ($.model.protocol === "oidc") {
        const oidc = OidcForm.submit($.model.oidc);

        return Option.match(OidcForm.validate(oidc).value, {
          onNone: () =>
            $.evolve({
              oidc,
              advanced: (open) => open || oidcAdvancedInvalid(oidc),
            }).run(FormFocusInvalid.make({ ref: WizardForm })),
          onSome: (values) => {
            const payload = oidcPayload(values);

            const created = {
              protocol: "oidc" as const,
              name: payload.name,
              clientType: payload.clientType,
              appUrls: payload.redirectUris,
              allowIdpInitiated: false,
            };

            return $.evolve({ oidc, submitting: true, error: null }).run(
              CreateOidcClient.make({ payload }).pipe(
                Command.match({
                  onSuccess: (result) =>
                    AppWizardMessage.SucceededCreateApp({
                      created: { ...created, id: result.clientId },
                      secret: result.clientSecret,
                    }),
                  onFailure: (error) =>
                    AppWizardMessage.FailedCreateApp({
                      message: failureMessage(error),
                    }),
                })
              )
            );
          },
        });
      }

      const saml = SamlForm.submit($.model.saml);

      return Option.match(SamlForm.validate(saml).value, {
        onNone: () =>
          $.evolve({
            saml,
            advanced: (open) => open || samlAdvancedInvalid(saml),
          }).run(FormFocusInvalid.make({ ref: WizardForm })),
        onSome: (values) => {
          const payload = samlPayload(values);

          const created = {
            protocol: "saml" as const,
            name: payload.name,
            clientType: "confidential" as const,
            appUrls: [payload.acsUrl],
            allowIdpInitiated: payload.allowIdpInitiated,
          };

          return $.evolve({ saml, submitting: true, error: null }).run(
            CreateSamlApplication.make({ payload }).pipe(
              Command.match({
                onSuccess: (result) =>
                  AppWizardMessage.SucceededCreateApp({
                    created: { ...created, id: result.applicationId },
                    secret: null,
                  }),
                onFailure: (error) =>
                  AppWizardMessage.FailedCreateApp({
                    message: failureMessage(error),
                  }),
              })
            )
          );
        },
      });
    },
    SucceededCreateApp: ($, { created, secret }) => {
      const step = $.evolve({ submitting: false, created });

      return secret === null
        ? step
        : step.emit(AppWizardEvents.ReceivedSecret({ secret }));
    },
    FailedCreateApp: ($, { message }) => {
      const field = refusedField(message);

      if (
        field !== null &&
        $.model.protocol === "oidc" &&
        (field === "name" || field === "redirectUri")
      ) {
        return $.evolve({
          submitting: false,
          oidc: (s) => OidcForm.reject(s, { [field]: [message] }),
        }).run(FormFocusInvalid.make({ ref: WizardForm }));
      }

      if (
        field !== null &&
        $.model.protocol === "saml" &&
        field !== "redirectUri"
      ) {
        return $.evolve({
          submitting: false,
          saml: (s) => SamlForm.reject(s, { [field]: [message] }),
        }).run(FormFocusInvalid.make({ ref: WizardForm }));
      }

      return $.evolve({ submitting: false, error: message });
    },
    ClickedOpenApp: ($) => {
      const { created } = $.model;

      if (created === null) return $.model;

      return $.run(
        AppNavigation.AdminItem.push({
          params: { section: "sso-applications", id: created.id },
        }).pipe(Command.asNoop)
      );
    },
  },
  view: (h, model) =>
    AsyncResult.match(keepLoaded(h.queries.state), {
      onInitial: () => LoadingRows(h, 3),
      onFailure: () =>
        WizardTeamsFailed(h, {
          key: "failed",
          props: { what: "the workspace's teams" },
        }),
      onSuccess: ({ value: state }) => {
        if (model.created !== null) {
          const { created } = model;

          const launchUrl =
            created.protocol === "saml"
              ? samlLaunchUrl(state.samlProvider.entityId, created.id)
              : null;

          return h.div.class("apps-page").children(
            h.header
              .key("added")
              .class("ph")
              .onMount(ShowSecondStep({}))
              .children(
                h.h1(`${created.name} added`),
                h.p
                  .class("lede")
                  .children(
                    "Now give the app this workspace's values, then check that sign-in works."
                  )
              ),
            created.protocol === "oidc"
              ? OidcProviderDetails(h, {
                  provider: state.oidcProvider,
                  clientId: created.id,
                  clientType: created.clientType,
                })
              : SamlProviderDetails(
                  h,
                  state.samlProvider,
                  created.allowIdpInitiated ? launchUrl : null
                ),
            h.section.class("group card-pad").children(
              h.b("Then test sign-in"),
              h.small
                .class("help")
                .children(
                  `After saving these in ${created.name}, check that it signs people in.`
                ),
              TestSignIn(
                h,
                testSignIn({
                  appUrls: created.appUrls,
                  launchUrl,
                  allowIdpInitiated: created.allowIdpInitiated,
                }),
                created.name
              ),
              h.footer
                .class("card-foot")
                .children(
                  h.button
                    .class("btn btn-primary")
                    .attr("type", "button")
                    .on("click", AppWizardMessage.ClickedOpenApp())
                    .children("Open app settings")
                )
            )
          );
        }

        const { protocol } = model;

        return h.form
          .ref(WizardForm)
          .class("apps-page wizard sheet-card")
          .attrs({ novalidate: "", "aria-label": "Add an app" })
          .on("submit", AppWizardMessage.SubmittedWizard())
          .children(
            h.header.class("ph").children(
              h.a
                .class("sections-back-link")
                .attrs({
                  "aria-label": "Back to Apps",
                  href: AppRoute.AdminSection.href({
                    params: { section: "sso-applications" },
                  }),
                })
                .children(Icon(h, ChevronLeft), "Apps"),
              h.h1("Add an app"),
              h.p
                .class("lede")
                .children(
                  "Open the app's single sign-on (SSO) settings next to this page; you'll copy values both ways."
                )
            ),
            h.div.class("f").children(
              h.span
                .class("l")
                .attr("id", h.id("protocol"))
                .children("How does the app sign people in?"),
              h.span
                .class("help")
                .children(
                  "Look at the words on the app's SSO settings page. If it offers both, pick OpenID Connect."
                ),
              RadioGroup(h, {
                key: "protocol",
                props: {
                  value: protocol,
                  items: protocols.map(({ value }) => ({ value })),
                },
                onEmit: {
                  Picked: ({ value }) =>
                    AppWizardMessage.PickedProtocol({
                      protocol: value === "saml" ? "saml" : "oidc",
                    }),
                },
                view: (group) =>
                  group
                    .root(
                      h.div
                        .class("radio-cards")
                        .attr("aria-labelledby", h.id("protocol"))
                    )
                    .children(
                      protocols.map((item) =>
                        group
                          .radio({
                            element: h.button
                              .key(item.value)
                              .class("radio-card"),
                            value: item.value,
                          })
                          .children(h.b(item.label), h.small(item.detail))
                      )
                    ),
              })
            ),
            protocol === "oidc" &&
              h.div.class("form-stack").children(
                OidcNameField(h, model.oidc, oidcEdits, model.submitting),
                OidcRedirectField(h, model.oidc, oidcEdits, model.submitting),
                OidcAccessFields(h, {
                  state: model.oidc,
                  edits: oidcEdits,
                  teams: state.teams,
                  scopes: state.availableScopes,
                  admin: h.props.admin,
                  readOnly: false,
                }),
                Advanced(h, {
                  open: model.advanced,
                  onToggle: (open) =>
                    AppWizardMessage.ToggledAdvanced({ open }),
                  body: OidcAdvancedFields(h, {
                    state: model.oidc,
                    edits: oidcEdits,
                    creating: true,
                    admin: h.props.admin,
                    disabled: model.submitting,
                  }),
                })
              ),
            protocol === "saml" &&
              h.div.class("form-stack").children(
                MetadataImport(h, model),
                SamlConnectionFields(
                  h,
                  model.saml,
                  samlEdits,
                  model.submitting
                ),
                SamlAccessFields(h, {
                  state: model.saml,
                  edits: samlEdits,
                  teams: state.teams,
                  readOnly: false,
                }),
                Advanced(h, {
                  open: model.advanced,
                  onToggle: (open) =>
                    AppWizardMessage.ToggledAdvanced({ open }),
                  body: SamlAdvancedFields(
                    h,
                    model.saml,
                    samlEdits,
                    model.submitting
                  ),
                })
              ),
            model.error !== null &&
              ActionFailed(h, {
                title: "The app wasn't added",
                message: model.error,
              }),
            h.footer.class("form-foot").children(
              h.a
                .class("btn btn-quiet")
                .attr(
                  "href",
                  AppRoute.AdminSection.href({
                    params: { section: "sso-applications" },
                  })
                )
                .children("Cancel"),
              h.button
                .class("btn btn-primary")
                .attr("type", "submit")
                .disabled(protocol === null || model.submitting)
                .children(
                  Icon(h, Check),
                  model.submitting ? "Adding…" : "Add app"
                )
            )
          );
      },
    }),
});

type MetadataModel = {
  readonly metadataMode: "url" | "xml";
  readonly metadataSource: string;
  readonly metadataError: string | null;
  readonly metadataWarnings: readonly string[];
};

/** "Paste the app's metadata URL or its XML": fills in the entity ID, ACS URL and certificate. */
function MetadataImport(h: Html.H<Message>, model: MetadataModel) {
  const importing = h.isRunning(ParseSamlMetadata);

  return h.section
    .class("group card-pad metadata")
    .attr("aria-label", "Import the app's metadata")
    .children(
      h.b("Fill in from the app's metadata"),
      h.small
        .class("help")
        .children(
          "Paste the app's metadata URL or its XML. You can also type the values below yourself."
        ),
      h.div
        .class("segm")
        .attr("role", "group")
        .attr("aria-label", "Metadata source")
        .children(
          h.button
            .attrs({
              type: "button",
              "aria-pressed": model.metadataMode === "url" ? "true" : "false",
            })
            .on("click", AppWizardMessage.PickedMetadataMode({ mode: "url" }))
            .children("Metadata URL"),
          h.button
            .attrs({
              type: "button",
              "aria-pressed": model.metadataMode === "xml" ? "true" : "false",
            })
            .on("click", AppWizardMessage.PickedMetadataMode({ mode: "xml" }))
            .children("Metadata XML")
        ),
      model.metadataMode === "url"
        ? h.input
            .class("input code")
            .attrs({
              type: "url",
              "aria-label": "Metadata URL",
              placeholder: "https://app.example.com/saml/metadata",
            })
            .value(model.metadataSource)
            .on("input", ({ value }) =>
              AppWizardMessage.UpdatedMetadataSource({ value })
            )
            // Enter reads the metadata; it doesn't submit the app's form.
            .on(
              "keydown",
              ({ key }) =>
                key === "Enter"
                  ? AppWizardMessage.ClickedImportMetadata()
                  : undefined,
              { preventDefault: true }
            )
        : h.textarea
            .class("input code")
            .attrs({
              "aria-label": "Metadata XML",
              rows: "4",
              placeholder: "<EntityDescriptor …>",
              ...verbatim,
            })
            .value(model.metadataSource)
            .on("input", ({ value }) =>
              AppWizardMessage.UpdatedMetadataSource({ value })
            ),
      h.div.class("preset-row").children(
        Button(h, {
          props: { disabled: importing, focusableWhenDisabled: true },
          onPress: AppWizardMessage.ClickedImportMetadata(),
        })
          .class("btn btn-quiet btn-sm")
          .children(importing ? "Reading…" : "Fill in from metadata")
      ),
      model.metadataError !== null &&
        h.span.class("err").attr("role", "alert").children(model.metadataError),
      model.metadataWarnings.map((warning) =>
        h.small.key(warning).class("inline-warn").children(warning)
      )
    );
}
