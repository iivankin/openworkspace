import { beforeAll, describe, expect, it } from "bun:test";

import { z } from "zod";

import { required } from "../../shared/invariant.ts";
import { env, useFreshWorkspace, worker } from "../../testing/client.ts";
import type { JsonObject } from "../../worker/lib/json.ts";

useFreshWorkspace();

const origin = "http://example.test";

let adminCookie = "";
let memberCookie = "";
let outsiderCookie = "";

const sessionCookie = (response: Response) =>
  required(
    response.headers.get("set-cookie")?.split(";", 1)[0],
    "signing in sets a session cookie"
  );

function call(cookie: string, path: string, body?: JsonObject) {
  const headers = new Headers({ cookie });

  if (body !== undefined) headers.set("content-type", "application/json");

  return worker.fetch(
    new Request(`${origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
}

async function created<T>(response: Response, schema: z.ZodType<T>) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBeLessThan(400);

  return schema.parse(body);
}

/** Invites someone, makes them active and signs them in. */
async function person(name: string, email: string) {
  const { accessLink } = await created(
    await call(adminCookie, "/api/admin/invitations", { name, email }),
    z.object({ accessLink: z.object({ userId: z.string() }) })
  );

  await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
    .bind(accessLink.userId)
    .run();

  const login = await worker.fetch(
    new Request(`${origin}/api/auth/mock/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: accessLink.userId }),
    })
  );

  expect(login.status).toBe(200);
  await login.body?.cancel();

  return { userId: accessLink.userId, cookie: sessionCookie(login) };
}

function oidcApp(
  name: string,
  teamId: string,
  extra: { readonly enabled?: boolean } = {}
) {
  return {
    name,
    clientType: "confidential",
    accessTeams: [{ teamId }],
    redirectUris: [
      `https://${name.toLowerCase()}.example.test/login/generic_oauth`,
    ],
    postLogoutRedirectUris: [],
    allowedOrigins: [],
    allowedScopes: ["openid", "email"],
    trusted: true,
    enabled: true,
    ...extra,
  };
}

const appsSchema = z.object({
  ok: z.literal(true),
  apps: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      protocol: z.enum(["oidc", "saml"]),
      launchUrl: z.string(),
    })
  ),
});

async function appsOf(cookie: string) {
  return created(await call(cookie, "/api/auth/apps"), appsSchema);
}

let wikiId = "";

beforeAll(async () => {
  const bootstrap = await worker.fetch(
    new Request(`${origin}/api/auth/mock/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Admin", email: "admin@example.test" }),
    })
  );

  adminCookie = sessionCookie(bootstrap);
  await bootstrap.body?.cancel();

  const member = await person("Sam Brooks", "sam@example.test");
  memberCookie = member.cookie;
  outsiderCookie = (await person("Olu Ade", "olu@example.test")).cookie;

  const teamId = async (name: string, slug: string) =>
    (
      await created(
        await call(adminCookie, "/api/admin/teams", {
          name,
          slug,
          description: null,
          members: [{ userId: member.userId }],
        }),
        z.object({ teamId: z.string() })
      )
    ).teamId;

  const product = await teamId("Product", "product");
  await teamId("Customer care", "customer-care");

  const oidc = z.object({ clientId: z.string() });
  await created(
    await call(
      adminCookie,
      "/api/admin/oidc-clients",
      oidcApp("Grafana", product)
    ),
    oidc
  );
  await created(
    await call(
      adminCookie,
      "/api/admin/oidc-clients",
      oidcApp("Retired", product, { enabled: false })
    ),
    oidc
  );
  await created(
    await call(
      adminCookie,
      "/api/admin/oidc-clients",
      oidcApp("Handbook", "team_everyone")
    ),
    oidc
  );

  wikiId = (
    await created(
      await call(adminCookie, "/api/admin/saml-applications", {
        name: "Wiki",
        entityId: "https://wiki.example.test/saml/metadata",
        acsUrl: "https://wiki.example.test/saml/acs",
        nameIdFormat: "email",
        accessTeams: [{ teamId: product }],
        emailAttributeName: "email",
        nameAttributeName: "name",
        groupsAttributeName: null,
        signResponse: true,
        requireSignedAuthnRequests: false,
        spSigningCertificate: null,
        allowIdpInitiated: true,
        enabled: true,
      }),
      z.object({ applicationId: z.string() })
    )
  ).applicationId;
});

describe("GET /api/auth/apps", () => {
  it("lists the enabled apps a person's teams admit them to, with where each opens", async () => {
    const { apps } = await appsOf(memberCookie);

    expect(apps.map(({ name, protocol }) => ({ name, protocol }))).toEqual([
      { name: "Grafana", protocol: "oidc" },
      { name: "Handbook", protocol: "oidc" },
      { name: "Wiki", protocol: "saml" },
    ]);
    // An OIDC app opens at its own site; a SAML app that allows it signs straight in.
    expect(apps[0]?.launchUrl).toBe("https://grafana.example.test");
    expect(
      new URL(required(apps[2], "Wiki is listed").launchUrl).pathname
    ).toBe(`/saml/launch/${wikiId}`);
  });

  it("leaves out apps whose teams the person isn't in", async () => {
    const { apps } = await appsOf(outsiderCookie);
    expect(apps.map((app) => app.name)).toEqual(["Handbook"]);
  });

  it("is for signed-in people only", async () => {
    const response = await worker.fetch(new Request(`${origin}/api/auth/apps`));
    expect(response.status).toBe(401);
    await response.body?.cancel();
  });
});

describe("GET /api/bootstrap account", () => {
  it("carries the person's address and teams, Everyone aside, by name", async () => {
    const response = await call(memberCookie, "/api/bootstrap");
    expect(await response.json()).toMatchObject({
      account: {
        email: "sam@example.test",
        teams: ["Customer care", "Product"],
      },
    });

    const outsider = await call(outsiderCookie, "/api/bootstrap");
    expect(await outsider.json()).toMatchObject({
      account: { email: "olu@example.test", teams: [] },
    });
  });

  it("has no account signed out", async () => {
    const response = await worker.fetch(new Request(`${origin}/api/bootstrap`));
    expect(await response.json()).not.toHaveProperty("account");
  });
});
