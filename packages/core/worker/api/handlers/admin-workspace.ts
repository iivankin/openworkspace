import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import {
  disconnectMcpClient,
  mcpClientsOverview,
  setMcpClientEnabled,
  setMcpRegistration,
} from "../../admin/mcp-client-routes";
import { availableUpdates } from "../../admin/update-routes";
import { mockDemoUpdates } from "../../auth/mock";
import { backupOverview, runBackupNow } from "../../backups/routes";
import { renameWorkspace } from "../../workspace-branding";
import { AdminAccessLive } from "../admin-access";
import { operation } from "./admin-people";

export const AdminWorkspaceHandlers = HttpApiBuilder.group(
  CoreApi,
  "adminWorkspace",
  (handlers) =>
    handlers
      .handle("renameWorkspace", ({ payload }) =>
        operation((c) => renameWorkspace(c, payload.name))
      )
      .handle("backups", () => operation(backupOverview))
      .handle("runBackup", () => operation(runBackupNow))
      // The demo's administrator sees a fixed snapshot; everyone else asks GitHub.
      .handle("updates", () =>
        operation((c) =>
          Promise.resolve(mockDemoUpdates(c) ?? availableUpdates())
        )
      )
      .handle("mcpClients", () => operation(mcpClientsOverview))
      .handle("setMcpRegistration", ({ payload }) =>
        operation((c) => setMcpRegistration(c, payload.allowed))
      )
      .handle("setMcpClientEnabled", ({ params, payload }) =>
        operation((c) => setMcpClientEnabled(c, params.id, payload.enabled))
      )
      .handle("disconnectMcpClient", ({ params }) =>
        operation((c) => disconnectMcpClient(c, params.id, params.userId))
      )
).pipe(Layer.provide(AdminAccessLive));
