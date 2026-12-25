/**
 * The OIDC and SAML forms' fields as view functions, shared by the wizard
 * and the app page. The caller passes the form state and how each kind of
 * edit becomes its message.
 */
import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import { RadioGroup } from "effect/ui/kit";

import type {
  AdminTeam,
  ScopeInfo,
} from "../../../shared/api/groups/admin-people.ts";
import { TextField, verbatim } from "../../ui/text-field.ts";
import type { AccessTeamDraft, OidcValues, SamlValues } from "./app-form.ts";
import {
  microsoftSamlAttributes,
  OidcForm,
  SamlForm,
  simpleSamlAttributes,
} from "./app-form.ts";
import { ScopesField, SwitchRow, WhoCanSignIn } from "./fields.ts";

export const OidcText = Schema.Literals([
  "name",
  "redirectUri",
  "extraRedirectUris",
  "postLogoutRedirectUris",
  "allowedOrigins",
  "backchannelLogoutUri",
]);

export type OidcText = typeof OidcText.Type;

export const OidcFlag = Schema.Literals(["trusted", "enabled", "requirePkce"]);

export type OidcFlag = typeof OidcFlag.Type;

export const SamlText = Schema.Literals([
  "name",
  "entityId",
  "acsUrl",
  "emailAttributeName",
  "nameAttributeName",
  "groupsAttributeName",
  "firstNameAttributeName",
  "lastNameAttributeName",
  "spSigningCertificate",
]);

export type SamlText = typeof SamlText.Type;

export const SamlFlag = Schema.Literals([
  "signResponse",
  "requireSignedAuthnRequests",
  "allowIdpInitiated",
  "enabled",
]);

export type SamlFlag = typeof SamlFlag.Type;

/** How the form's edits become the caller's messages. */
export type OidcEdits<M> = {
  readonly text: (name: OidcText, value: string) => M;
  readonly blur: (name: OidcText) => M;
  readonly flag: (name: OidcFlag, checked: boolean) => M;
  readonly clientType: (value: "public" | "confidential") => M;
  readonly scopes: (value: readonly string[]) => M;
  readonly accessTeams: (value: readonly AccessTeamDraft[]) => M;
};

export type SamlEdits<M> = {
  readonly text: (name: SamlText, value: string) => M;
  readonly blur: (name: SamlText) => M;
  readonly flag: (name: SamlFlag, checked: boolean) => M;
  readonly nameIdFormat: (value: "email" | "persistent") => M;
  readonly accessTeams: (value: readonly AccessTeamDraft[]) => M;
  /** Sets several attribute names at once (the presets). */
  readonly attributes: (value: typeof simpleSamlAttributes) => M;
};

type OidcState = typeof OidcForm.State.Type;

type SamlState = typeof SamlForm.State.Type;

/** Apply a typed edit to the OIDC form. */
export const changeOidc = <K extends keyof OidcValues>(
  state: OidcState,
  name: K,
  value: OidcValues[K]
) => OidcForm.change(state, name, value);

export const changeSaml = <K extends keyof SamlValues>(
  state: SamlState,
  name: K,
  value: SamlValues[K]
) => SamlForm.change(state, name, value);

/** The attribute names an attribute preset sets, in the form's order. */
const attributeNameKeys = [
  "emailAttributeName",
  "nameAttributeName",
  "groupsAttributeName",
  "firstNameAttributeName",
  "lastNameAttributeName",
] as const;

/** Apply an attribute preset to the SAML form; teams stay off when they were off. */
export function applyAttributePreset(
  state: SamlState,
  preset: Pick<SamlValues, (typeof attributeNameKeys)[number]>
) {
  let next = state;

  for (const key of attributeNameKeys) {
    const keepTeamsOff =
      key === "groupsAttributeName" &&
      next.values.groupsAttributeName.trim() === "";

    next = changeSaml(next, key, keepTeamsOff ? "" : preset[key]);
  }

  return next;
}

const text = <M, K extends string>(
  h: Html.H<M>,
  options: {
    readonly name: K;
    readonly label: string;
    readonly value: string;
    readonly field: Parameters<typeof TextField>[1]["field"];
    readonly help?: string | undefined;
    readonly placeholder?: string | undefined;
    readonly type?: "text" | "url";
    readonly verbatim?: boolean | undefined;
    readonly disabled: boolean;
    readonly onUpdate: (name: K, value: string) => M;
    readonly onBlur: (name: K) => M;
  }
) =>
  TextField(h, {
    key: options.name,
    label: options.label,
    value: options.value,
    field: options.field,
    help: options.help,
    placeholder: options.placeholder,
    type: options.type ?? "text",
    verbatim: options.verbatim,
    disabled: options.disabled,
    onUpdate: (value) => options.onUpdate(options.name, value),
    onBlur: options.onBlur(options.name),
  });

const textarea = <M, K extends string>(
  h: Html.H<M>,
  options: {
    readonly name: K;
    readonly label: string;
    readonly help: string;
    readonly value: string;
    readonly placeholder: string;
    readonly disabled: boolean;
    readonly error?: string | undefined;
    readonly onUpdate: (name: K, value: string) => M;
    readonly onBlur: (name: K) => M;
  }
) =>
  h.label
    .key(options.name)
    .class("f", options.error !== undefined && "bad")
    .children(
      h.span.class("l").children(options.label),
      h.textarea
        .class("code")
        .attrs({
          placeholder: options.placeholder,
          rows: "3",
          "aria-invalid": options.error === undefined ? undefined : "true",
          ...verbatim,
        })
        .disabled(options.disabled)
        .value(options.value)
        .on("input", ({ value }) => options.onUpdate(options.name, value))
        .on("blur", options.onBlur(options.name)),
      options.error === undefined
        ? h.span.class("help").children(options.help)
        : h.span.class("err").children(options.error)
    );

const firstError = (field: {
  readonly _tag: string;
  readonly errors?: readonly string[];
}) => (field._tag === "Invalid" ? field.errors?.[0] : undefined);

// --- OpenID Connect ----------------------------------------------------------

/** Name: shown on the sign-in and consent screens. */
export const OidcNameField = <M>(
  h: Html.H<M>,
  state: OidcState,
  edits: OidcEdits<M>,
  disabled: boolean
) =>
  text(h, {
    name: "name" as const,
    label: "Name",
    value: state.values.name,
    field: OidcForm.validate(state).fields.name,
    help: "Shown to people on the sign-in and consent screens.",
    disabled,
    onUpdate: edits.text,
    onBlur: edits.blur,
  });

/** The app's callback address, under the names apps give it. */
export const OidcRedirectField = <M>(
  h: Html.H<M>,
  state: OidcState,
  edits: OidcEdits<M>,
  disabled: boolean
) =>
  text(h, {
    name: "redirectUri" as const,
    label: "Redirect URL",
    value: state.values.redirectUri,
    field: OidcForm.validate(state).fields.redirectUri,
    help: "Where the app receives people after sign-in; the app shows it on its SSO settings page. Also called the redirect URI, callback URL or reply URL. More can be added under Advanced.",
    placeholder: "https://app.example.com/auth/callback",
    type: "url",
    disabled,
    onUpdate: edits.text,
    onBlur: edits.blur,
  });

export const OidcAccessFields = <M>(
  h: Html.H<M>,
  options: {
    readonly state: OidcState;
    readonly edits: OidcEdits<M>;
    readonly teams: readonly AdminTeam[];
    readonly scopes: readonly ScopeInfo[];
    readonly admin: boolean;
    readonly readOnly: boolean;
  }
) => {
  const { state, edits } = options;
  const validated = OidcForm.validate(state);

  return h.div.class("form-stack").children(
    ScopesField(h, {
      value: state.values.allowedScopes,
      available: options.scopes,
      admin: options.admin,
      disabled: options.readOnly,
      onChange: edits.scopes,
    }),
    WhoCanSignIn(h, {
      teams: options.teams,
      value: state.values.accessTeams,
      sendTeams: state.values.allowedScopes.includes("groups"),
      readOnly: options.readOnly,
      error: firstError(validated.fields.accessTeams),
      onChange: edits.accessTeams,
    })
  );
};

const clientTypes = [
  {
    value: "confidential",
    label: "App has a backend server (keeps a secret)",
    detail: "Most web apps. Gets a client secret.",
  },
  {
    value: "public",
    label: "Runs only in the browser or on a phone (no secret)",
    detail: "Single-page and mobile apps. Always uses PKCE.",
  },
] as const;

export const OidcAdvancedFields = <M>(
  h: Html.H<M>,
  options: {
    readonly state: OidcState;
    readonly edits: OidcEdits<M>;
    readonly creating: boolean;
    readonly admin: boolean;
    readonly disabled: boolean;
  }
) => {
  const { state, edits, disabled } = options;
  const { values } = state;
  const confidential = values.clientType === "confidential";
  const validated = OidcForm.validate(state);

  return h.div.class("form-stack").children(
    h.div.class("f").children(
      h.span
        .class("l")
        .attr("id", h.id("client-type"))
        .children("What kind of app is it?"),
      RadioGroup(h, {
        key: "client-type",
        props: {
          value: values.clientType,
          items: clientTypes.map(({ value }) => ({ value })),
          disabled: disabled || !options.creating,
        },
        onEmit: {
          Picked: ({ value }) =>
            edits.clientType(value === "public" ? "public" : "confidential"),
        },
        view: (group) =>
          group
            .root(
              h.div
                .class("radio-cards")
                .attr("aria-labelledby", h.id("client-type"))
            )
            .children(
              clientTypes.map((item) =>
                group
                  .radio({
                    element: h.button.key(item.value).class("radio-card"),
                    value: item.value,
                  })
                  .children(h.b(item.label), h.small(item.detail))
              )
            ),
      }),
      !options.creating &&
        h.span
          .class("help")
          .children(
            "This can't change after the app is added. Add the app again to switch."
          )
    ),
    textarea(h, {
      name: "extraRedirectUris" as const,
      label: "Extra redirect URLs",
      help: "Other addresses the app may return to after sign-in, such as a staging site, or its mobile app's own address (app.immich:///oauth-callback). One per line.",
      placeholder: "https://staging.example.com/callback",
      value: values.extraRedirectUris,
      error: firstError(validated.fields.extraRedirectUris),
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    }),
    h.div.class("two").children(
      textarea(h, {
        name: "postLogoutRedirectUris" as const,
        label: "After sign-out, go to",
        help: "Where the app may send people after they sign out here. One per line.",
        placeholder: "https://app.example.com/",
        value: values.postLogoutRedirectUris,
        error: firstError(validated.fields.postLogoutRedirectUris),
        disabled,
        onUpdate: edits.text,
        onBlur: edits.blur,
      }),
      textarea(h, {
        name: "allowedOrigins" as const,
        label: "Browser origins",
        help: "Sites whose JavaScript calls the token URL directly. Only for apps without a server. One per line.",
        placeholder: "https://app.example.com",
        value: values.allowedOrigins,
        error: firstError(validated.fields.allowedOrigins),
        disabled,
        onUpdate: edits.text,
        onBlur: edits.blur,
      })
    ),
    text(h, {
      name: "backchannelLogoutUri" as const,
      label: "Sign-out notification URL",
      value: values.backchannelLogoutUri,
      field: validated.fields.backchannelLogoutUri,
      help: "Optional. This workspace calls it to end a person's sessions in the app when they're disabled or lose access. Also called the back-channel logout URL.",
      placeholder: "https://app.example.com/oidc/backchannel-logout",
      type: "url",
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    }),
    h.div.class("group switches").children(
      SwitchRow(h, {
        label: "Skip the consent screen",
        detail: `People go straight back to the app instead of approving what it can see. Use for apps your organization runs. Workspace access is always shown to people for approval.${
          !options.admin && !values.trusted
            ? " Only administrators can turn this on."
            : ""
        }`,
        checked: values.trusted,
        disabled: disabled || (!options.admin && !values.trusted),
        onToggle: (checked) => edits.flag("trusted", checked),
      }),
      SwitchRow(h, {
        label: "Require PKCE",
        detail: confidential
          ? "An extra check that stops stolen sign-in codes from being used. Turn off only if the app can't send it."
          : "Always on for apps without a secret.",
        checked: !confidential || values.requirePkce,
        disabled: disabled || !confidential,
        onToggle: (checked) => edits.flag("requirePkce", checked),
      })
    )
  );
};

// --- SAML --------------------------------------------------------------------

export const SamlConnectionFields = <M>(
  h: Html.H<M>,
  state: SamlState,
  edits: SamlEdits<M>,
  disabled: boolean
) => {
  const { fields } = SamlForm.validate(state);

  return h.div.class("form-stack").children(
    text(h, {
      name: "name" as const,
      label: "Name",
      value: state.values.name,
      field: fields.name,
      help: "Shown to people on the sign-in screen.",
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    }),
    text(h, {
      name: "entityId" as const,
      label: "App's entity ID",
      value: state.values.entityId,
      field: fields.entityId,
      help: "The app's own SAML name, shown on its SSO settings page. Also called the audience, audience URI, SP entity ID, identifier, or issuer. Usually a URL, sometimes a name like urn:amazon:webservices.",
      placeholder: "https://app.example.com/saml/metadata",
      verbatim: true,
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    }),
    text(h, {
      name: "acsUrl" as const,
      label: "App's ACS URL",
      value: state.values.acsUrl,
      field: fields.acsUrl,
      help: "Where the app receives the signed sign-in answer. Also called the ACS (Assertion Consumer Service) URL, reply URL, single sign-on URL, recipient URL, or callback URL.",
      placeholder: "https://app.example.com/saml/acs",
      type: "url",
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    })
  );
};

export const SamlAccessFields = <M>(
  h: Html.H<M>,
  options: {
    readonly state: SamlState;
    readonly edits: SamlEdits<M>;
    readonly teams: readonly AdminTeam[];
    readonly readOnly: boolean;
  }
) => {
  const { state, edits } = options;
  const groups = state.values.groupsAttributeName.trim();

  return WhoCanSignIn(h, {
    teams: options.teams,
    value: state.values.accessTeams,
    sendTeams: groups !== "",
    readOnly: options.readOnly,
    error: firstError(SamlForm.validate(state).fields.accessTeams),
    sendTeamsSwitch: {
      detail: `They go in the "${groups || "groups"}" attribute.`,
      onToggle: (on) => edits.text("groupsAttributeName", on ? "groups" : ""),
    },
    onChange: edits.accessTeams,
  });
};

const nameIdFormats = [
  {
    value: "email",
    label: "Email address",
    detail: "The person's email address",
  },
  {
    value: "persistent",
    label: "A fixed ID that never changes",
    detail: "Stays the same if their email changes",
  },
] as const;

export const SamlAdvancedFields = <M>(
  h: Html.H<M>,
  state: SamlState,
  edits: SamlEdits<M>,
  disabled: boolean
) => {
  const { values } = state;
  const { fields } = SamlForm.validate(state);

  const attribute = (name: SamlText, label: string, help?: string) =>
    text(h, {
      name,
      label,
      value: values[name],
      field: fields[name],
      help,
      disabled,
      onUpdate: edits.text,
      onBlur: edits.blur,
    });

  return h.div.class("form-stack").children(
    h.div.class("f").children(
      h.span
        .class("l")
        .attr("id", h.id("name-id"))
        .children("Who the app is told signed in (NameID)"),
      RadioGroup(h, {
        key: "name-id",
        props: {
          value: values.nameIdFormat,
          items: nameIdFormats.map(({ value }) => ({ value })),
          disabled,
        },
        onEmit: {
          Picked: ({ value }) =>
            edits.nameIdFormat(value === "persistent" ? "persistent" : "email"),
        },
        view: (group) =>
          group
            .root(
              h.div
                .class("radio-cards")
                .attr("aria-labelledby", h.id("name-id"))
            )
            .children(
              nameIdFormats.map((item) =>
                group
                  .radio({
                    element: h.button.key(item.value).class("radio-card"),
                    value: item.value,
                  })
                  .children(h.b(item.label), h.small(item.detail))
              )
            ),
      })
    ),
    h.div
      .class("f")
      .children(
        h.span.class("l").children("Attribute names"),
        h.div
          .class("preset-row")
          .children(
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(disabled)
              .on("click", edits.attributes(simpleSamlAttributes))
              .children("Simple names"),
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(disabled)
              .on("click", edits.attributes(microsoftSamlAttributes))
              .children("Microsoft claim URIs")
          ),
        h.span
          .class("help")
          .children(
            "Use what the app's instructions name. Most apps accept the simple names."
          )
      ),
    h.div
      .class("two")
      .children(
        attribute("emailAttributeName", "Email attribute"),
        attribute("nameAttributeName", "Name attribute"),
        attribute(
          "firstNameAttributeName",
          "First name attribute",
          "Optional. Everything but the last word of the name."
        ),
        attribute(
          "lastNameAttributeName",
          "Last name attribute",
          "Optional. The last word of the name."
        ),
        attribute(
          "groupsAttributeName",
          "Teams attribute",
          "Carries which of the teams with access each person is in. Leave empty to send none."
        )
      ),
    h.div.class("group switches").children(
      SwitchRow(h, {
        label: "Sign the whole response",
        detail:
          "The sign-in answer is always signed inside; this signs its outer envelope too. Most apps accept both.",
        checked: values.signResponse,
        disabled,
        onToggle: (checked) => edits.flag("signResponse", checked),
      }),
      SwitchRow(h, {
        label: "Start sign-in from here",
        detail:
          "Lets people open the app signed in from a link on this side (IdP-initiated sign-in). Turn off if the app's instructions say so.",
        checked: values.allowIdpInitiated,
        disabled,
        onToggle: (checked) => edits.flag("allowIdpInitiated", checked),
      }),
      SwitchRow(h, {
        label: "Only accept signed requests from the app",
        detail:
          "Checks the app's signature on every sign-in request. Needs the app's signing certificate.",
        checked: values.requireSignedAuthnRequests,
        disabled,
        onToggle: (checked) =>
          edits.flag("requireSignedAuthnRequests", checked),
      })
    ),
    textarea(h, {
      name: "spSigningCertificate" as const,
      label: "App's signing certificate",
      help: "The app's public certificate, starting with -----BEGIN CERTIFICATE-----.",
      placeholder: "-----BEGIN CERTIFICATE-----",
      value: values.spSigningCertificate,
      disabled,
      error: firstError(fields.spSigningCertificate),
      onUpdate: edits.text,
      onBlur: edits.blur,
    })
  );
};
