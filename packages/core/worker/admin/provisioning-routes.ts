/** Provisioning (SCIM) status for the admin overview and the app pages; its endpoints are on the HttpApi (api/handlers/admin-apps.ts). */
import { count, eq, inArray } from "drizzle-orm";

import type { Database } from "../db/client";
import { scimConnections, scimResources } from "../db/schema";
import { scimApplicationEnabled } from "../scim/sync";

type AppKind = "oidc-clients" | "saml-applications";

function connectionColumn(kind: AppKind) {
  return kind === "oidc-clients"
    ? scimConnections.oidcClientId
    : scimConnections.samlApplicationId;
}

/** Each application's provisioning status for the admin overview, by `oidc:` or `saml:` id. */
export async function provisioningSummaries(
  db: Database,
  app?: { kind: AppKind; id: string }
) {
  const owner = app ? eq(connectionColumn(app.kind), app.id) : undefined;

  const [connections, counts] = await Promise.all([
    db
      .select({
        id: scimConnections.id,
        oidcClientId: scimConnections.oidcClientId,
        samlApplicationId: scimConnections.samlApplicationId,
        enabled: scimConnections.enabled,
        applicationEnabled: scimApplicationEnabled(db),
        baseUrl: scimConnections.baseUrl,
        lastSyncAt: scimConnections.lastSyncAt,
        lastSuccessAt: scimConnections.lastSuccessAt,
        lastError: scimConnections.lastError,
        syncRequestedAt: scimConnections.syncRequestedAt,
        leaseUntil: scimConnections.leaseUntil,
      })
      .from(scimConnections)
      .where(owner),
    db
      .select({
        connectionId: scimResources.connectionId,
        kind: scimResources.kind,
        active: scimResources.active,
        total: count(),
      })
      .from(scimResources)
      .where(
        owner &&
          inArray(
            scimResources.connectionId,
            db
              .select({ id: scimConnections.id })
              .from(scimConnections)
              .where(owner)
          )
      )
      .groupBy(
        scimResources.connectionId,
        scimResources.kind,
        scimResources.active
      ),
  ]);

  const summaries = new Map<string, ReturnType<typeof summary>>();

  function summary(connection: (typeof connections)[number]) {
    const own = counts.filter((row) => row.connectionId === connection.id);

    return {
      enabled: connection.enabled,
      paused: connection.enabled && !connection.applicationEnabled,
      baseUrl: connection.baseUrl,
      lastSyncAt: connection.lastSyncAt,
      lastSuccessAt: connection.lastSuccessAt,
      lastError: connection.lastError,
      syncing:
        connection.enabled &&
        connection.applicationEnabled &&
        Boolean(
          (connection.leaseUntil && connection.leaseUntil > new Date()) ||
          (connection.syncRequestedAt &&
            (!connection.lastError ||
              !connection.lastSyncAt ||
              connection.syncRequestedAt > connection.lastSyncAt))
        ),
      users: own.find((row) => row.kind === "user" && row.active)?.total ?? 0,
      deactivatedUsers:
        own.find((row) => row.kind === "user" && !row.active)?.total ?? 0,
      groups: own.find((row) => row.kind === "group")?.total ?? 0,
    };
  }

  for (const connection of connections) {
    const key = connection.oidcClientId
      ? `oidc:${connection.oidcClientId}`
      : `saml:${connection.samlApplicationId}`;

    summaries.set(key, summary(connection));
  }

  return summaries;
}
