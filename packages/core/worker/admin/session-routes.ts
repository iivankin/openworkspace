/** A person's sessions and app passwords, from Administration: the lists, and signing one out. */
import { eq } from "drizzle-orm";
import type { Context } from "hono";

import {
  AppPasswordError,
  listAppPasswords,
  revokeAppPassword,
} from "../auth/app-passwords";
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

/** GET /api/admin/users/:userId/app-passwords */
export async function personAppPasswords(c: Context<AppEnv>, userId: string) {
  const db = createDb(c.env.DB);

  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) return refused("NOT_FOUND", "User not found");

  return { ok: true as const, passwords: await listAppPasswords(db, userId) };
}

/** DELETE /api/admin/users/:userId/app-passwords/:id: the app is signed out at its next request. */
export async function revokePersonAppPassword(
  c: Context<AppEnv>,
  userId: string,
  id: string
) {
  try {
    await revokeAppPassword(createDb(c.env.DB), userId, id);
  } catch (error) {
    if (error instanceof AppPasswordError) {
      return refused(error.code, error.message);
    }

    throw error;
  }

  return { ok: true as const };
}
