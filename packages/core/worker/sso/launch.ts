import { and, eq } from "drizzle-orm";

import { isAllowedOidcRedirectUri } from "../../shared/sso-checks";
import type { Database } from "../db/client";
import {
  oidcClientAccess,
  oidcClients,
  samlApplicationAccess,
  samlApplications,
} from "../db/schema";
import type { AppEnv } from "../env";
import { samlPublicUrls } from "../saml/configuration";

export type LaunchableApp = {
  id: string;
  name: string;
  protocol: "oidc" | "saml";
  launchUrl: string;
};

/** Where a web app lives, by the first of its URLs on the web. */
function webOrigin(urls: readonly string[]) {
  for (const value of urls) {
    if (!isAllowedOidcRedirectUri(value)) continue;
    const url = new URL(value);

    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.origin;
    }
  }

  return null;
}

/** The SAML identity provider's base, or null while SAML isn't set up. */
function samlBase(env: AppEnv["Bindings"]) {
  try {
    return samlPublicUrls(env).entityId;
  } catch {
    return null;
  }
}

/**
 * The single sign-on apps a person may open, by name: enabled OIDC clients an
 * administrator added and enabled SAML applications, each only when the
 * person is in a team it admits (the same `oidc_client_access` and
 * `saml_application_access` views sign-in checks). A SAML app that allows
 * IdP-initiated sign-in opens signed in through /saml/launch; any other app
 * opens at its own site, where its sign-in button brings the person back.
 * Apps with no web address (native apps only) are left out.
 */
export async function launchableApps(
  db: Database,
  env: AppEnv["Bindings"],
  userId: string
) {
  const [clients, applications] = await db.batch([
    db
      .select({
        id: oidcClients.id,
        name: oidcClients.name,
        redirectUris: oidcClients.redirectUris,
      })
      .from(oidcClients)
      .innerJoin(
        oidcClientAccess,
        and(
          eq(oidcClientAccess.clientId, oidcClients.id),
          eq(oidcClientAccess.userId, userId)
        )
      )
      .where(
        and(
          eq(oidcClients.enabled, true),
          eq(oidcClients.registration, "admin")
        )
      ),
    db
      .select({
        id: samlApplications.id,
        name: samlApplications.name,
        acsUrl: samlApplications.acsUrl,
        allowIdpInitiated: samlApplications.allowIdpInitiated,
      })
      .from(samlApplications)
      .innerJoin(
        samlApplicationAccess,
        and(
          eq(samlApplicationAccess.applicationId, samlApplications.id),
          eq(samlApplicationAccess.userId, userId)
        )
      )
      .where(eq(samlApplications.enabled, true)),
  ]);

  const base = samlBase(env);

  const apps: LaunchableApp[] = [];

  for (const client of clients) {
    const launchUrl = webOrigin(client.redirectUris);

    if (launchUrl) {
      apps.push({
        id: client.id,
        name: client.name,
        protocol: "oidc",
        launchUrl,
      });
    }
  }

  for (const application of applications) {
    const launchUrl =
      application.allowIdpInitiated && base
        ? new URL(`/saml/launch/${application.id}`, base).toString()
        : webOrigin([application.acsUrl]);

    if (launchUrl) {
      apps.push({
        id: application.id,
        name: application.name,
        protocol: "saml",
        launchUrl,
      });
    }
  }

  return apps.sort((a, b) => a.name.localeCompare(b.name));
}
