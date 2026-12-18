import { expect, test } from "playwright/test";
import { z } from "zod";

// The SSO apps' screens are Play tests (test/play); these need a real
// browser and the Worker.

test("a browser app on another origin reads OIDC discovery and signing keys", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Browser CORS is covered once"
  );
  const discoveryUrl = new URL("/.well-known/openid-configuration", baseURL);
  // Serve both origins over loopback, so this exercises CORS in the browser.
  const otherOrigin = new URL(discoveryUrl);
  otherOrigin.hostname = "127.0.0.1";
  await page.goto(otherOrigin.href);

  const read = (url: string) =>
    page.evaluate(async (target) => (await fetch(target)).json(), url);

  const metadata = z
    .object({ jwks_uri: z.url() })
    .parse(await read(discoveryUrl.href));

  const jwks = z
    .object({ keys: z.array(z.object({ kid: z.string() })) })
    .parse(await read(metadata.jwks_uri));

  expect(jwks.keys.length).toBeGreaterThan(0);
});

test("serves direct SAML login links through the SPA", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Direct route is covered once"
  );
  const response = await page.goto("/saml/login/missing-request");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Sign-in request expired" })
  ).toBeVisible();
});
