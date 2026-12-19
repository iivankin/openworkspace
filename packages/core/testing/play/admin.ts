import type {
  AdminState,
  AdminTeam,
  AdminUser,
} from "../../shared/api/groups/admin-people.ts";
import type { WebhookSettings } from "../../shared/api/groups/admin-webhooks.ts";
import type { Updates } from "../../shared/api/groups/admin-workspace.ts";
/**
 * The demo's directory (people and teams) as administration reads it, for
 * Play tests of admin pages, core's and modules'.
 */
import type { SessionUser } from "../../shared/api/index.ts";
import { corePermissions } from "../../shared/workspace.ts";
import { domain, scopes } from "./demo.ts";

export const created = "2026-12-01T10:00:00.000Z";

/** The demo's people, as GET /api/admin/state lists them. */
export function demoUsers() {
  const users: AdminUser[] = [
    {
      id: "usr_demo_admin",
      name: "Sam Brooks",
      avatarId: null,
      role: "admin",
      status: "active",
      permissions: [],
      createdAt: created,
      email: `sam@${domain}`,
    },
    {
      id: "usr_demo_member",
      name: "Kate Morgan",
      avatarId: null,
      role: "member",
      status: "active",
      permissions: [],
      createdAt: created,
      email: `kate@${domain}`,
    },
    {
      id: "usr_demo_invited",
      name: "Alex Rivera",
      avatarId: null,
      role: "member",
      status: "invited",
      permissions: [],
      createdAt: created,
      email: `alex@${domain}`,
    },
  ];

  return users;
}

/** A team as the server lists it. */
export function team(
  id: string,
  name: string,
  members: readonly string[],
  details: Partial<AdminTeam> = {}
) {
  const value: AdminTeam = {
    id,
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    description: null,
    everyone: false,
    managedBy: null,
    createdByUserId: "usr_demo_admin",
    createdAt: created,
    updatedAt: created,
    members: members.map((userId) => ({ userId, permissions: [] })),
    ...details,
  };

  return value;
}

/** The demo's teams: Customer care, and Everyone. */
export function demoTeams() {
  return [
    team(
      "team_demo_support",
      "Customer care",
      ["usr_demo_admin", "usr_demo_member", "usr_demo_invited"],
      { description: "Answers customer mail." }
    ),
    team("team_everyone", "Everyone", [], {
      description: "Everyone active in the workspace",
      everyone: true,
    }),
  ];
}

/** The directory the fake server keeps: change it and the next GET /api/admin/state reports it. */
export type Directory = {
  users: AdminUser[];
  teams: AdminTeam[];
};

export function demoDirectory() {
  const directory: Directory = { users: demoUsers(), teams: demoTeams() };

  return directory;
}

/** GET /api/admin/state for `viewer` over `directory`. */
export function stateOf(directory: Directory, viewer: SessionUser) {
  const state: AdminState = {
    ok: true,
    permissions: viewer.permissions,
    availablePermissions: [...corePermissions],
    teamPermissions: [],
    availableScopes: [
      scopes["people.read"],
      scopes["admin.people"],
      scopes["admin.teams"],
      scopes["admin.access"],
    ],
    domains: [domain],
    users: directory.users,
    teams: directory.teams,
    oidcProvider: {
      configured: true,
      issuer: "http://workspace.test",
      discoveryUrl: "http://workspace.test/.well-known/openid-configuration",
      authorizationUrl: "http://workspace.test/oauth/authorize",
      tokenUrl: "http://workspace.test/oauth/token",
      userinfoUrl: "http://workspace.test/oauth/userinfo",
      jwksUrl: "http://workspace.test/oauth/jwks",
      endSessionUrl: "http://workspace.test/oidc/logout",
      configurationError: null,
    },
    oidcClients: [],
    samlProvider: {
      configured: false,
      entityId: null,
      metadataUrl: null,
      ssoUrl: null,
      certificatePem: null,
      certificateFingerprint: null,
      certificateExpiresAt: null,
      configurationError: null,
    },
    samlApplications: [],
  };

  return state;
}

/** This release, with nothing newer. */
export const upToDate: Updates = {
  ok: true,
  checkFailed: false,
  current: "0.8.0",
  latest: "0.8.0",
  releases: [],
};

/** GET /api/admin/webhooks with none set up. */
export const noWebhooks: WebhookSettings = {
  ok: true,
  webhooks: [],
  deliveries: [],
  resources: [],
};
