import { and, desc, eq, ne } from "drizzle-orm";
import type { Context } from "hono";

import { createDb } from "../db/client";
import type { Database } from "../db/client";
import { oidcClients, oidcGrants, users } from "../db/schema";
import type { AppEnv } from "../env";
import {
  disconnectFromClient,
  setClientEnabled,
} from "../oidc/backchannel-logout";
import {
  clientHost,
  lastAppUse,
  selfRegistrationAllowed,
  setSelfRegistrationAllowed,
} from "../oidc/mcp-clients";
import { scopeInfo } from "../oidc/scopes";
import { refused } from "./refusal";

async function selfRegisteredClient(db: Database, clientId: string) {
  const [client] = await db
    .select({
      id: oidcClients.id,
      enabled: oidcClients.enabled,
      allowedScopes: oidcClients.allowedScopes,
      backchannelLogoutUri: oidcClients.backchannelLogoutUri,
    })
    .from(oidcClients)
    .where(
      and(eq(oidcClients.id, clientId), ne(oidcClients.registration, "admin"))
    )
    .limit(1);

  return client ?? null;
}

/**
 * Apps that registered themselves (MCP clients, by RFC 7591 or a metadata
 * document), across the workspace: who connected them, and the means to
 * turn one off for everyone or cut one person's connection. Administrators
 * only (the section is not delegated); an app's token needs admin.workspace.
 * GET /api/admin/mcp-clients
 */
export async function mcpClientsOverview(c: Context<AppEnv>) {
  const db = createDb(c.env.DB);

  const [clients, grants, lastUse, allowSelfRegistration] = await Promise.all([
    db
      .select({
        id: oidcClients.id,
        name: oidcClients.name,
        registration: oidcClients.registration,
        redirectUris: oidcClients.redirectUris,
        enabled: oidcClients.enabled,
        lastUsedAt: oidcClients.lastUsedAt,
        createdAt: oidcClients.createdAt,
      })
      .from(oidcClients)
      .where(ne(oidcClients.registration, "admin"))
      .orderBy(desc(oidcClients.createdAt)),
    db
      .select({
        clientId: oidcGrants.clientId,
        userId: oidcGrants.userId,
        name: users.name,
        scopes: oidcGrants.scopes,
        grantedAt: oidcGrants.grantedAt,
      })
      .from(oidcGrants)
      .innerJoin(users, eq(users.id, oidcGrants.userId))
      .innerJoin(oidcClients, eq(oidcClients.id, oidcGrants.clientId))
      .where(ne(oidcClients.registration, "admin"))
      .orderBy(desc(oidcGrants.grantedAt)),
    lastAppUse(db),
    selfRegistrationAllowed(db),
  ]);

  return {
    ok: true as const,
    allowSelfRegistration,
    clients: clients.map(({ redirectUris, ...client }) => ({
      ...client,
      host: clientHost({ ...client, redirectUris }),
      connections: grants
        .filter((grant) => grant.clientId === client.id)
        .map((grant) => ({
          userId: grant.userId,
          name: grant.name,
          grantedAt: grant.grantedAt,
          lastUsedAt: lastUse(client.id, grant.userId),
          scopes: scopeInfo(grant.scopes),
        })),
    })),
  };
}

/** PUT /api/admin/mcp-clients/registration */
export async function setMcpRegistration(c: Context<AppEnv>, allowed: boolean) {
  await setSelfRegistrationAllowed(createDb(c.env.DB), allowed);

  return { ok: true as const };
}

/** PATCH /api/admin/mcp-clients/:id: turns an app off for everyone (its tokens and consents go) or on. */
export async function setMcpClientEnabled(
  c: Context<AppEnv>,
  clientId: string,
  enabled: boolean
) {
  const db = createDb(c.env.DB);
  const client = await selfRegisteredClient(db, clientId);

  if (!client) return refused("NOT_FOUND", "App not found");
  await setClientEnabled(c.env, db, client, enabled, c.get("user").id);

  return { ok: true as const };
}

/** DELETE /api/admin/mcp-clients/:id/connections/:userId: cuts one person's connection; they can connect again. */
export async function disconnectMcpClient(
  c: Context<AppEnv>,
  clientId: string,
  userId: string
) {
  const db = createDb(c.env.DB);

  if (!(await selfRegisteredClient(db, clientId))) {
    return refused("NOT_FOUND", "App not found");
  }

  await disconnectFromClient(c.env, db, {
    clientId,
    userId,
    actorUserId: c.get("user").id,
  });

  return { ok: true as const };
}
