/**
 * Single sign-on apps as their forms hold them: the fields, the checks that
 * say what to fix under each field, and the conversions to and from what the
 * admin API reads and answers. Pure: no services, no DOM.
 */
import { Schema } from "effect";
import { Validation } from "effect/ui";

import type {
  OidcClientChange,
  OidcClientInput,
  SamlApplicationChange,
  SamlApplicationInput,
  SamlMetadataDraft,
} from "../../../shared/api/groups/admin-apps.ts";
import type {
  AdminOidcClient,
  AdminSamlApplication,
  AdminTeam,
} from "../../../shared/api/groups/admin-people.ts";
import { identityScopes, isOidcScopeName } from "../../../shared/oidc.ts";
import type { IdentityScope } from "../../../shared/oidc.ts";
import { samlNameIdFormats } from "../../../shared/saml.ts";
import {
  isAllowedOidcClientRedirectUri,
  isAllowedOidcRedirectUri,
  normalizeAllowedOidcOrigin,
} from "../../../shared/sso-checks.ts";
import {
  oidcClientDefaults,
  pkceRequired,
  samlAppDefaults,
} from "../../../shared/sso-defaults.ts";

/** A team that may sign in, and what the app receives for it ("" for its handle). */
export const AccessTeamDraft = Schema.Struct({
  teamId: Schema.String,
  sentAs: Schema.String,
});

export type AccessTeamDraft = typeof AccessTeamDraft.Type;

const AccessTeams = Schema.Array(AccessTeamDraft);
const Strings = Schema.Array(Schema.String);

export const Protocol = Schema.Literals(["oidc", "saml"]);

export type Protocol = typeof Protocol.Type;

/** Distinct, trimmed, non-empty lines. */
export function lines(value: string) {
  return [
    ...new Set(
      value
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean)
    ),
  ];
}

function isHttpsUrl(value: string) {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

const whoMaySignIn = (values: { readonly enabled: boolean }) =>
  values.enabled ? "Choose who may sign in" : false;

// --- OpenID Connect ----------------------------------------------------------

const REDIRECT_URLS =
  "Redirect URLs must start with https:// (or be the app's own scheme, like myapp://callback) and have no #";

const redirectUrls = [
  (value: string) => lines(value).every(isAllowedOidcClientRedirectUri),
  REDIRECT_URLS,
] as const;

export const OidcForm = Validation.make(
  {
    name: {
      required: "Give the app a name",
      rules: [
        [
          (name: string) => name.trim().length >= 2,
          "Use at least 2 characters",
        ],
      ],
    },
    clientType: { value: Schema.Literals(["public", "confidential"]) },
    accessTeams: { value: AccessTeams, required: whoMaySignIn },
    redirectUri: {
      required: "Add the app's redirect URL",
      rules: [redirectUrls],
    },
    extraRedirectUris: { rules: [redirectUrls] },
    postLogoutRedirectUris: { rules: [redirectUrls] },
    allowedOrigins: {
      rules: [
        [
          (value: string) =>
            lines(value).every(
              (origin) => normalizeAllowedOidcOrigin(origin) !== null
            ),
          "Give each origin as https:// and a host, without a path",
        ],
      ],
    },
    allowedScopes: { value: Strings },
    trusted: { value: Schema.Boolean },
    enabled: { value: Schema.Boolean },
    requirePkce: { value: Schema.Boolean },
    backchannelLogoutUri: {
      rules: [
        [
          (value: string) => value.trim().startsWith("https://"),
          "The sign-out notification URL must start with https://",
        ],
      ],
    },
  },
  { mode: "onBlur" }
);

/** Whether something to fix is among the fields under Advanced. */
export function oidcAdvancedInvalid(state: typeof OidcForm.State.Type) {
  const { fields } = OidcForm.validate(state);

  return [
    fields.extraRedirectUris,
    fields.postLogoutRedirectUris,
    fields.allowedOrigins,
    fields.backchannelLogoutUri,
  ].some((field) => field._tag === "Invalid");
}

export type OidcValues = (typeof OidcForm.State.Type)["values"];

export function newOidcValues() {
  const values: OidcValues = {
    name: "",
    clientType: oidcClientDefaults.clientType,
    accessTeams: [],
    redirectUri: "",
    extraRedirectUris: "",
    postLogoutRedirectUris: "",
    allowedOrigins: "",
    allowedScopes: [...oidcClientDefaults.scopes],
    trusted: oidcClientDefaults.trusted,
    enabled: true,
    requirePkce: oidcClientDefaults.requirePkce,
    backchannelLogoutUri: "",
  };

  return values;
}

function accessTeamDrafts(
  teams: readonly {
    readonly teamId: string;
    readonly sentAs: string | null;
  }[]
) {
  return teams.map((team) => ({
    teamId: team.teamId,
    sentAs: team.sentAs ?? "",
  }));
}

function accessTeamsPayload(teams: readonly AccessTeamDraft[]) {
  return teams.map((team) => ({
    teamId: team.teamId,
    sentAs: team.sentAs.trim() || null,
  }));
}

export function oidcValuesFromClient(client: AdminOidcClient) {
  const values: OidcValues = {
    name: client.name,
    clientType: client.clientType,
    accessTeams: accessTeamDrafts(client.accessTeams),
    redirectUri: client.redirectUris[0] ?? "",
    extraRedirectUris: client.redirectUris.slice(1).join("\n"),
    postLogoutRedirectUris: client.postLogoutRedirectUris.join("\n"),
    allowedOrigins: client.allowedOrigins.join("\n"),
    allowedScopes: client.allowedScopes.filter(isOidcScopeName),
    trusted: client.trusted,
    enabled: client.enabled,
    requirePkce: client.requirePkce,
    backchannelLogoutUri: client.backchannelLogoutUri ?? "",
  };

  return values;
}

export function oidcPayload(values: OidcValues) {
  const payload: OidcClientInput = {
    name: values.name.trim(),
    clientType: values.clientType,
    accessTeams: accessTeamsPayload(values.accessTeams),
    redirectUris: lines(
      [values.redirectUri, values.extraRedirectUris].join("\n")
    ),
    postLogoutRedirectUris: lines(values.postLogoutRedirectUris),
    allowedOrigins: lines(values.allowedOrigins),
    allowedScopes: values.allowedScopes,
    trusted: values.trusted,
    enabled: values.enabled,
    requirePkce: pkceRequired(values),
    backchannelLogoutUri: values.backchannelLogoutUri.trim() || null,
  };

  return payload;
}

/** Only what changed since `before`, so edits someone made meanwhile elsewhere stay. */
export function changedFields<T extends object>(before: T, after: T) {
  const patch: Partial<T> = {};

  for (const key in after) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) {
      patch[key] = after[key];
    }
  }

  return patch;
}

export function oidcChange(before: OidcValues, after: OidcValues) {
  const change: OidcClientChange = changedFields(
    oidcPayload(before),
    oidcPayload(after)
  );

  return change;
}

export const identityScopeDescriptions: Record<IdentityScope, string> = {
  openid: "Sign in. Always on.",
  profile: "Name and profile picture",
  email: "Email address",
  groups: "The value set next to each of the person's teams below",
  offline_access: "Stay signed in",
};

/** The scope list after ticking `scope` on or off, in the order the form lists them. */
export function toggledScopes(
  current: readonly string[],
  order: readonly string[],
  scope: string,
  checked: boolean
) {
  return checked
    ? order.filter((item) => item === scope || current.includes(item))
    : current.filter((s) => s !== scope);
}

export const allIdentityScopes: readonly string[] = identityScopes;

// --- SAML --------------------------------------------------------------------

export const SamlForm = Validation.make(
  {
    name: {
      required: "Give the app a name",
      rules: [
        [
          (name: string) => name.trim().length >= 2,
          "Use at least 2 characters",
        ],
      ],
    },
    entityId: {
      required: "Add the app's entity ID",
      rules: [
        [
          (value: string) => !/\s/u.test(value.trim()),
          "The entity ID cannot contain spaces",
        ],
      ],
    },
    acsUrl: {
      required: "Add the app's sign-in reply (ACS) URL",
      rules: [
        [
          (value: string) => isHttpsUrl(value.trim()),
          "The ACS URL must start with https://",
        ],
      ],
    },
    nameIdFormat: { value: Schema.Literals(samlNameIdFormats) },
    accessTeams: { value: AccessTeams, required: whoMaySignIn },
    emailAttributeName: { required: "Name the email attribute under Advanced" },
    nameAttributeName: { required: "Name the name attribute under Advanced" },
    groupsAttributeName: {},
    firstNameAttributeName: {},
    lastNameAttributeName: {},
    signResponse: { value: Schema.Boolean },
    requireSignedAuthnRequests: { value: Schema.Boolean },
    spSigningCertificate: {
      required: (values) =>
        values.requireSignedAuthnRequests
          ? "Paste the app's signing certificate, or stop requiring signed requests"
          : false,
    },
    allowIdpInitiated: { value: Schema.Boolean },
    enabled: { value: Schema.Boolean },
  },
  { mode: "onBlur" }
);

/** Whether something to fix is among the fields under Advanced. */
export function samlAdvancedInvalid(state: typeof SamlForm.State.Type) {
  const { fields } = SamlForm.validate(state);

  return [
    fields.emailAttributeName,
    fields.nameAttributeName,
    fields.spSigningCertificate,
  ].some((field) => field._tag === "Invalid");
}

export type SamlValues = (typeof SamlForm.State.Type)["values"];

export const simpleSamlAttributes = {
  emailAttributeName: samlAppDefaults.emailAttributeName,
  nameAttributeName: samlAppDefaults.nameAttributeName,
  groupsAttributeName: "groups",
  firstNameAttributeName: "",
  lastNameAttributeName: "",
};

/** The claim URIs Microsoft Entra ID and ADFS send, which some apps expect. */
export const microsoftSamlAttributes = {
  emailAttributeName:
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
  nameAttributeName:
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
  groupsAttributeName: "http://schemas.xmlsoap.org/claims/Group",
  firstNameAttributeName:
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname",
  lastNameAttributeName:
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname",
};

export function newSamlValues() {
  const values: SamlValues = {
    name: "",
    entityId: "",
    acsUrl: "",
    nameIdFormat: samlAppDefaults.nameIdFormat,
    accessTeams: [],
    ...simpleSamlAttributes,
    // Teams are sent only when the admin turns it on.
    groupsAttributeName: "",
    signResponse: samlAppDefaults.signResponse,
    requireSignedAuthnRequests: false,
    spSigningCertificate: "",
    allowIdpInitiated: samlAppDefaults.allowIdpInitiated,
    enabled: true,
  };

  return values;
}

export function samlValuesFromApplication(
  application: AdminSamlApplication,
  spSigningCertificate: string | null
) {
  const values: SamlValues = {
    name: application.name,
    entityId: application.entityId,
    acsUrl: application.acsUrl,
    nameIdFormat: application.nameIdFormat,
    accessTeams: accessTeamDrafts(application.accessTeams),
    emailAttributeName: application.emailAttributeName,
    nameAttributeName: application.nameAttributeName,
    groupsAttributeName: application.groupsAttributeName ?? "",
    firstNameAttributeName: application.firstNameAttributeName ?? "",
    lastNameAttributeName: application.lastNameAttributeName ?? "",
    signResponse: application.signResponse,
    requireSignedAuthnRequests: application.requireSignedAuthnRequests,
    spSigningCertificate: spSigningCertificate ?? "",
    allowIdpInitiated: application.allowIdpInitiated,
    enabled: application.enabled,
  };

  return values;
}

export function samlPayload(values: SamlValues) {
  const optional = (value: string) => value.trim() || null;

  const payload: SamlApplicationInput = {
    name: values.name.trim(),
    entityId: values.entityId.trim(),
    acsUrl: values.acsUrl.trim(),
    nameIdFormat: values.nameIdFormat,
    accessTeams: accessTeamsPayload(values.accessTeams),
    emailAttributeName: values.emailAttributeName.trim(),
    nameAttributeName: values.nameAttributeName.trim(),
    groupsAttributeName: optional(values.groupsAttributeName),
    firstNameAttributeName: optional(values.firstNameAttributeName),
    lastNameAttributeName: optional(values.lastNameAttributeName),
    signResponse: values.signResponse,
    requireSignedAuthnRequests: values.requireSignedAuthnRequests,
    spSigningCertificate: optional(values.spSigningCertificate),
    allowIdpInitiated: values.allowIdpInitiated,
    enabled: values.enabled,
  };

  return payload;
}

export function samlChange(before: SamlValues, after: SamlValues) {
  const change: SamlApplicationChange = changedFields(
    samlPayload(before),
    samlPayload(after)
  );

  return change;
}

/** The form after importing the app's metadata: its values win, the rest stays. */
export function samlValuesFromMetadata(
  values: SamlValues,
  draft: SamlMetadataDraft
) {
  const next: SamlValues = {
    ...values,
    name: values.name.trim() ? values.name : (draft.name ?? values.name),
    entityId: draft.entityId,
    acsUrl: draft.acsUrl,
    nameIdFormat: draft.nameIdFormat ?? values.nameIdFormat,
    requireSignedAuthnRequests: draft.requireSignedAuthnRequests,
    spSigningCertificate:
      draft.spSigningCertificate ?? values.spSigningCertificate,
  };

  return next;
}

// --- Both --------------------------------------------------------------------

/** Everyone's team first, then the rest by name. */
export function accessTeamOrder(teams: readonly AdminTeam[]) {
  return [...teams].sort(
    (a, b) =>
      Number(b.everyone) - Number(a.everyone) || a.name.localeCompare(b.name)
  );
}

/** In words: who the chosen teams let in, and what the app receives for each. */
export function describeAccess(
  teams: readonly AdminTeam[],
  accessTeams: readonly {
    readonly teamId: string;
    readonly sentAs: string | null;
  }[],
  sendTeams: boolean
) {
  const chosen = accessTeamOrder(teams).flatMap((team) => {
    const access = accessTeams.find((item) => item.teamId === team.id);

    return access ? [{ team, sentAs: (access.sentAs ?? "").trim() }] : [];
  });

  if (!chosen.length) return ["Nobody"];

  return chosen.map(({ team, sentAs }) => {
    const name = team.everyone
      ? "Everyone in the workspace"
      : `Members of ${team.name}`;

    return sendTeams && sentAs ? `${name}, sent to the app as ${sentAs}` : name;
  });
}

/**
 * Trying sign-in from here: an IdP-initiated SAML launch signs straight in;
 * otherwise open the app, since only the app can start the flow.
 */
export function testSignIn(input: {
  /** OIDC redirect URLs, or the ACS URL for SAML. */
  readonly appUrls: readonly string[];
  readonly launchUrl?: string | null;
  readonly allowIdpInitiated?: boolean;
}) {
  if (input.launchUrl && input.allowIdpInitiated) {
    return {
      url: input.launchUrl,
      hint: "Signs you in to the app straight from here, as yourself.",
    };
  }

  const webUrl = input.appUrls.find(isAllowedOidcRedirectUri);

  if (!webUrl) return null;

  return {
    url: new URL(webUrl).origin,
    hint: "Opens the app. Choose its single sign-on option; you should come back signed in.",
  };
}

/** Where a SAML app is opened signed in from this side. */
export function samlLaunchUrl(entityId: string | null, applicationId: string) {
  return entityId
    ? new URL(`/saml/launch/${applicationId}`, entityId).toString()
    : null;
}

/** The field a server refusal is about, by the sentence the API answers. */
export function refusedField(message: string) {
  if (/^Name\b/u.test(message)) return "name";

  if (/^Redirect uris\b|Redirect URI/u.test(message)) return "redirectUri";

  if (/Entity ID/iu.test(message)) return "entityId";

  if (/^Acs url\b/u.test(message)) return "acsUrl";

  return null;
}

/** The OIDC form's values as a Schema, for a Model that keeps the saved copy. */
export const OidcValuesSchema = Schema.Struct({
  name: Schema.String,
  clientType: Schema.Literals(["public", "confidential"]),
  accessTeams: AccessTeams,
  redirectUri: Schema.String,
  extraRedirectUris: Schema.String,
  postLogoutRedirectUris: Schema.String,
  allowedOrigins: Schema.String,
  allowedScopes: Strings,
  trusted: Schema.Boolean,
  enabled: Schema.Boolean,
  requirePkce: Schema.Boolean,
  backchannelLogoutUri: Schema.String,
});

/** The SAML form's values as a Schema. */
export const SamlValuesSchema = Schema.Struct({
  name: Schema.String,
  entityId: Schema.String,
  acsUrl: Schema.String,
  nameIdFormat: Schema.Literals(samlNameIdFormats),
  accessTeams: AccessTeams,
  emailAttributeName: Schema.String,
  nameAttributeName: Schema.String,
  groupsAttributeName: Schema.String,
  firstNameAttributeName: Schema.String,
  lastNameAttributeName: Schema.String,
  signResponse: Schema.Boolean,
  requireSignedAuthnRequests: Schema.Boolean,
  spSigningCertificate: Schema.String,
  allowIdpInitiated: Schema.Boolean,
  enabled: Schema.Boolean,
});
