import { Effect, Schema, SchemaTransformation } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { oidcClientTypes } from "../../oidc.ts";
import { samlNameIdFormats } from "../../saml.ts";
import {
  ENTITY_ID_ERROR,
  isAllowedOidcClientRedirectUri,
  isAllowedOidcRedirectUri,
  isSamlEntityId,
  isServerCallbackUrl,
  isUrl,
  isValidXmlCharacters,
  normalizeAllowedOidcOrigin,
  OIDC_REDIRECT_URI_ERROR,
  ORIGIN_ERROR,
  REDIRECT_URI_ERROR,
  SERVER_CALLBACK_URL_ERROR,
  XML_CHARACTERS_ERROR,
} from "../../sso-checks.ts";
import { AdminAccess } from "../admin.ts";
import { Authenticated, OAuthScope } from "../auth.ts";
import {
  DeploymentManaged,
  RejectDeploymentManaged,
} from "../deployment-managed.ts";
import { ApiFailure } from "../failure.ts";
import {
  maxItems,
  maxLength,
  minItems,
  minLength,
  rule,
  TrimmedString,
  uniqueValues,
} from "../rules.ts";

/**
 * Administration → Single sign-on apps: OIDC clients, SAML applications and
 * their provisioning (SCIM). The list itself comes with `GET /api/admin/state`
 * (AdminPeopleGroup). Field rules and their sentences are the zod schemas'
 * (worker/admin/schemas.ts, shared/sso-fields.ts); rules that need the
 * installed modules (known scopes) are checked by the handlers.
 */

const ok = { ok: Schema.Literal(true) } as const;
const Done = Schema.Struct(ok);
const Iso = Schema.String;

const invalidUrl = rule<string>(isUrl, "Invalid URL");

/** A string with only XML 1.0 characters. */
const xmlCharacters = rule<string>(isValidXmlCharacters, XML_CHARACTERS_ERROR);

/** A list of distinct values, at most `max`. */
const uniqueList = <S extends Schema.Top & { readonly Type: string }>(
  item: S,
  max = 20
) => Schema.Array(item).check(maxItems(max), uniqueValues);

export const AppName = TrimmedString.check(minLength(2), maxLength(80));

/** Where an OIDC app sends people back: a web address, or its own scheme. */
export const OidcRedirectUri = Schema.String.check(
  maxLength(2048),
  rule<string>(isAllowedOidcClientRedirectUri, OIDC_REDIRECT_URI_ERROR)
);

/** An origin an app's browser code calls from, normalized to scheme and host. */
export const AllowedOrigin = Schema.String.check(
  invalidUrl,
  maxLength(2048),
  rule<string>(
    (value) => normalizeAllowedOidcOrigin(value) !== null,
    ORIGIN_ERROR
  )
).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (value: string) => normalizeAllowedOidcOrigin(value) ?? value,
      encode: (value: string) => value,
    })
  )
);

/** Called by the Worker, never by a browser, so only public HTTPS is useful. */
export const ServerCallbackUrl = Schema.String.check(
  invalidUrl,
  maxLength(2048),
  rule<string>(isServerCallbackUrl, SERVER_CALLBACK_URL_ERROR)
);

/**
 * Teams whose members may sign in (the Everyone team admits everyone), each
 * with what the app receives for it in groups instead of its handle.
 */
export const AccessTeamInput = Schema.Struct({
  teamId: Schema.String.check(minLength(1)),
  sentAs: Schema.NullOr(
    TrimmedString.check(
      minLength(1),
      maxLength(256),
      rule<string>(isValidXmlCharacters, "Use printable characters")
    )
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});

export type AccessTeamInput = typeof AccessTeamInput.Type;

export const AccessTeamsInput = Schema.Array(AccessTeamInput).check(
  maxItems(100),
  rule<readonly { readonly teamId: string }[]>(
    (teams) => new Set(teams.map((team) => team.teamId)).size === teams.length,
    "A team may only be listed once"
  )
);

const oidcFields = {
  name: AppName,
  clientType: Schema.Literals(oidcClientTypes),
  accessTeams: AccessTeamsInput,
  redirectUris: uniqueList(OidcRedirectUri).check(minItems(1)),
  postLogoutRedirectUris: uniqueList(OidcRedirectUri),
  allowedOrigins: uniqueList(AllowedOrigin),
  /** Identity scopes, and workspace scopes for administrators to allow; the server refuses unknown ones. */
  allowedScopes: uniqueList(Schema.String, 64).check(
    rule<readonly string[]>(
      (scopes) => scopes.includes("openid"),
      "The openid scope is required"
    )
  ),
  trusted: Schema.Boolean,
  enabled: Schema.Boolean,
  backchannelLogoutUri: Schema.NullOr(ServerCallbackUrl),
  /** Only confidential clients may skip PKCE; public clients always use it. */
  requirePkce: Schema.Boolean,
};

export const OidcClientInput = Schema.Struct({
  ...oidcFields,
  backchannelLogoutUri: oidcFields.backchannelLogoutUri.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null))
  ),
  requirePkce: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true))
  ),
});

export type OidcClientInput = typeof OidcClientInput.Type;

export const OidcClientChange = Schema.Struct({
  name: Schema.optionalKey(oidcFields.name),
  clientType: Schema.optionalKey(oidcFields.clientType),
  accessTeams: Schema.optionalKey(oidcFields.accessTeams),
  redirectUris: Schema.optionalKey(oidcFields.redirectUris),
  postLogoutRedirectUris: Schema.optionalKey(oidcFields.postLogoutRedirectUris),
  allowedOrigins: Schema.optionalKey(oidcFields.allowedOrigins),
  allowedScopes: Schema.optionalKey(oidcFields.allowedScopes),
  trusted: Schema.optionalKey(oidcFields.trusted),
  enabled: Schema.optionalKey(oidcFields.enabled),
  backchannelLogoutUri: Schema.optionalKey(oidcFields.backchannelLogoutUri),
  requirePkce: Schema.optionalKey(oidcFields.requirePkce),
});

export type OidcClientChange = typeof OidcClientChange.Type;

/** A web address an app receives people at: HTTPS (or HTTP on loopback), no fragment. */
export const AcsUrl = Schema.String.check(
  invalidUrl,
  maxLength(2048),
  rule<string>(isAllowedOidcRedirectUri, REDIRECT_URI_ERROR),
  xmlCharacters
);

export const SamlEntityId = TrimmedString.check(
  minLength(1),
  rule<string>(isSamlEntityId, ENTITY_ID_ERROR)
);

const AttributeName = TrimmedString.check(
  minLength(1),
  maxLength(256),
  xmlCharacters
);

const samlFields = {
  name: AppName,
  entityId: SamlEntityId,
  acsUrl: AcsUrl,
  nameIdFormat: Schema.Literals(samlNameIdFormats),
  accessTeams: AccessTeamsInput,
  emailAttributeName: AttributeName,
  nameAttributeName: AttributeName,
  groupsAttributeName: Schema.NullOr(AttributeName),
  firstNameAttributeName: Schema.NullOr(AttributeName),
  lastNameAttributeName: Schema.NullOr(AttributeName),
  signResponse: Schema.Boolean,
  requireSignedAuthnRequests: Schema.Boolean,
  spSigningCertificate: Schema.NullOr(TrimmedString.check(maxLength(32_768))),
  allowIdpInitiated: Schema.Boolean,
  enabled: Schema.Boolean,
};

export const SamlApplicationInput = Schema.Struct({
  ...samlFields,
  firstNameAttributeName: samlFields.firstNameAttributeName.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null))
  ),
  lastNameAttributeName: samlFields.lastNameAttributeName.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null))
  ),
});

export type SamlApplicationInput = typeof SamlApplicationInput.Type;

export const SamlApplicationChange = Schema.Struct({
  name: Schema.optionalKey(samlFields.name),
  entityId: Schema.optionalKey(samlFields.entityId),
  acsUrl: Schema.optionalKey(samlFields.acsUrl),
  nameIdFormat: Schema.optionalKey(samlFields.nameIdFormat),
  accessTeams: Schema.optionalKey(samlFields.accessTeams),
  emailAttributeName: Schema.optionalKey(samlFields.emailAttributeName),
  nameAttributeName: Schema.optionalKey(samlFields.nameAttributeName),
  groupsAttributeName: Schema.optionalKey(samlFields.groupsAttributeName),
  firstNameAttributeName: Schema.optionalKey(samlFields.firstNameAttributeName),
  lastNameAttributeName: Schema.optionalKey(samlFields.lastNameAttributeName),
  signResponse: Schema.optionalKey(samlFields.signResponse),
  requireSignedAuthnRequests: Schema.optionalKey(
    samlFields.requireSignedAuthnRequests
  ),
  spSigningCertificate: Schema.optionalKey(samlFields.spSigningCertificate),
  allowIdpInitiated: Schema.optionalKey(samlFields.allowIdpInitiated),
  enabled: Schema.optionalKey(samlFields.enabled),
});

export type SamlApplicationChange = typeof SamlApplicationChange.Type;

/** 512 KB, as the metadata parser reads at most. */
const SP_METADATA_MAX_BYTES = 512 * 1024;

/** A service provider's metadata: its address, or the file itself. */
export const MetadataSource = Schema.Union([
  Schema.Struct({ url: TrimmedString.check(minLength(1), maxLength(2048)) }),
  Schema.Struct({
    xml: Schema.String.check(minLength(1), maxLength(SP_METADATA_MAX_BYTES)),
  }),
]);

export type MetadataSource = typeof MetadataSource.Type;

/** What the metadata says, for the wizard to fill in. */
export const SamlMetadataDraft = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  entityId: Schema.String,
  acsUrl: Schema.String,
  nameIdFormat: Schema.NullOr(Schema.Literals(samlNameIdFormats)),
  requireSignedAuthnRequests: Schema.Boolean,
  spSigningCertificate: Schema.NullOr(Schema.String),
  warnings: Schema.Array(Schema.String),
});

export type SamlMetadataDraft = typeof SamlMetadataDraft.Type;

const ScimToken = TrimmedString.check(minLength(1), maxLength(4096));

export const ProvisioningInput = Schema.Struct({
  enabled: Schema.Boolean,
  baseUrl: ServerCallbackUrl,
  /** Omit to keep the saved token; required when the URL moves to another origin. */
  token: Schema.optionalKey(ScimToken),
});

export type ProvisioningInput = typeof ProvisioningInput.Type;

export const ProvisioningTestInput = Schema.Struct({
  baseUrl: ServerCallbackUrl,
  token: Schema.optionalKey(ScimToken),
});

export type ProvisioningTestInput = typeof ProvisioningTestInput.Type;

export const ProvisioningStatus = Schema.Struct({
  enabled: Schema.Boolean,
  paused: Schema.Boolean,
  baseUrl: Schema.String,
  lastSyncAt: Schema.NullOr(Iso),
  lastSuccessAt: Schema.NullOr(Iso),
  lastError: Schema.NullOr(Schema.String),
  syncing: Schema.Boolean,
  users: Schema.Number,
  deactivatedUsers: Schema.Number,
  groups: Schema.Number,
});

export type ProvisioningStatus = typeof ProvisioningStatus.Type;

export const ProvisioningTestResult = Schema.Struct({
  ...ok,
  reachable: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

export type ProvisioningTestResult = typeof ProvisioningTestResult.Type;

/** Which app a provisioning endpoint is about: OIDC clients and SAML applications have the same ones. */
export const AppKind = Schema.Literals(["oidc-clients", "saml-applications"]);

export type AppKind = typeof AppKind.Type;

const apps = { allOf: ["admin.apps"] } as const;
const id = { id: Schema.String };

const provisioningEndpoints = <P extends "oidc" | "saml">(
  kind: AppKind,
  prefix: P
) =>
  [
    HttpApiEndpoint.get(
      `${prefix}Provisioning`,
      `/api/admin/${kind}/:id/provisioning`,
      {
        params: id,
        success: Schema.Struct({
          ...ok,
          provisioning: Schema.NullOr(ProvisioningStatus),
        }),
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.put(
      `${prefix}SaveProvisioning`,
      `/api/admin/${kind}/:id/provisioning`,
      {
        params: id,
        payload: ProvisioningInput,
        success: Done,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.delete(
      `${prefix}RemoveProvisioning`,
      `/api/admin/${kind}/:id/provisioning`,
      {
        params: id,
        success: Done,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.post(
      `${prefix}SyncProvisioning`,
      `/api/admin/${kind}/:id/provisioning/sync`,
      {
        params: id,
        success: Done,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.post(
      `${prefix}TestProvisioning`,
      `/api/admin/${kind}/:id/provisioning/test`,
      {
        params: id,
        payload: ProvisioningTestInput,
        success: ProvisioningTestResult,
        error: ApiFailure,
      }
    ),
  ] as const;

const [
  oidcProvisioning,
  oidcSaveProvisioning,
  oidcRemoveProvisioning,
  oidcSyncProvisioning,
  oidcTestProvisioning,
] = provisioningEndpoints("oidc-clients", "oidc");

const [
  samlProvisioning,
  samlSaveProvisioning,
  samlRemoveProvisioning,
  samlSyncProvisioning,
  samlTestProvisioning,
] = provisioningEndpoints("saml-applications", "saml");

export class AdminAppsGroup extends HttpApiGroup.make("adminApps")
  .add(
    HttpApiEndpoint.post(
      "validateOidcClient",
      "/api/admin/oidc-clients/validate",
      {
        payload: OidcClientInput,
        success: Done,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.post("createOidcClient", "/api/admin/oidc-clients", {
      payload: OidcClientInput,
      success: Schema.Struct({
        ...ok,
        clientId: Schema.String,
        clientSecret: Schema.NullOr(Schema.String),
      }).pipe(HttpApiSchema.status(201)),
      error: ApiFailure,
    }),
    HttpApiEndpoint.patch("updateOidcClient", "/api/admin/oidc-clients/:id", {
      params: id,
      payload: OidcClientChange,
      success: Done,
      error: ApiFailure,
    }).annotate(DeploymentManaged, "oidc"),
    HttpApiEndpoint.delete("deleteOidcClient", "/api/admin/oidc-clients/:id", {
      params: id,
      success: Done,
      error: ApiFailure,
    }).annotate(DeploymentManaged, "oidc"),
    HttpApiEndpoint.post(
      "rotateOidcClientSecret",
      "/api/admin/oidc-clients/:id/rotate-secret",
      {
        params: id,
        success: Schema.Struct({ ...ok, clientSecret: Schema.String }),
        error: ApiFailure,
      }
    ).annotate(DeploymentManaged, "oidc"),
    oidcProvisioning,
    oidcSaveProvisioning.annotate(DeploymentManaged, "oidc"),
    oidcRemoveProvisioning.annotate(DeploymentManaged, "oidc"),
    // A sync of provisioning that already exists changes nothing, so it may still be started.
    oidcSyncProvisioning,
    oidcTestProvisioning.annotate(DeploymentManaged, "oidc"),
    HttpApiEndpoint.post(
      "parseSamlMetadata",
      "/api/admin/saml-applications/parse-metadata",
      {
        payload: MetadataSource,
        success: Schema.Struct({ ...ok, draft: SamlMetadataDraft }),
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.post(
      "validateSamlApplication",
      "/api/admin/saml-applications/validate",
      {
        payload: SamlApplicationInput,
        success: Done,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.post(
      "createSamlApplication",
      "/api/admin/saml-applications",
      {
        payload: SamlApplicationInput,
        success: Schema.Struct({ ...ok, applicationId: Schema.String }).pipe(
          HttpApiSchema.status(201)
        ),
        error: ApiFailure,
      }
    ),
    /**
     * The app's signing certificate. Its route also answers
     * `/saml-applications/idp-certificate` (this provider's certificate as
     * a PEM or DER file), which the Hono route served.
     */
    HttpApiEndpoint.get("samlApplication", "/api/admin/saml-applications/:id", {
      params: id,
      query: { format: Schema.optional(Schema.String) },
      success: Schema.Struct({
        ...ok,
        spSigningCertificate: Schema.NullOr(Schema.String),
      }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.patch(
      "updateSamlApplication",
      "/api/admin/saml-applications/:id",
      {
        params: id,
        payload: SamlApplicationChange,
        success: Done,
        error: ApiFailure,
      }
    ).annotate(DeploymentManaged, "saml"),
    HttpApiEndpoint.delete(
      "deleteSamlApplication",
      "/api/admin/saml-applications/:id",
      {
        params: id,
        success: Done,
        error: ApiFailure,
      }
    ).annotate(DeploymentManaged, "saml"),
    samlProvisioning,
    samlSaveProvisioning.annotate(DeploymentManaged, "saml"),
    samlRemoveProvisioning.annotate(DeploymentManaged, "saml"),
    samlSyncProvisioning,
    samlTestProvisioning.annotate(DeploymentManaged, "saml")
  )
  .annotateEndpoints(OAuthScope, apps)
  .middleware(RejectDeploymentManaged)
  .middleware(AdminAccess)
  .middleware(Authenticated) {}
