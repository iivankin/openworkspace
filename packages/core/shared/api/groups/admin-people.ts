import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { isValidExternalEmailAddress } from "../../email-address.ts";
import { PEOPLE_READ_SCOPE } from "../../oidc.ts";
import {
  isValidXmlCharacters,
  XML_CHARACTERS_ERROR,
} from "../../sso-checks.ts";
import { AdminAccess, AdminTarget } from "../admin.ts";
import { Authenticated, OAuthScope } from "../auth.ts";
import { ApiFailure } from "../failure.ts";
import {
  maxItems,
  maxLength,
  minLength,
  rule,
  TrimmedString,
} from "../rules.ts";
import { AppPassword } from "./account.ts";

/** Administration: state, invitations, users, access links, user sessions. */

const ok = { ok: Schema.Literal(true) } as const;
const Done = Schema.Struct(ok);

/** Times travel as ISO strings, as JSON writes a Date. */
const Iso = Schema.String;

export const AdminRole = Schema.Literals(["admin", "member"]);

export const AdminUserStatus = Schema.Literals([
  "invited",
  "active",
  "disabled",
]);

export const AdminUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  avatarId: Schema.NullOr(Schema.String),
  role: AdminRole,
  status: AdminUserStatus,
  permissions: Schema.Array(Schema.String),
  createdAt: Iso,
  email: Schema.String,
});

export type AdminUser = typeof AdminUser.Type;

export const AdminPermission = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  label: Schema.String,
  description: Schema.String,
});

export type AdminPermission = typeof AdminPermission.Type;

export const AdminTeamPermission = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.String,
});

export type AdminTeamPermission = typeof AdminTeamPermission.Type;

export const ScopeInfo = Schema.Struct({
  id: Schema.String,
  group: Schema.String,
  groupTitle: Schema.String,
  module: Schema.optionalKey(Schema.String),
  label: Schema.String,
  dangerous: Schema.Boolean,
});

export type ScopeInfo = typeof ScopeInfo.Type;

export const AdminTeamMember = Schema.Struct({
  userId: Schema.String,
  permissions: Schema.Array(Schema.String),
});

export type AdminTeamMember = typeof AdminTeamMember.Type;

export const AdminTeam = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.NullOr(Schema.String),
  everyone: Schema.Boolean,
  managedBy: Schema.NullOr(Schema.Literal("deployment")),
  createdByUserId: Schema.String,
  createdAt: Iso,
  updatedAt: Iso,
  members: Schema.Array(AdminTeamMember),
});

export type AdminTeam = typeof AdminTeam.Type;

const AccessTeam = Schema.Struct({
  teamId: Schema.String,
  sentAs: Schema.NullOr(Schema.String),
});

export const ProvisioningSummary = Schema.Struct({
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

export type ProvisioningSummary = typeof ProvisioningSummary.Type;

export const AdminOidcProvider = Schema.Struct({
  configured: Schema.Boolean,
  issuer: Schema.NullOr(Schema.String),
  discoveryUrl: Schema.NullOr(Schema.String),
  authorizationUrl: Schema.NullOr(Schema.String),
  tokenUrl: Schema.NullOr(Schema.String),
  userinfoUrl: Schema.NullOr(Schema.String),
  jwksUrl: Schema.NullOr(Schema.String),
  endSessionUrl: Schema.NullOr(Schema.String),
  configurationError: Schema.NullOr(Schema.String),
});

export type AdminOidcProvider = typeof AdminOidcProvider.Type;

export const AdminSamlProvider = Schema.Struct({
  configured: Schema.Boolean,
  entityId: Schema.NullOr(Schema.String),
  metadataUrl: Schema.NullOr(Schema.String),
  ssoUrl: Schema.NullOr(Schema.String),
  certificatePem: Schema.NullOr(Schema.String),
  certificateFingerprint: Schema.NullOr(Schema.String),
  certificateExpiresAt: Schema.NullOr(Schema.String),
  configurationError: Schema.NullOr(Schema.String),
});

export type AdminSamlProvider = typeof AdminSamlProvider.Type;

export const AdminOidcClient = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  clientType: Schema.Literals(["public", "confidential"]),
  redirectUris: Schema.Array(Schema.String),
  postLogoutRedirectUris: Schema.Array(Schema.String),
  backchannelLogoutUri: Schema.NullOr(Schema.String),
  allowedOrigins: Schema.Array(Schema.String),
  allowedScopes: Schema.Array(Schema.String),
  trusted: Schema.Boolean,
  enabled: Schema.Boolean,
  requirePkce: Schema.Boolean,
  managedBy: Schema.NullOr(Schema.Literal("deployment")),
  lastUsedAt: Schema.NullOr(Iso),
  createdAt: Iso,
  updatedAt: Iso,
  accessTeams: Schema.Array(AccessTeam),
  provisioning: Schema.NullOr(ProvisioningSummary),
});

export type AdminOidcClient = typeof AdminOidcClient.Type;

export const AdminSamlApplication = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  entityId: Schema.String,
  acsUrl: Schema.String,
  nameIdFormat: Schema.Literals(["email", "persistent"]),
  emailAttributeName: Schema.String,
  nameAttributeName: Schema.String,
  groupsAttributeName: Schema.NullOr(Schema.String),
  firstNameAttributeName: Schema.NullOr(Schema.String),
  lastNameAttributeName: Schema.NullOr(Schema.String),
  managedBy: Schema.NullOr(Schema.Literal("deployment")),
  signResponse: Schema.Boolean,
  requireSignedAuthnRequests: Schema.Boolean,
  allowIdpInitiated: Schema.Boolean,
  enabled: Schema.Boolean,
  lastUsedAt: Schema.NullOr(Iso),
  createdAt: Iso,
  updatedAt: Iso,
  accessTeams: Schema.Array(AccessTeam),
  provisioning: Schema.NullOr(ProvisioningSummary),
  launchUrl: Schema.NullOr(Schema.String),
});

export type AdminSamlApplication = typeof AdminSamlApplication.Type;

/** GET /api/admin/state: what administration shows, filtered to what the caller may manage. */
export const AdminState = Schema.Struct({
  ...ok,
  /** What this caller may manage. */
  permissions: Schema.Array(Schema.String),
  /** Everything a member can be given: core's permissions and the modules'. */
  availablePermissions: Schema.Array(AdminPermission),
  /** What a team's members can be given, by the installed modules. */
  teamPermissions: Schema.Array(AdminTeamPermission),
  /** Workspace scopes an administrator may let an app ask for, besides identity. */
  availableScopes: Schema.Array(ScopeInfo),
  /** The workspace's domains, primary first. */
  domains: Schema.Array(Schema.String),
  users: Schema.Array(AdminUser),
  teams: Schema.Array(AdminTeam),
  oidcProvider: AdminOidcProvider,
  oidcClients: Schema.Array(AdminOidcClient),
  samlProvider: AdminSamlProvider,
  samlApplications: Schema.Array(AdminSamlApplication),
});

export type AdminState = typeof AdminState.Type;

/** A person's name, as signing up and inviting check it. */
export const PersonName = TrimmedString.check(
  minLength(2),
  maxLength(80),
  rule(isValidXmlCharacters, XML_CHARACTERS_ERROR)
);

/** An address people sign in as; the server lowercases its domain. */
export const PersonEmail = Schema.String.check(
  rule(isValidExternalEmailAddress, "Enter a valid email address"),
  maxLength(254)
);

export const InvitationInput = Schema.Struct({
  name: PersonName,
  email: PersonEmail,
});

export type InvitationInput = typeof InvitationInput.Type;

export const AccessLink = Schema.Struct({
  kind: Schema.Literals(["invitation", "recovery"]),
  url: Schema.String,
  expiresAt: Iso,
  userId: Schema.String,
});

export type AccessLink = typeof AccessLink.Type;

export const AccessLinkCreated = Schema.Struct({
  ...ok,
  accessLink: AccessLink,
}).pipe(HttpApiSchema.status(201));

/**
 * A change to a person. Unknown permissions are refused by the server, which
 * knows the installed modules' ("Permissions: Unknown permission").
 */
export const UserChange = Schema.Struct({
  name: Schema.optional(PersonName),
  status: Schema.optional(Schema.Literals(["active", "disabled"])),
  role: Schema.optional(AdminRole),
  /** What a member may manage; ignored for administrators, who manage everything. */
  permissions: Schema.optional(
    Schema.Array(Schema.String).check(maxItems(100))
  ),
}).check(
  rule(
    (input: {
      readonly name?: unknown;
      readonly status?: unknown;
      readonly role?: unknown;
      readonly permissions?: unknown;
    }) =>
      input.name !== undefined ||
      input.status !== undefined ||
      input.role !== undefined ||
      input.permissions !== undefined,
    "Provide at least one user change"
  )
);

export type UserChange = typeof UserChange.Type;

export const AdminSession = Schema.Struct({
  id: Schema.String,
  userAgent: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String),
  ipAddress: Schema.NullOr(Schema.String),
  createdAt: Iso,
  expiresAt: Iso,
  isCurrent: Schema.Boolean,
});

export type AdminSession = typeof AdminSession.Type;

const people = { allOf: ["admin.people"] } as const;

export class AdminPeopleGroup extends HttpApiGroup.make("adminPeople")
  .add(
    HttpApiEndpoint.get("state", "/api/admin/state", {
      success: AdminState,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [PEOPLE_READ_SCOPE] }),
    HttpApiEndpoint.post("invite", "/api/admin/invitations", {
      payload: InvitationInput,
      success: AccessLinkCreated,
      error: ApiFailure,
    }).annotate(OAuthScope, people),
    HttpApiEndpoint.post(
      "createAccessLink",
      "/api/admin/users/:id/access-link",
      {
        params: { id: Schema.String },
        success: AccessLinkCreated,
        error: ApiFailure,
      }
    )
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "id"),
    HttpApiEndpoint.patch("updateUser", "/api/admin/users/:id", {
      params: { id: Schema.String },
      payload: UserChange,
      success: Done,
      error: ApiFailure,
    })
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "id"),
    HttpApiEndpoint.delete("deleteUser", "/api/admin/users/:id", {
      params: { id: Schema.String },
      success: Schema.Struct({ ...ok, userId: Schema.String }),
      error: ApiFailure,
    })
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "id"),
    HttpApiEndpoint.get("userSessions", "/api/admin/users/:userId/sessions", {
      params: { userId: Schema.String },
      success: Schema.Struct({ ...ok, sessions: Schema.Array(AdminSession) }),
      error: ApiFailure,
    })
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "userId"),
    HttpApiEndpoint.delete(
      "revokeUserSession",
      "/api/admin/users/:userId/sessions/:sessionId",
      {
        params: { userId: Schema.String, sessionId: Schema.String },
        success: Schema.Struct({
          ...ok,
          revokedSessionId: Schema.String,
          current: Schema.Boolean,
        }),
        error: ApiFailure,
      }
    )
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "userId"),
    HttpApiEndpoint.get(
      "userAppPasswords",
      "/api/admin/users/:userId/app-passwords",
      {
        params: { userId: Schema.String },
        success: Schema.Struct({
          ...ok,
          passwords: Schema.Array(AppPassword),
        }),
        error: ApiFailure,
      }
    )
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "userId"),
    HttpApiEndpoint.delete(
      "revokeUserAppPassword",
      "/api/admin/users/:userId/app-passwords/:id",
      {
        params: { userId: Schema.String, id: Schema.String },
        success: Done,
        error: ApiFailure,
      }
    )
      .annotate(OAuthScope, people)
      .annotate(AdminTarget, "userId")
  )
  .middleware(AdminAccess)
  .middleware(Authenticated) {}
