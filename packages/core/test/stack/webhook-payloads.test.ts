import { beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { z } from "zod";

import { required } from "../../shared/invariant.ts";
import { useFreshWorkspace, worker } from "../../testing/client.ts";
import { internet } from "../../testing/internet.ts";
import { poll } from "../../testing/poll.ts";

/**
 * Core's webhook payloads as docs/webhooks.md documents them: the envelope,
 * `user.*` and `webhook.test`. Each is a public contract, so the whole shape
 * is checked, not a few fields.
 */

useFreshWorkspace();

const origin = "http://example.test";
const HOOK_URL = "https://hooks.example.test/core-payloads";
let adminCookie = "";

const received: unknown[] = [];

function call(path: string, init: { method?: string; json?: unknown } = {}) {
  const headers = new Headers({ cookie: adminCookie, origin });

  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
  }

  return worker.fetch(
    new Request(`${origin}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    })
  );
}

const envelope = z.object({ type: z.string() }).loose();

/** Waits for the first delivery of `type` (the webhooks queue runs on its own). */
async function delivery(type: string) {
  const found = await poll(
    () => received.find((body) => envelope.safeParse(body).data?.type === type),
    Boolean
  );

  return required(found, `a ${type} delivery`);
}

const isoDate = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u);

beforeAll(async () => {
  const bootstrap = await worker.fetch(
    new Request(`${origin}/api/auth/mock/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Admin", email: "admin@example.test" }),
    })
  );

  expect(bootstrap.status).toBe(200);
  adminCookie = required(
    bootstrap.headers.get("set-cookie")?.split(";", 1)[0],
    "bootstrapping signs in"
  );
});

describe("core webhook payloads", () => {
  let webhookId = "";

  // The fake internet forgets its handlers after every test.
  beforeEach(() => {
    internet.handle(async (request) => {
      if (request.url !== HOOK_URL) return undefined;
      received.push(await request.json());

      return new Response(null, { status: 204 });
    });
  });

  it("sends user.updated with the documented envelope and person", async () => {
    const hook = await call("/api/admin/webhooks", {
      method: "POST",
      json: {
        name: "People",
        url: HOOK_URL,
        events: ["user.updated"],
        enabled: true,
      },
    });

    expect(hook.status).toBe(201);
    webhookId = z
      .object({ webhook: z.object({ id: z.string() }).loose() })
      .loose()
      .parse(await hook.json()).webhook.id;

    const invited = await call("/api/admin/invitations", {
      method: "POST",
      json: { name: "Grace", email: "grace@example.test" },
    });

    const { userId } = z
      .object({ accessLink: z.object({ userId: z.string() }).loose() })
      .parse(await invited.json()).accessLink;

    const renamed = await call(`/api/admin/users/${userId}`, {
      method: "PATCH",
      json: { name: "Grace Hopper" },
    });

    expect(renamed.status).toBe(200);
    await renamed.body?.cancel();

    expect(await delivery("user.updated")).toEqual({
      id: expect.stringMatching(/^evt_/u),
      type: "user.updated",
      createdAt: isoDate,
      data: {
        user: {
          id: userId,
          name: "Grace Hopper",
          email: "grace@example.test",
          role: "member",
          status: "invited",
          createdAt: isoDate,
          updatedAt: isoDate,
        },
      },
    });
  });

  it("sends webhook.test with a message and the time it was sent", async () => {
    const test = await call(`/api/admin/webhooks/${webhookId}/test`, {
      method: "POST",
    });

    expect(test.status).toBe(202);
    await test.body?.cancel();

    expect(await delivery("webhook.test")).toEqual({
      id: expect.stringMatching(/^evt_/u),
      type: "webhook.test",
      createdAt: isoDate,
      data: { message: "OpenWorkspace webhook test", sentAt: isoDate },
    });
  });
});
