import { Hono } from "hono";
import type { Context } from "hono";

import type { AppEnv } from "../env";
import {
  clientAddress,
  overRateLimit,
  rateLimitedResponse,
} from "../lib/rate-limit";
import type { RateLimitBinding } from "../lib/rate-limit";
import { deleteAvatar, uploadAvatar } from "./avatar";
import { refreshDeviceSession, registerDeviceSession } from "./dbsc";
import { requireSessionAuth } from "./middleware";
import { signInError } from "./sign-in";

/**
 * Per-address throttles for the ceremonies that guess at nothing but cost
 * work: sign-in, first-administrator setup, and invitation and recovery
 * links (looking one up, and redeeming it).
 */
const authLimits = {
  "passkey-login": ["RATE_LIMIT_30", "Too many authentication attempts"],
  bootstrap: ["RATE_LIMIT_10", "Too many setup attempts"],
  "access-link": ["RATE_LIMIT_30", "Too many attempts with this link"],
} as const satisfies Record<string, readonly [RateLimitBinding, string]>;

export async function rateLimitAuth(
  c: Context<AppEnv>,
  action: keyof typeof authLimits = "passkey-login"
) {
  const [binding, message] = authLimits[action];

  if (!(await overRateLimit(c, binding, action, clientAddress(c.req.raw)))) {
    return null;
  }

  return rateLimitedResponse(c, message);
}

export const authRoutes = new Hono<AppEnv>()
  // Device-bound sessions (dbsc.ts): the browser binds and renews them itself.
  .post("/session/register", (c) => registerDeviceSession(c))
  .post("/session/refresh", (c) => refreshDeviceSession(c))
  .post("/avatar", requireSessionAuth, (c) => uploadAvatar(c))
  .delete("/avatar", requireSessionAuth, (c) => deleteAvatar(c))
  .onError(signInError);
