import { CoreApi } from "@open-workspace/core/shared/api";
import { Query, UiHttpApi } from "effect/ui";

import { CoreClient } from "../../services/core-client.ts";

/** Every webhook read; each write invalidates it. */
export const WebhooksTag = Query.Tag("admin/webhooks");

const common = {
  api: CoreApi,
  client: CoreClient,
  group: "adminWebhooks",
} as const;

const changesWebhooks = () => [WebhooksTag];

/** GET /api/admin/webhooks: endpoints, recent deliveries, and what the viewer may choose for events about resources. */
export class GetWebhooks extends UiHttpApi.QueryService<GetWebhooks>()(
  "admin/GetWebhooks",
  {
    ...common,
    endpoint: "list",
    staleTime: "15 seconds",
    tags: [WebhooksTag],
  }
) {}

export class CreateWebhook extends UiHttpApi.CommandService<CreateWebhook>()(
  "admin/CreateWebhook",
  {
    ...common,
    endpoint: "create",
    invalidates: changesWebhooks,
  }
) {}

export class UpdateWebhook extends UiHttpApi.CommandService<UpdateWebhook>()(
  "admin/UpdateWebhook",
  {
    ...common,
    endpoint: "update",
    invalidates: changesWebhooks,
  }
) {}

export class DeleteWebhook extends UiHttpApi.CommandService<DeleteWebhook>()(
  "admin/DeleteWebhook",
  {
    ...common,
    endpoint: "delete",
    invalidates: changesWebhooks,
  }
) {}

export class RotateWebhookSecret extends UiHttpApi.CommandService<RotateWebhookSecret>()(
  "admin/RotateWebhookSecret",
  { ...common, endpoint: "rotateSecret", invalidates: changesWebhooks }
) {}

export class TestWebhook extends UiHttpApi.CommandService<TestWebhook>()(
  "admin/TestWebhook",
  {
    ...common,
    endpoint: "test",
    invalidates: changesWebhooks,
  }
) {}
