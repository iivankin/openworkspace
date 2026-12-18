/** A person's sessions, from Administration: the list, and signing one out. */
import { eq } from "drizzle-orm";
import type { Context } from "hono";

import { clearAuthCookies } from "../auth/session";
import { revokeUserSession, sessionsForUser } from "../auth/session-records";
import { createDb } from "../db/client";
import { users } from "../db/schema";
import type { AppEnv } from "../env";
import { refused } from "./refusal";

/** GET /api/admin/users/:userId/sessions */
export async function personSessions(c: Context<AppEnv>, userId: string) {
  const db = createDb(c.env.DB);

  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) return refused("NOT_FOUND", "User not found");

  const sessions = await sessionsForUser(db, userId, c.get("sessionId"));

  return { ok: true as const, sessions };
}

/** DELETE /api/admin/users/:userId/sessions/:sessionId */
export async function revokePersonSession(
  c: Context<AppEnv>,
  userId: string,
  sessionId: string
) {
  const revoked = await revokeUserSession(
    createDb(c.env.DB),
    userId,
    sessionId
  );

  if (!revoked) return refused("NOT_FOUND", "Session not found");

  const current = sessionId === c.get("sessionId");

  if (current) clearAuthCookies(c);

  return { ok: true as const, revokedSessionId: sessionId, current };
}
