import { Effect, Schema, SchemaTransformation } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { isUrl } from "../../sso-checks.ts";
import { webhookDeliveryStatuses } from "../../webhooks.ts";
import { AdminAccess } from "../admin.ts";
import { Authenticated, OAuthScope } from "../auth.ts";
import {
  DeploymentManaged,
  RejectDeploymentManaged,
} from "../deployment-managed.ts";
import { ApiFailure } from "../failure.ts";
import {
  maxItems,
  maxLength,
  minLength,
  rule,
  TrimmedString,
} from "../rules.ts";

/**
 * Administration → Webhooks. Field rules and sentences are the zod schema's
 * (worker/webhooks/schemas.ts); which events this workspace sends and which
 * resources they're about depend on the installed modules, so the server
 * checks those.
 */

const ok = { ok: Schema.Literal(true) } as const;
const Done = Schema.Struct(ok);
const Iso = Schema.String;

const httpsOnly = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

export const noCredentials = (value: string) => {
  try {
    const url = new URL(value);

    return !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
};

/** An HTTPS address without credentials or a fragment, normalized as `URL` prints it. */
export const WebhookUrl = Schema.String.check(
  rule<string>(isUrl, "Invalid URL"),
  maxLength(2048),
  rule<string>(httpsOnly, "Webhook URL must use HTTPS"),
  rule<string>(
    noCredentials,
    "Webhook URL cannot contain credentials or a fragment"
  )
).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (value: string) => new URL(value).toString(),
      encode: (value: string) => value,
    })
  )
);

export const WebhookName = TrimmedString.check(minLength(2), maxLength(80));

export const WebhookEvents = Schema.Array(Schema.String).check(
  rule<readonly string[]>(
    (events) => events.length >= 1,
    "Choose at least one event"
  ),
  rule<readonly string[]>(
    (events) => new Set(events).size === events.length,
    "Events must be unique"
  )
);

/**
 * The resources (e.g. mailboxes) its events about them are delivered for:
 * required with such events, and only ones the person saving the endpoint
 * can open (administrators: any).
 */
export const WebhookResourceIds = Schema.Array(
  Schema.String.check(minLength(1))
).check(
  maxItems(100),
  rule<readonly string[]>(
    (ids) => new Set(ids).size === ids.length,
    "Choose each one once"
  )
);

export const WebhookInput = Schema.Struct({
  name: WebhookName,
  url: WebhookUrl,
  events: WebhookEvents,
  resourceIds: WebhookResourceIds.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  enabled: Schema.Boolean,
});

export type WebhookInput = typeof WebhookInput.Type;

/** Some of an endpoint's settings; the rest stay as they are. */
export const WebhookChange = Schema.Struct({
  name: Schema.optionalKey(WebhookName),
  url: Schema.optionalKey(WebhookUrl),
  events: Schema.optionalKey(WebhookEvents),
  resourceIds: Schema.optionalKey(WebhookResourceIds),
  enabled: Schema.optionalKey(Schema.Boolean),
}).check(
  rule<object>(
    (changes) => Object.keys(changes).length > 0,
    "Choose a setting to update"
  )
);

export type WebhookChange = typeof WebhookChange.Type;

export const Webhook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  events: Schema.Array(Schema.String),
  resourceIds: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  managedBy: Schema.NullOr(Schema.Literal("deployment")),
  createdByUserId: Schema.String,
  createdAt: Iso,
  updatedAt: Iso,
});

export type Webhook = typeof Webhook.Type;

export const WebhookListing = Schema.Struct({
  ...Webhook.fields,
  /** Who last saved it; its resources' events follow their access. */
  savedBy: Schema.NullOr(Schema.String),
  resources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      /** Null once it is gone, or no longer something events are about. */
      label: Schema.NullOr(Schema.String),
      kind: Schema.NullOr(Schema.String),
      available: Schema.Boolean,
    })
  ),
});

export type WebhookListing = typeof WebhookListing.Type;

export const WebhookDelivery = Schema.Struct({
  id: Schema.String,
  webhookId: Schema.String,
  eventId: Schema.String,
  eventType: Schema.String,
  status: Schema.Literals(webhookDeliveryStatuses),
  attempts: Schema.Number,
  responseStatus: Schema.NullOr(Schema.Number),
  responseBody: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  lastAttemptAt: Schema.NullOr(Iso),
  deliveredAt: Schema.NullOr(Iso),
  createdAt: Iso,
});

export type WebhookDelivery = typeof WebhookDelivery.Type;

/** What the viewer may choose for events about each kind of resource. */
export const WebhookResourceChoices = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      description: Schema.optionalKey(Schema.String),
    })
  ),
});

export type WebhookResourceChoices = typeof WebhookResourceChoices.Type;

export const WebhookSettings = Schema.Struct({
  ...ok,
  webhooks: Schema.Array(WebhookListing),
  deliveries: Schema.Array(WebhookDelivery),
  resources: Schema.Array(WebhookResourceChoices),
});

export type WebhookSettings = typeof WebhookSettings.Type;

/** A new signing secret, shown this once. */
const WithSecret = Schema.Struct({
  ...ok,
  webhook: Webhook,
  signingSecret: Schema.String,
});

const id = { id: Schema.String };

export class AdminWebhooksGroup extends HttpApiGroup.make("adminWebhooks")
  .add(
    HttpApiEndpoint.get("list", "/api/admin/webhooks", {
      success: WebhookSettings,
      error: ApiFailure,
    }),
    HttpApiEndpoint.post("create", "/api/admin/webhooks", {
      payload: WebhookInput,
      success: WithSecret.pipe(HttpApiSchema.status(201)),
      error: ApiFailure,
    }),
    HttpApiEndpoint.put("replace", "/api/admin/webhooks/:id", {
      params: id,
      payload: WebhookInput,
      success: Schema.Struct({ ...ok, webhook: Webhook }),
      error: ApiFailure,
    }).annotate(DeploymentManaged, "webhook"),
    HttpApiEndpoint.patch("update", "/api/admin/webhooks/:id", {
      params: id,
      payload: WebhookChange,
      success: Schema.Struct({ ...ok, webhook: Webhook }),
      error: ApiFailure,
    }).annotate(DeploymentManaged, "webhook"),
    HttpApiEndpoint.delete("delete", "/api/admin/webhooks/:id", {
      params: id,
      success: Done,
      error: ApiFailure,
    }).annotate(DeploymentManaged, "webhook"),
    HttpApiEndpoint.post(
      "rotateSecret",
      "/api/admin/webhooks/:id/rotate-secret",
      {
        params: id,
        success: WithSecret,
        error: ApiFailure,
      }
    ).annotate(DeploymentManaged, "webhook"),
    // The Hono router left sending a test to a declared endpoint allowed.
    HttpApiEndpoint.post("test", "/api/admin/webhooks/:id/test", {
      params: id,
      success: Done.pipe(HttpApiSchema.status(202)),
      error: ApiFailure,
    })
  )
  .annotateEndpoints(OAuthScope, { allOf: ["admin.webhooks"] })
  .middleware(RejectDeploymentManaged)
  .middleware(AdminAccess)
  .middleware(Authenticated) {}
