/** Administration → Webhooks on the HttpApi; the Hono routes' checks and sentences. */
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import { CoreApi } from "../../../shared/api/core-api";
import { apiFailure } from "../../../shared/api/failure";
import type { ApiFailure, ApiFailureCode } from "../../../shared/api/failure";
import type {
  WebhookChange,
  WebhookInput,
} from "../../../shared/api/groups/admin-webhooks";
import { createDb } from "../../db/client";
import type { Database } from "../../db/client";
import { webhookEndpoints } from "../../db/schema";
import type { AppEnv } from "../../env";
import { validationMessage } from "../../lib/validator";
import { webhookEndpointInputSchema } from "../../webhooks/schemas";
import type { WebhookEndpointInput } from "../../webhooks/schemas";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  listWebhookSettings,
  queueWebhookTest,
  rotateWebhookSecret,
  updateWebhookEndpoint,
  WebhookEndpointLimitError,
  WebhookResourceError,
} from "../../webhooks/service";
import { AdminAccessLive } from "../admin-access";
import { RejectDeploymentManagedLive } from "../deployment-managed";
import { plainJson as asJson, run, WorkerRequest } from "../request";

class Refusal {
  constructor(readonly failure: ApiFailure) {}
}

type Outcome<A> =
  | { readonly _tag: "value"; readonly value: A }
  | { readonly _tag: "refused"; readonly failure: ApiFailure };

function refuse(code: ApiFailureCode, message: string): never {
  throw new Refusal(apiFailure(code, message));
}

/** Runs a handler's body: refusals, and the service's own (the settings' `onError`), become the call's failure. */
const handle = <A>(body: (c: Context<AppEnv>, db: Database) => Promise<A>) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    const outcome = yield* run<Outcome<A>>(async () => {
      try {
        return { _tag: "value", value: await body(c, createDb(c.env.DB)) };
      } catch (error) {
        if (error instanceof Refusal) {
          return { _tag: "refused", failure: error.failure };
        }

        if (error instanceof WebhookEndpointLimitError) {
          return {
            _tag: "refused",
            failure: apiFailure("CONFLICT", error.message),
          };
        }

        if (error instanceof WebhookResourceError) {
          return {
            _tag: "refused",
            failure: apiFailure("FORBIDDEN", error.message),
          };
        }

        throw error;
      }
    });

    if (outcome._tag === "refused") return yield* Effect.fail(outcome.failure);

    return outcome.value;
  });

/**
 * The rules that need the installed modules: events this workspace sends,
 * and resources only with events about them. The zod schema the MCP tools
 * describe checks them, with its sentences.
 */
function checked(input: WebhookInput) {
  const result = webhookEndpointInputSchema.safeParse(input);

  if (!result.success) {
    refuse("BAD_REQUEST", validationMessage(result.error.issues));
  }

  return result.data;
}

/** A value as JSON carries it: Dates as ISO strings. */
function plainJson<T>(value: T) {
  // SAFETY: the endpoint's success schema describes the value's JSON form
  // (Dates as ISO strings), and HttpApi checks it when encoding the response.
  return asJson(value) as never;
}

function notFound(): never {
  return refuse("NOT_FOUND", "Webhook endpoint not found");
}

async function updateWebhook(
  c: Context<AppEnv>,
  db: Database,
  id: string,
  changes: WebhookChange
) {
  const [current] = await db
    .select({
      name: webhookEndpoints.name,
      url: webhookEndpoints.url,
      events: webhookEndpoints.events,
      resourceIds: webhookEndpoints.resourceIds,
      enabled: webhookEndpoints.enabled,
    })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, id))
    .limit(1);

  if (!current) notFound();

  // What it is for and its events are validated together on the current configuration.
  const next = checked({ ...current, ...changes });

  const webhook = await updateWebhookEndpoint(db, id, c.get("user").id, next, {
    // SAFETY: WebhookChange has WebhookEndpointInput's fields, each optional,
    // and `checked` just validated them over the current settings.
    changes: changes as Partial<WebhookEndpointInput>,
    previous: current,
  });

  if (!webhook) {
    refuse("CONFLICT", "The webhook changed. Reload it and try again.");
  }

  return { ok: true as const, webhook: plainJson(webhook) };
}

export const AdminWebhooksHandlers = HttpApiBuilder.group(
  CoreApi,
  "adminWebhooks",
  (handlers) =>
    handlers
      .handle("list", () =>
        handle(async (c, db) =>
          plainJson({
            ok: true as const,
            ...(await listWebhookSettings(db, c.get("user").id)),
          })
        )
      )
      .handle("create", ({ payload }) =>
        handle(async (c, db) => {
          const result = await createWebhookEndpoint(
            db,
            c.get("user").id,
            checked(payload satisfies WebhookInput)
          );

          return {
            ok: true as const,
            webhook: plainJson(result.webhook),
            signingSecret: result.signingSecret,
          };
        })
      )
      .handle("replace", ({ params, payload }) =>
        handle(async (c, db) => {
          const webhook = await updateWebhookEndpoint(
            db,
            params.id,
            c.get("user").id,
            checked(payload)
          );

          if (!webhook) notFound();

          return { ok: true as const, webhook: plainJson(webhook) };
        })
      )
      .handle("update", ({ params, payload }) =>
        handle((c, db) => updateWebhook(c, db, params.id, payload))
      )
      .handle("delete", ({ params }) =>
        handle(async (_c, db) => {
          if (!(await deleteWebhookEndpoint(db, params.id))) notFound();

          return { ok: true as const };
        })
      )
      .handle("rotateSecret", ({ params }) =>
        handle(async (c, db) => {
          const result = await rotateWebhookSecret(
            db,
            params.id,
            c.get("user").id
          );

          if (!result) notFound();

          return {
            ok: true as const,
            webhook: plainJson(result.webhook),
            signingSecret: result.signingSecret,
          };
        })
      )
      .handle("test", ({ params }) =>
        handle(async (c, db) => {
          const [endpoint] = await db
            .select({ id: webhookEndpoints.id })
            .from(webhookEndpoints)
            .where(eq(webhookEndpoints.id, params.id))
            .limit(1);

          if (!endpoint) notFound();
          await queueWebhookTest(c.env, endpoint.id);

          return { ok: true as const };
        })
      )
).pipe(Layer.provide([AdminAccessLive, RejectDeploymentManagedLive]));
