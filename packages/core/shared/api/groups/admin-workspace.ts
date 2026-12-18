import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { oidcClientRegistrations, WORKSPACE_SCOPE } from "../../oidc.ts";
import { workspaceName } from "../../workspace.ts";
import { AdminAccess } from "../admin.ts";
import { Authenticated, OAuthScope } from "../auth.ts";
import { ApiFailure } from "../failure.ts";
import { maxLength, rule, TrimmedString } from "../rules.ts";
import { ScopeInfo } from "./admin-people.ts";

/** Administration: branding name, backups, updates, MCP clients. */

const ok = { ok: Schema.Literal(true) } as const;
const Done = Schema.Struct(ok);
const workspace = { allOf: [WORKSPACE_SCOPE] } as const;

/** The workspace's name; empty clears it. */
export const WorkspaceNameInput = Schema.Struct({
  name: TrimmedString.check(
    maxLength(workspaceName.maxLength),
    rule((value: string) => /^[^\p{Cc}]*$/u.test(value), "must be plain text")
  ),
});

export const BackupRunStatus = Schema.Literals([
  "running",
  "completed",
  "partial",
  "failed",
]);

export const BackupStatus = Schema.Struct({
  ...ok,
  enabled: Schema.Boolean,
  keepDays: Schema.NullOr(Schema.Number),
  keepWeeks: Schema.NullOr(Schema.Number),
  latest: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      /** Epoch milliseconds. */
      startedAt: Schema.Number,
      finishedAt: Schema.NullOr(Schema.Number),
      module: Schema.NullOr(Schema.String),
      itemCount: Schema.Number,
      newObjectCount: Schema.Number,
      newObjectBytes: Schema.Number,
      errors: Schema.Array(Schema.String),
    })
  ),
});

export type BackupStatus = typeof BackupStatus.Type;

export const Release = Schema.Struct({
  version: Schema.String,
  date: Schema.String,
  notes: Schema.String,
});

export type Release = typeof Release.Type;

export const Updates = Schema.Struct({
  ...ok,
  /** No newer release is known only because GitHub couldn't be asked. */
  checkFailed: Schema.Boolean,
  current: Schema.String,
  latest: Schema.String,
  releases: Schema.Array(Release),
});

export type Updates = typeof Updates.Type;

export const McpConnection = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  grantedAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
  scopes: Schema.Array(ScopeInfo),
});

export type McpConnection = typeof McpConnection.Type;

export const McpClient = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  registration: Schema.Literals(oidcClientRegistrations),
  enabled: Schema.Boolean,
  lastUsedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  host: Schema.NullOr(Schema.String),
  connections: Schema.Array(McpConnection),
});

export type McpClient = typeof McpClient.Type;

export const McpClients = Schema.Struct({
  ...ok,
  allowSelfRegistration: Schema.Boolean,
  clients: Schema.Array(McpClient),
});

export type McpClients = typeof McpClients.Type;

export class AdminWorkspaceGroup extends HttpApiGroup.make("adminWorkspace")
  .add(
    HttpApiEndpoint.put("renameWorkspace", "/api/admin/branding/name", {
      payload: WorkspaceNameInput,
      success: Schema.Struct({ ...ok, name: Schema.NullOr(Schema.String) }),
      error: ApiFailure,
    }).annotate(OAuthScope, workspace),
    HttpApiEndpoint.get("backups", "/api/admin/backups", {
      success: BackupStatus,
      error: ApiFailure,
    }).annotate(OAuthScope, workspace),
    HttpApiEndpoint.post("runBackup", "/api/admin/backups/run", {
      success: Schema.Struct({ ...ok, id: Schema.String }).pipe(
        HttpApiSchema.status(202)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, workspace),
    // The Hono route declared no scope: apps may not check for releases.
    HttpApiEndpoint.get("updates", "/api/admin/updates", {
      success: Updates,
      error: ApiFailure,
    }),
    HttpApiEndpoint.get("mcpClients", "/api/admin/mcp-clients", {
      success: McpClients,
      error: ApiFailure,
    }).annotate(OAuthScope, workspace),
    HttpApiEndpoint.put(
      "setMcpRegistration",
      "/api/admin/mcp-clients/registration",
      {
        payload: Schema.Struct({ allowed: Schema.Boolean }),
        success: Done,
        error: ApiFailure,
      }
    ).annotate(OAuthScope, workspace),
    HttpApiEndpoint.patch("setMcpClientEnabled", "/api/admin/mcp-clients/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ enabled: Schema.Boolean }),
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, workspace),
    HttpApiEndpoint.delete(
      "disconnectMcpClient",
      "/api/admin/mcp-clients/:id/connections/:userId",
      {
        params: { id: Schema.String, userId: Schema.String },
        success: Done,
        error: ApiFailure,
      }
    ).annotate(OAuthScope, workspace)
  )
  .middleware(AdminAccess)
  .middleware(Authenticated) {}
