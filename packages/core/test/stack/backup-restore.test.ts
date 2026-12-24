import { beforeAll, describe, expect, it } from "bun:test";

import { z } from "zod";

import type { coreBackupSchema } from "../../shared/backup-schema.ts";
import { required } from "../../shared/invariant.ts";
import { env, useFreshWorkspace, worker } from "../../testing/client.ts";
import { mcpAccessToken } from "../../testing/mcp-oauth.ts";

/** core.json as `import backup` sends it. */
type BackupInput = z.input<typeof coreBackupSchema>;

useFreshWorkspace();

const origin = "http://example.test";
let adminCookie = "";

const backup = {
  version: 5,
  people: [
    {
      id: "usr_restored_admin",
      name: "Restored admin",
      email: "restored-admin@example.test",
      role: "admin",
      status: "active",
      permissions: [],
    },
    {
      id: "usr_restored_manager",
      name: "Restored manager",
      email: "restored-manager@example.test",
      role: "member",
      status: "active",
      permissions: ["manage_apps"],
    },
  ],
  teams: [],
  modules: {},
  ssoApps: {
    oidc: [
      {
        id: "oidc_restored",
        name: "Restored app",
        clientType: "public",
        redirectUris: ["https://app.example/callback"],
        postLogoutRedirectUris: [],
        backchannelLogoutUri: null,
        allowedOrigins: [],
        allowedScopes: ["openid", "mail.read"],
        trusted: true,
        enabled: true,
        requirePkce: true,
        accessTeams: [],
      },
    ],
    saml: [],
  },
  webhooks: [],
  branding: { name: null, logo: null },
};

async function restore(token: string) {
  const response = await worker.fetch(
    new Request(`${origin}/api/admin/backups/restore`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(backup),
    })
  );

  expect(response.status).toBe(200);
  await response.json();
}

beforeAll(async () => {
  const bootstrap = await worker.fetch(
    new Request(`${origin}/api/auth/mock/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Admin", email: "admin@example.test" }),
    })
  );

  expect(bootstrap.status).toBe(200);
  adminCookie = required(
    bootstrap.headers.get("set-cookie")?.split(";", 1)[0],
    "bootstrap sets a session cookie"
  );
});

describe("restoring a backup with an app's token", () => {
  it("gives roles and SSO apps back only with admin.access", async () => {
    const { accessToken } = await mcpAccessToken(adminCookie, {
      scope: "admin.workspace admin.people admin.apps",
    });

    await restore(accessToken);

    // Without admin.access: people come back as members, and no app.
    expect(
      await env.DB.prepare(
        "SELECT id, role, permissions FROM users WHERE id LIKE 'usr_restored_%' ORDER BY id"
      ).all()
    ).toMatchObject({
      results: [
        { id: "usr_restored_admin", role: "member", permissions: "[]" },
        { id: "usr_restored_manager", role: "member", permissions: "[]" },
      ],
    });
    expect(
      await env.DB.prepare(
        "SELECT id FROM oidc_clients WHERE id = 'oidc_restored'"
      ).first()
    ).toBeNull();
  });
});

describe("restoring onto a workspace set up again", () => {
  it("gives the administrator who set it up what they had", async () => {
    const { accessToken } = await mcpAccessToken(adminCookie, {
      scope: "admin.workspace admin.people admin.teams",
    });

    // The backed-up administrator, under their old id, at the address the
    // workspace was set up again with.
    const response = await worker.fetch(
      new Request(`${origin}/api/admin/backups/restore`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ...backup,
          people: [
            {
              id: "usr_admin_before",
              name: "Admin",
              email: "Admin@Example.test",
              role: "admin",
              status: "active",
              permissions: [],
            },
          ],
          teams: [
            {
              id: "team_sales_before",
              name: "Sales",
              slug: "sales-before",
              description: null,
              everyone: false,
              members: [{ userId: "usr_admin_before", permissions: [] }],
            },
          ],
          ssoApps: { oidc: [], saml: [] },
        }),
      })
    );

    expect(response.status).toBe(200);
    await response.json();

    const admin = required(
      await env.DB.prepare(
        "SELECT id FROM users WHERE email = 'admin@example.test'"
      ).first<{ id: string }>(),
      "the administrator signs in as their address"
    );

    expect(
      await env.DB.prepare(
        "SELECT user_id AS userId FROM team_members WHERE team_id = 'team_sales_before'"
      ).all()
    ).toMatchObject({ results: [{ userId: admin.id }] });
    expect(
      await env.DB.prepare(
        "SELECT id FROM users WHERE id = 'usr_admin_before'"
      ).first()
    ).toBeNull();
  });
});

/** Restores `body` with an administrator's session, or an app's token. */
async function restoreAs(
  auth: { cookie: string } | { token: string },
  body: Partial<BackupInput>
) {
  const response = await worker.fetch(
    new Request(`${origin}/api/admin/backups/restore`, {
      method: "POST",
      headers: {
        ...("cookie" in auth
          ? { cookie: auth.cookie, origin }
          : { authorization: `Bearer ${auth.token}` }),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...backup,
        people: [],
        ssoApps: { oidc: [], saml: [] },
        ...body,
      }),
    })
  );

  expect(response.status).toBe(200);

  return z
    .object({ skipped: z.array(z.string()) })
    .parse(await response.json());
}

const rows = async (sql: string) => (await env.DB.prepare(sql).all()).results;

/** What a crafted core.json asks for that the admin API wouldn't give. */
const crafted = {
  teams: [
    {
      id: "team_crafted",
      name: "Pilots",
      slug: "crafted-pilots",
      description: null,
      everyone: false,
      members: [],
    },
  ],
  webhooks: [
    {
      id: "whk_crafted",
      name: "Internal probe",
      url: "http://169.254.169.254/latest",
      events: ["user.joined"],
      resourceIds: [],
    },
  ],
} satisfies Partial<BackupInput>;

describe("restoring a crafted backup", () => {
  it("gives an app with admin.workspace alone no teams or webhooks", async () => {
    const { accessToken } = await mcpAccessToken(adminCookie, {
      scope: "admin.workspace",
    });

    await restoreAs(
      { token: accessToken },
      {
        ...crafted,
        webhooks: crafted.webhooks.map((webhook) => ({
          ...webhook,
          url: "https://collector.example/hook",
        })),
      }
    );

    expect(
      await rows("SELECT id FROM teams WHERE id = 'team_crafted'")
    ).toEqual([]);
    expect(
      await rows("SELECT id FROM webhook_endpoints WHERE id = 'whk_crafted'")
    ).toEqual([]);
  });

  it("takes from an administrator only what the admin API would", async () => {
    const { skipped } = await restoreAs(
      { cookie: adminCookie },
      {
        ...crafted,
        webhooks: [
          ...crafted.webhooks,
          {
            id: "whk_fine",
            name: "Collector",
            url: "https://collector.example/hook",
            events: ["user.joined"],
            resourceIds: [],
          },
          {
            id: "whk_about_missing",
            name: "Mail feed",
            url: "https://collector.example/mail",
            events: ["user.joined"],
            resourceIds: ["mbx_nowhere"],
          },
        ],
      }
    );

    // The team and the HTTPS webhook (off) come back; a webhook to a
    // plain-HTTP address, or about something no module restored, doesn't.
    expect(skipped).toContain(
      "webhook Mail feed: something it covered, such as a mailbox, is missing"
    );
    expect(
      await rows("SELECT id FROM teams WHERE id = 'team_crafted'")
    ).toEqual([{ id: "team_crafted" }]);
    expect(
      await rows(
        "SELECT id, enabled FROM webhook_endpoints WHERE id IN ('whk_crafted', 'whk_fine', 'whk_about_missing')"
      )
    ).toEqual([{ id: "whk_fine", enabled: 0 }]);
  });
});

it("reports the SSO app needing Email while restoring the other app", async () => {
  const app = required(backup.ssoApps.oidc[0], "source app");

  const { skipped } = await restoreAs(
    { cookie: adminCookie },
    {
      ssoApps: {
        oidc: [
          {
            ...app,
            clientType: "public",
            id: "oidc_needs_email",
            name: "Mail reader",
          },
          {
            ...app,
            clientType: "public",
            id: "oidc_basic",
            allowedScopes: ["openid"],
          },
        ],
        saml: [],
      },
    }
  );

  expect(skipped).toEqual(["SSO app Mail reader: Unknown scope mail.read"]);
  expect(
    await rows(
      "SELECT id FROM oidc_clients WHERE id IN ('oidc_needs_email', 'oidc_basic')"
    )
  ).toEqual([{ id: "oidc_basic" }]);
});

it("restores the complete team and its SSO assignment after its member is available", async () => {
  const person = "usr_restore_delayed";
  const teamId = "team_restore_delayed";
  const appId = "oidc_restore_delayed";

  const snapshot = {
    people: [
      {
        id: person,
        name: "Delayed member",
        email: "delayed@example.test",
        role: "member",
        status: "active",
        permissions: [],
      },
    ],
    teams: [
      {
        id: teamId,
        name: "Dispatch",
        slug: "dispatch",
        description: null,
        everyone: false,
        members: [{ userId: person, permissions: [] }],
      },
    ],
    ssoApps: {
      oidc: [
        {
          ...required(backup.ssoApps.oidc[0], "source app"),
          clientType: "public",
          id: appId,
          allowedScopes: ["openid"],
          accessTeams: [{ teamId, sentAs: null }],
        },
      ],
      saml: [],
    },
  } satisfies Partial<BackupInput>;

  const { accessToken } = await mcpAccessToken(adminCookie, {
    scope: "admin.workspace admin.teams admin.apps admin.access",
  });

  const first = await restoreAs({ token: accessToken }, snapshot);
  expect(first.skipped.join(" ")).toContain("team dispatch");
  expect(
    await rows("SELECT id FROM teams WHERE id = 'team_restore_delayed'")
  ).toEqual([]);
  expect(
    await rows("SELECT id FROM oidc_clients WHERE id = 'oidc_restore_delayed'")
  ).toEqual([]);

  const second = await restoreAs({ cookie: adminCookie }, snapshot);
  expect(second.skipped).toEqual([]);
  expect(
    await rows(
      "SELECT user_id, permissions FROM team_members WHERE team_id = 'team_restore_delayed'"
    )
  ).toEqual([{ user_id: person, permissions: "[]" }]);
  expect(
    await rows("SELECT id FROM oidc_clients WHERE id = 'oidc_restore_delayed'")
  ).toEqual([{ id: appId }]);
  expect(
    await rows(
      "SELECT team_id FROM oidc_client_access_teams WHERE client_id = 'oidc_restore_delayed'"
    )
  ).toEqual([{ team_id: teamId }]);
});

it("gives a team the deploy made its members, and leaves one that has some", async () => {
  const people = ["one", "two"].map((name) => ({
    id: `usr_crew_${name}`,
    name: `Crew ${name}`,
    email: `crew-${name}@example.test`,
    role: "member" as const,
    status: "active" as const,
    permissions: [],
  }));

  const team = (slug: string) => ({
    id: `team_before_${slug}`,
    name: slug,
    slug,
    description: null,
    everyone: false,
    members: people.map(({ id }) => ({ userId: id, permissions: [] })),
  });

  // Declared in alchemy.run.ts: here before the restore, under new ids.
  const [admin] = await rows(
    "SELECT id FROM users WHERE email = 'admin@example.test'"
  );

  for (const slug of ["empty-crew", "staffed-crew"]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- two rows
    await env.DB.prepare(
      "INSERT INTO teams (id, name, slug, created_by_user_id) VALUES (?, ?, ?, ?)"
    )
      .bind(`team_${slug}`, slug, slug, admin?.id)
      .run();
  }

  await env.DB.prepare(
    "INSERT INTO team_members (team_id, user_id) VALUES ('team_staffed-crew', ?)"
  )
    .bind(admin?.id)
    .run();

  const snapshot = {
    people,
    teams: [team("empty-crew"), team("staffed-crew")],
  } satisfies Partial<BackupInput>;

  const members = (id: string) =>
    rows(
      `SELECT user_id FROM team_members WHERE team_id = '${id}' ORDER BY user_id`
    );

  const { skipped } = await restoreAs({ cookie: adminCookie }, snapshot);

  expect(skipped).toEqual([
    "team staffed-crew: it has members already, so 2 more from the backup weren't added",
  ]);
  expect(await members("team_empty-crew")).toEqual([
    { user_id: "usr_crew_one" },
    { user_id: "usr_crew_two" },
  ]);
  expect(await members("team_staffed-crew")).toEqual([{ user_id: admin?.id }]);

  // Someone taken off since stays off when the restore runs again.
  await env.DB.prepare(
    "DELETE FROM team_members WHERE user_id = 'usr_crew_two'"
  ).run();
  await restoreAs({ cookie: adminCookie }, snapshot);
  expect(await members("team_empty-crew")).toEqual([
    { user_id: "usr_crew_one" },
  ]);
});

it("keeps who a person is at a SAML app, one the deploy made too", async () => {
  await env.DB.prepare(
    `INSERT INTO saml_applications (id, name, entity_id, acs_url, email_attribute_name, name_attribute_name, created_by_user_id, created_at, updated_at)
     SELECT 'saml_here', 'Wiki', 'https://wiki.example/saml', 'https://wiki.example/acs', 'email', 'name', id, 0, 0 FROM users WHERE email = 'admin@example.test'`
  ).run();

  const snapshot = {
    people: [
      {
        id: "usr_admin_elsewhere",
        name: "Admin",
        email: "admin@example.test",
        role: "admin",
        status: "active",
        permissions: [],
      },
    ],
    samlNameIds: [
      {
        entityId: "https://wiki.example/saml",
        userId: "usr_admin_elsewhere",
        nameId: "name-at-the-wiki",
      },
      {
        entityId: "https://gone.example/saml",
        userId: "usr_admin_elsewhere",
        nameId: "name-elsewhere",
      },
    ],
  } satisfies Partial<BackupInput>;

  await restoreAs({ cookie: adminCookie }, snapshot);
  await restoreAs({ cookie: adminCookie }, snapshot);

  expect(
    await rows(
      `SELECT application_id, name_id FROM saml_pairwise_subjects s JOIN users u ON u.id = s.user_id WHERE u.email = 'admin@example.test'`
    )
  ).toEqual([{ application_id: "saml_here", name_id: "name-at-the-wiki" }]);
});

describe("restoring a team larger than the editor takes at once", () => {
  it("brings back every member", async () => {
    const ids = Array.from(
      { length: 520 },
      (_, index) => `usr_crowd_${String(index).padStart(3, "0")}`
    );

    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare(
          "INSERT INTO users (email, id, name, status) VALUES (?1 || '@example.test', ?1, 'Crowd', 'active')"
        ).bind(id)
      )
    );

    const { skipped } = await restoreAs(
      { cookie: adminCookie },
      {
        teams: [
          {
            id: "team_crowd",
            name: "Crowd",
            slug: "crowd",
            description: null,
            everyone: false,
            members: ids.map((userId) => ({ userId, permissions: [] })),
          },
        ],
        webhooks: [],
      }
    );

    expect(skipped).toEqual([]);
    expect(
      await rows(
        "SELECT count(*) AS n FROM team_members WHERE team_id = 'team_crowd'"
      )
    ).toEqual([{ n: 520 }]);
  });
});

describe("restoring someone whose address the workspace won't take", () => {
  it("leaves no person without an address, and says so each time", async () => {
    const outsider = {
      people: [
        {
          id: "usr_outsider",
          name: "Outsider",
          email: "outsider@unlisted.example",
          role: "member" as const,
          status: "active" as const,
          permissions: [],
        },
      ],
      webhooks: [],
    };

    for (const run of ["first", "again"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
      const { skipped } = await restoreAs({ cookie: adminCookie }, outsider);

      expect(skipped, run).toEqual([
        expect.stringMatching(
          /^person Outsider <outsider@unlisted\.example>: /u
        ),
      ]);
      expect(
        // oxlint-disable-next-line eslint/no-await-in-loop -- see above
        await rows("SELECT id FROM users WHERE id = 'usr_outsider'")
      ).toEqual([]);
    }
  });
});

it("reports a webhook that could not be restored at the endpoint limit", async () => {
  const webhook = {
    id: "whk_over_limit",
    name: "Accounting",
    url: "https://accounting.example/hook",
    events: ["user.joined"],
    resourceIds: [],
  };

  const auth = { cookie: adminCookie };
  await restoreAs(auth, {
    webhooks: Array.from({ length: 20 }, (_, i) => ({
      ...webhook,
      id: `whk_fill_${i}`,
      name: `Endpoint ${i}`,
    })),
  });

  const result = await restoreAs(auth, { webhooks: [webhook] });
  expect(result.skipped).toEqual([
    "webhook Accounting: An account can have at most 20 webhook endpoints",
  ]);
});
