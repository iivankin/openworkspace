import type { HttpApiGroup } from "effect/http-api";

/**
 * The seeded demo's people and workspace, and a fake API that answers what
 * the shell itself calls, for Play tests.
 */
import type { Bootstrap, SessionUser } from "../../shared/api/index.ts";
import { corePermissions } from "../../shared/workspace.ts";
import { FakeApi } from "./fake-api.ts";
import type { CoreGroups, Fakes } from "./fake-api.ts";

/** The demo's people, as the dev seed has them. */
export const sam: SessionUser = {
  id: "usr_demo_admin",
  name: "Sam Brooks",
  avatarId: null,
  role: "admin",
  status: "active",
  // Administrators hold every permission.
  permissions: corePermissions.map((permission) => permission.id),
};

export const kate: SessionUser = {
  id: "usr_demo_member",
  name: "Kate Morgan",
  avatarId: null,
  role: "member",
  status: "active",
  permissions: [],
};

export const domain = "demo.example";

export const people = [sam, kate];

/** The workspace's settings the session check reports. */
export type Workspace = {
  name: string | null;
  logoUrl: string | null;
  needsBootstrap: boolean;
  setupDomains: string[];
};

export function demoWorkspace() {
  const workspace: Workspace = {
    name: null,
    logoUrl: null,
    needsBootstrap: false,
    setupDomains: [domain],
  };

  return workspace;
}

/** GET /api/bootstrap for whoever `api.user` is. */
export function bootstrapFor(
  api: FakeApi<HttpApiGroup.Constraint>,
  workspace: Workspace
) {
  const boot: Bootstrap = {
    ok: true,
    needsBootstrap: workspace.needsBootstrap,
    setupDomains: workspace.setupDomains,
    authenticated: api.user !== null,
    deviceBinding: null,
    sessionVersion: api.user ? 1 : null,
    user: api.user,
    mockAuthEnabled: true,
    workspaceLogoUrl: workspace.logoUrl,
    workspaceName: workspace.name,
    modules: {},
  };

  if (!api.user) return boot;

  const local = api.user.name.split(" ")[0]?.toLowerCase() ?? "someone";

  return {
    ...boot,
    account: { email: `${local}@${domain}`, teams: ["Customer care"] },
  } satisfies Bootstrap;
}

/**
 * The fake API with what the shell itself calls (the session check, demo
 * sign-in and sign-out), and `fakes` on top. `workspace` is live: change it
 * and the next session check reports it. `options` adds modules' APIs, as
 * `FakeApi` takes them.
 */
export function demoApi<Groups extends HttpApiGroup.Constraint = CoreGroups>(
  user: SessionUser | null,
  fakes: NoInfer<Fakes<Groups>> = {},
  workspace = demoWorkspace(),
  options: ConstructorParameters<typeof FakeApi>[1] = {}
) {
  const api = new FakeApi<Groups>(user, options);
  // SAFETY: core's API is always served, so its groups' fakes always apply.
  const core: FakeApi = api as never;

  core.answer({
    session: { bootstrap: () => bootstrapFor(api, workspace) },
    auth: {
      mockLogin: ({ payload }) => {
        const found = people.find((person) => person.id === payload.userId);

        if (!found) {
          return {
            ok: false,
            error: { code: "NOT_FOUND", message: "User not found" },
          };
        }

        api.user = found;

        return { ok: true, redirectTo: null };
      },
      logout: () => {
        api.user = null;

        return { ok: true };
      },
    },
  });
  api.answer(fakes);

  return api;
}

/** Scopes as the server describes them (`scopeInfo`), by id. */
export const scopes = {
  openid: {
    id: "openid",
    group: "identity",
    groupTitle: "Your profile",
    label: "Confirm who you are",
    dangerous: false,
  },
  profile: {
    id: "profile",
    group: "identity",
    groupTitle: "Your profile",
    label: "See your name and profile picture",
    dangerous: false,
  },
  groups: {
    id: "groups",
    group: "identity",
    groupTitle: "Your profile",
    label: "See your teams that can use this app",
    dangerous: false,
  },
  offline_access: {
    id: "offline_access",
    group: "identity",
    groupTitle: "Your profile",
    label: "Stay connected while you are away",
    dangerous: false,
  },
  "people.read": {
    id: "people.read",
    group: "people",
    groupTitle: "People",
    label: "See the people and teams in the workspace",
    dangerous: false,
  },
  "admin.people": {
    id: "admin.people",
    group: "administration",
    groupTitle: "Administration",
    label:
      "Invite people, edit members and what they hold, sign them out, and create recovery links.",
    dangerous: false,
  },
  "admin.teams": {
    id: "admin.teams",
    group: "administration",
    groupTitle: "Administration",
    label: "Create teams, change who is in them, and manage what they hold.",
    dangerous: false,
  },
  "admin.access": {
    id: "admin.access",
    group: "administration",
    groupTitle: "Administration",
    label:
      "Make people administrators, change what they may manage, and create sign-in links for administrators and existing accounts",
    dangerous: true,
  },
} as const;
