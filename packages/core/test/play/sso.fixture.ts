import type { SessionUser } from "@open-workspace/core/shared/api";

import type {
  AdminOidcClient,
  AdminSamlApplication,
  AdminState,
  AdminTeam,
  AdminUser,
  ProvisioningSummary,
} from "../../shared/api/groups/admin-people.ts";
import type { Updates } from "../../shared/api/groups/admin-workspace.ts";
import { corePermissions } from "../../shared/workspace.ts";
import { origin } from "../../testing/play/environment.ts";
import type { Fakes } from "../../testing/play/fake-api.ts";
import { demoApi, domain, kate, sam } from "./demo.fixture.ts";

const created = "2026-12-01T10:00:00.000Z";

/** The workspace scopes administrators may let an app ask for (`scopeInfo(workspaceScopeIds())`). */
const availableScopes = [
  {
    id: "people.read",
    group: "people",
    groupTitle: "People",
    label: "See the people and teams in the workspace",
    dangerous: false,
  },
  {
    id: "admin.people",
    group: "administration",
    groupTitle: "Administration",
    label:
      "Invite people, edit members and what they hold, sign them out, and create recovery links.",
    dangerous: false,
  },
  {
    id: "admin.teams",
    group: "administration",
    groupTitle: "Administration",
    label: "Create teams, change who is in them, and manage what they hold.",
    dangerous: false,
  },
  {
    id: "admin.access",
    group: "administration",
    groupTitle: "Administration",
    label:
      "Make people administrators, change what they may manage, and create sign-in links for administrators and existing accounts",
    dangerous: true,
  },
];

const adminUser = (user: SessionUser) =>
  ({
    id: user.id,
    name: user.name,
    avatarId: null,
    role: user.role === "admin" ? "admin" : "member",
    status: "active",
    permissions: user.role === "admin" ? [] : user.permissions,
    createdAt: created,
    email: `${user.name.split(" ")[0]?.toLowerCase()}@${domain}`,
  }) satisfies AdminUser;

const team = (
  id: string,
  name: string,
  description: string | null,
  members: readonly string[],
  everyone = false
) =>
  ({
    id,
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    description,
    everyone,
    managedBy: null,
    createdByUserId: sam.id,
    createdAt: created,
    updatedAt: created,
    members: members.map((userId) => ({ userId, permissions: [] })),
  }) satisfies AdminTeam;

/** The demo's provider settings: OIDC and SAML both set up. */
const oidcProvider = {
  configured: true,
  issuer: origin,
  discoveryUrl: `${origin}/.well-known/openid-configuration`,
  authorizationUrl: `${origin}/oauth/authorize`,
  tokenUrl: `${origin}/oauth/token`,
  userinfoUrl: `${origin}/oauth/userinfo`,
  jwksUrl: `${origin}/.well-known/jwks.json`,
  endSessionUrl: `${origin}/oauth/logout`,
  configurationError: null,
};

const samlProvider = {
  configured: true,
  entityId: `${origin}/saml/metadata`,
  metadataUrl: `${origin}/saml/metadata`,
  ssoUrl: `${origin}/saml/sso`,
  certificatePem:
    "-----BEGIN CERTIFICATE-----\nMIIBfixture\n-----END CERTIFICATE-----",
  certificateFingerprint: "AA:BB:CC",
  certificateExpiresAt: "2036-12-01T10:00:00.000Z",
  configurationError: null,
};

/** An OIDC app as the overview lists it, from what an administrator sent. */
export function oidcClient(
  id: string,
  input: Partial<AdminOidcClient> & { readonly name: string }
) {
  const client: AdminOidcClient = {
    id,
    clientType: "public",
    redirectUris: [],
    postLogoutRedirectUris: [],
    backchannelLogoutUri: null,
    allowedOrigins: [],
    allowedScopes: ["openid"],
    trusted: false,
    enabled: true,
    requirePkce: true,
    managedBy: null,
    lastUsedAt: null,
    createdAt: created,
    updatedAt: created,
    accessTeams: [],
    provisioning: null,
    ...input,
  };

  return client;
}

/** "Imported wiki": a disabled public OIDC app nobody may sign in to yet. */
export const importedWiki = oidcClient("cli_imported", {
  name: "Imported wiki",
  enabled: false,
  redirectUris: ["https://wiki.example.test/callback"],
});

/** A provisioning status as the server reports it. */
export function provisioningStatus(
  baseUrl: string,
  change: Partial<ProvisioningSummary> = {}
) {
  const status: ProvisioningSummary = {
    enabled: true,
    paused: false,
    baseUrl,
    lastSyncAt: created,
    lastSuccessAt: created,
    lastError: null,
    syncing: false,
    users: 1,
    deactivatedUsers: 0,
    groups: 0,
    ...change,
  };

  return status;
}

const noUpdates: Updates = {
  ok: true,
  checkFailed: false,
  current: "0.8.0",
  latest: "0.8.0",
  releases: [],
};

/**
 * Administration's single sign-on apps on a fake server that keeps what the
 * app writes: the overview (`GET /api/admin/state`) lists the apps created
 * and changed since. `fakes` go on top.
 */
export function ssoApi(
  options: {
    readonly user?: SessionUser;
    readonly oidcClients?: readonly AdminOidcClient[];
    readonly fakes?: Fakes;
  } = {}
) {
  const user = options.user ?? sam;
  const oidcClients = [...(options.oidcClients ?? [])];
  const samlApplications: AdminSamlApplication[] = [];
  const provisioning = new Map<string, ProvisioningSummary>();
  let nextId = 1;

  const state = () =>
    ({
      ok: true,
      permissions:
        user.role === "admin"
          ? corePermissions.map((permission) => permission.id)
          : user.permissions,
      availablePermissions: [...corePermissions],
      teamPermissions: [],
      availableScopes,
      domains: [domain],
      users: [adminUser(sam), adminUser(kate)],
      teams: [
        team("team_demo_support", "Customer care", "Answers customer mail.", [
          sam.id,
          kate.id,
        ]),
        team(
          "team_everyone",
          "Everyone",
          "Everyone active in the workspace",
          [],
          true
        ),
      ],
      oidcProvider,
      oidcClients: oidcClients.map((client) => ({
        ...client,
        provisioning: provisioning.get(client.id) ?? null,
      })),
      samlProvider,
      samlApplications: samlApplications.map((application) => ({
        ...application,
        provisioning: provisioning.get(application.id) ?? null,
      })),
    }) satisfies AdminState;

  const api = demoApi(user, {
    adminWorkspace: { updates: () => noUpdates },
    adminPeople: { state },
    adminApps: {
      validateOidcClient: () => ({ ok: true }),
      createOidcClient: ({ payload }) => {
        const id = `cli_${nextId++}`;

        oidcClients.push(
          oidcClient(id, { ...payload, accessTeams: [...payload.accessTeams] })
        );

        return {
          ok: true,
          clientId: id,
          clientSecret:
            payload.clientType === "confidential" ? "owsec_fixture" : null,
        };
      },
      updateOidcClient: ({ params, payload }) => {
        const index = oidcClients.findIndex(
          (client) => client.id === params.id
        );

        const current = oidcClients[index];

        if (!current) {
          return {
            ok: false,
            error: { code: "NOT_FOUND", message: "Client not found" },
          };
        }

        oidcClients[index] = { ...current, ...payload };

        return { ok: true };
      },
      oidcProvisioning: ({ params }) => ({
        ok: true,
        provisioning: provisioning.get(params.id) ?? null,
      }),
      oidcSaveProvisioning: ({ params, payload }) => {
        const enabled =
          oidcClients.find((client) => client.id === params.id)?.enabled ??
          false;

        provisioning.set(
          params.id,
          provisioningStatus(payload.baseUrl, {
            enabled: payload.enabled,
            paused: !enabled,
            lastSyncAt: null,
            lastSuccessAt: null,
            users: 0,
          })
        );

        return { ok: true };
      },
      parseSamlMetadata: () => ({
        ok: true,
        draft: {
          name: null,
          entityId: "urn:example:wiki",
          acsUrl: "https://wiki.example.test/saml/acs",
          nameIdFormat: "email",
          requireSignedAuthnRequests: false,
          spSigningCertificate: null,
          warnings: [],
        },
      }),
      validateSamlApplication: () => ({ ok: true }),
      createSamlApplication: ({ payload }) => {
        const id = `saml_${nextId++}`;

        samlApplications.push({
          ...payload,
          id,
          accessTeams: [...payload.accessTeams],
          managedBy: null,
          lastUsedAt: null,
          createdAt: created,
          updatedAt: created,
          provisioning: null,
          launchUrl: `${origin}/saml/launch/${id}`,
        });

        return { ok: true, applicationId: id };
      },
      samlApplication: () => ({ ok: true, spSigningCertificate: null }),
      updateSamlApplication: ({ params, payload }) => {
        const index = samlApplications.findIndex(
          (application) => application.id === params.id
        );

        const current = samlApplications[index];

        if (current) samlApplications[index] = { ...current, ...payload };

        return { ok: true };
      },
      samlProvisioning: ({ params }) => ({
        ok: true,
        provisioning: provisioning.get(params.id) ?? null,
      }),
      samlSaveProvisioning: ({ params, payload }) => {
        provisioning.set(
          params.id,
          provisioningStatus(payload.baseUrl, { enabled: payload.enabled })
        );

        return { ok: true };
      },
    },
  });

  api.answer(options.fakes ?? {});

  return { api, provisioning };
}
