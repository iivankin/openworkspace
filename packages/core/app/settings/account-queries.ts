import { CoreApi } from "@open-workspace/core/shared/api";
import { Query, UiHttpApi } from "effect/ui";

import { CoreClient } from "../services/core-client.ts";

/** The signed-in person's sessions; revoking one invalidates it. */
export const SessionsTag = Query.Tag("settings/sessions");

/** Apps the person approved; disconnecting one invalidates it. */
export const ConnectedAppsTag = Query.Tag("settings/connected-apps");

/** GET /api/auth/sessions: where the person is signed in. */
export class GetSessions extends UiHttpApi.QueryService<GetSessions>()(
  "settings/GetSessions",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "sessions",
    staleTime: "30 seconds",
    tags: [SessionsTag],
  }
) {}

/** GET /api/auth/connected-apps: apps the person approved, and what each may do. */
export class GetConnectedApps extends UiHttpApi.QueryService<GetConnectedApps>()(
  "settings/GetConnectedApps",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "connectedApps",
    staleTime: "30 seconds",
    tags: [ConnectedAppsTag],
  }
) {}

/** The person's app passwords; making or revoking one invalidates it. */
export const AppPasswordsTag = Query.Tag("settings/app-passwords");

/** GET /api/auth/app-passwords: the person's app passwords, and what they may be made for. */
export class GetAppPasswords extends UiHttpApi.QueryService<GetAppPasswords>()(
  "settings/GetAppPasswords",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "appPasswords",
    staleTime: "30 seconds",
    tags: [AppPasswordsTag],
  }
) {}

/** GET /api/push/config: whether the server can send Web Push, and its VAPID key. */
export class GetPushConfig extends UiHttpApi.QueryService<GetPushConfig>()(
  "settings/GetPushConfig",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "pushConfig",
    staleTime: "1 minute",
  }
) {}
