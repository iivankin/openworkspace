import { demoUpdates } from "../../dev/seed/updates";
import type { AppEnv } from "../env";

/**
 * Mock sign-in and the seeded demo exist for local development only: the
 * ALLOW_MOCK_AUTH flag must be set and the request must be for localhost or
 * 127.0.0.1, so a deployment with the flag left on still refuses it.
 */
export function mockAuthAllowed(c: {
  env: AppEnv["Bindings"];
  req: { url: string };
}) {
  return (
    c.env.ALLOW_MOCK_AUTH === "true" &&
    ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname)
  );
}

/**
 * The demo's update notice (Administration's /updates): its administrator
 * sees a fixed snapshot, so the notice shows however far the packages are.
 * Null for anyone else.
 */
export function mockDemoUpdates(c: {
  env: AppEnv["Bindings"];
  req: { url: string };
  get: (key: "user") => { id: string };
}) {
  if (mockAuthAllowed(c) && c.get("user").id === "usr_demo_admin") {
    return { ok: true as const, checkFailed: false, ...demoUpdates };
  }

  return null;
}
