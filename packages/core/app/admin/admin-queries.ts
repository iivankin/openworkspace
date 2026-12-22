import { CoreApi } from "@open-workspace/core/shared/api";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Query, UiHttpApi } from "effect/ui";

import { CoreClient } from "../services/core-client.ts";

/** Everything GET /api/admin/state reads: people, teams, apps. Writes to them invalidate it. */
export const AdminStateTag = Query.Tag("admin/state");

/** A person's sessions; signing one out invalidates it. */
export const PersonSessionsTag = Query.Tag("admin/person-sessions");

export const PersonAppPasswordsTag = Query.Tag("admin/person-app-passwords");

/** Apps that registered themselves, and who connected them. */
export const McpClientsTag = Query.Tag("admin/mcp-clients");

export const BackupsTag = Query.Tag("admin/backups");

/** GET /api/admin/state: the directory, filtered to what the signed-in person may manage. */
export class GetAdminState extends UiHttpApi.QueryService<GetAdminState>()(
  "admin/GetAdminState",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "state",
    staleTime: "30 seconds",
    tags: [AdminStateTag],
  }
) {}

/** GET /api/admin/updates: releases newer than this one. The Worker asks GitHub; polled every 6 hours. */
export class GetUpdates extends UiHttpApi.QueryService<GetUpdates>()(
  "admin/GetUpdates",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "updates",
    staleTime: "6 hours",
    refetchInterval: "6 hours",
  }
) {}

/** GET /api/admin/users/:userId/sessions */
export class GetPersonSessions extends UiHttpApi.QueryService<GetPersonSessions>()(
  "admin/GetPersonSessions",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "userSessions",
    staleTime: "30 seconds",
    tags: [PersonSessionsTag],
  }
) {}

/** GET /api/admin/users/:userId/app-passwords */
export class GetPersonAppPasswords extends UiHttpApi.QueryService<GetPersonAppPasswords>()(
  "admin/GetPersonAppPasswords",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "userAppPasswords",
    staleTime: "30 seconds",
    tags: [PersonAppPasswordsTag],
  }
) {}

/** GET /api/admin/mcp-clients */
export class GetMcpClients extends UiHttpApi.QueryService<GetMcpClients>()(
  "admin/GetMcpClients",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "mcpClients",
    staleTime: "30 seconds",
    tags: [McpClientsTag],
  }
) {}

/** GET /api/admin/backups. While a backup runs, it's asked again every few seconds to show it moving. */
export class GetBackups extends UiHttpApi.QueryService<GetBackups>()(
  "admin/GetBackups",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "backups",
    staleTime: "30 seconds",
    refetchInterval: (result) =>
      AsyncResult.isSuccess(result) && result.value.latest?.status === "running"
        ? "5 seconds"
        : undefined,
    tags: [BackupsTag],
  }
) {}

const DISMISSED_KEY = "openworkspace-dismissed-update";

/** The version whose update notice an administrator dismissed on this browser, or null. */
export class GetDismissedUpdate extends Query.Service<GetDismissedUpdate>()(
  "admin/GetDismissedUpdate",
  {
    args: {},
    success: Schema.NullOr(Schema.String),
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      try {
        return localStorage.getItem(DISMISSED_KEY);
      } catch {
        return null;
      }
    })
  );
}

/** Hides the notice for `version` until a newer one is out. Without storage it comes back next visit. */
export class DismissUpdate extends Command.Service<DismissUpdate>()(
  "admin/DismissUpdate",
  {
    args: { version: Schema.String },
    invalidates: () => [GetDismissedUpdate],
    writes: (_, { version }) => [GetDismissedUpdate.set({}, version)],
  }
) {
  static readonly layer = this.toLayer(({ version }) =>
    Effect.sync(() => {
      try {
        localStorage.setItem(DISMISSED_KEY, version);
      } catch {
        // The notice comes back on the next visit.
      }
    })
  );
}
