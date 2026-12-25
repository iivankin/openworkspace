import { waitUntil } from "cloudflare:workers";
import { and, asc, eq, isNull, lt, or } from "drizzle-orm";

import type { Database } from "../db/client";
import { appPasswords, users } from "../db/schema";
import { hashToken } from "../lib/crypto";
import { createId } from "../lib/ids";
import { workspaceProtectedResources } from "../modules";

/** How many a person may keep: one per app and device is plenty. */
export const MAX_APP_PASSWORDS = 25;

export const MAX_APP_PASSWORD_NAME = 60;

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

const GROUPS = 4;

const GROUP_LENGTH = 4;

/** How often a password's "last used" is written, at most. */
const LAST_USED_STEP = 60 * 60 * 1000;

/**
 * A new password: four groups of four lowercase letters (about 75 bits),
 * easy to type on a phone, too many to guess. Letters come by rejection
 * sampling, so each is equally likely.
 */
export function newAppPassword() {
  const letters: string[] = [];
  const limit = 256 - (256 % LETTERS.length);

  while (letters.length < GROUPS * GROUP_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && letters.length < GROUPS * GROUP_LENGTH) {
        letters.push(LETTERS.charAt(byte % LETTERS.length));
      }
    }
  }

  return Array.from({ length: GROUPS }, (_, group) =>
    letters.slice(group * GROUP_LENGTH, (group + 1) * GROUP_LENGTH).join("")
  ).join("-");
}

/** The password as typed, without dashes, spaces or capitals; null when it can't be one. */
function normalized(password: string) {
  const letters = password.toLowerCase().replaceAll(/[\s-]/gu, "");

  return new RegExp(`^[a-z]{${GROUPS * GROUP_LENGTH}}$`, "u").test(letters)
    ? letters
    : null;
}

const hashOf = (letters: string) => hashToken(`app-password:${letters}`);

/** The user name and password of a Basic `Authorization` header (RFC 7617). */
export function basicCredentials(request: Request) {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/iu.exec(
    request.headers.get("authorization") ?? ""
  );

  if (!match?.[1]) return null;
  let decoded: string;

  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.fromBase64(match[1])
    );
  } catch {
    return null;
  }

  const colon = decoded.indexOf(":");

  if (colon === -1) return null;

  return { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

/**
 * Who a Basic `Authorization` signs in at the protected resource at `path`:
 * an active person's address and one of their app passwords made for it;
 * null otherwise. Its use is noted (at most hourly) for Settings.
 */
export async function appPasswordIdentity(
  db: Database,
  request: Request,
  path: string
) {
  const credentials = basicCredentials(request);
  const letters = credentials ? normalized(credentials.password) : null;

  if (!credentials || letters === null) return null;

  const [found] = await db
    .select({
      id: appPasswords.id,
      resources: appPasswords.resources,
      lastUsedAt: appPasswords.lastUsedAt,
      user: {
        id: users.id,
        name: users.name,
        avatarId: users.avatarId,
        role: users.role,
        status: users.status,
        permissions: users.permissions,
      },
    })
    .from(appPasswords)
    .innerJoin(users, eq(appPasswords.userId, users.id))
    .where(
      and(
        eq(appPasswords.passwordHash, await hashOf(letters)),
        eq(users.status, "active")
      )
    )
    .limit(1);

  // The password names the person by itself. The user name isn't compared:
  // an administrator may have changed their address since the app was set up.
  if (!found?.resources.includes(path)) return null;

  const now = new Date();

  if (
    found.lastUsedAt === null ||
    now.getTime() - found.lastUsedAt.getTime() > LAST_USED_STEP
  ) {
    waitUntil(
      db
        .update(appPasswords)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(appPasswords.id, found.id),
            or(
              isNull(appPasswords.lastUsedAt),
              lt(
                appPasswords.lastUsedAt,
                new Date(now.getTime() - LAST_USED_STEP)
              )
            )
          )
        )
        .then(() => undefined)
    );
  }

  return { appPasswordId: found.id, user: found.user };
}

/** Whose password this is, while no app has signed in with it yet; null otherwise. */
export async function unusedAppPassword(db: Database, password: string) {
  const letters = normalized(password);

  if (letters === null) return null;

  const [found] = await db
    .select({ id: users.id, email: users.email })
    .from(appPasswords)
    .innerJoin(users, eq(appPasswords.userId, users.id))
    .where(
      and(
        eq(appPasswords.passwordHash, await hashOf(letters)),
        isNull(appPasswords.lastUsedAt),
        eq(users.status, "active")
      )
    )
    .limit(1);

  return found ?? null;
}

/** The protected resources an app password may be made for, as Settings offers them. */
export function appPasswordResources() {
  return workspaceProtectedResources()
    .filter((resource) => resource.appPasswords)
    .map(({ path, name }) => ({ path, name }));
}

/** The person's app passwords, oldest first, with the resources each reaches by name. */
export async function listAppPasswords(db: Database, userId: string) {
  const rows = await db
    .select({
      id: appPasswords.id,
      name: appPasswords.name,
      resources: appPasswords.resources,
      createdAt: appPasswords.createdAt,
      lastUsedAt: appPasswords.lastUsedAt,
    })
    .from(appPasswords)
    .where(eq(appPasswords.userId, userId))
    .orderBy(asc(appPasswords.createdAt), asc(appPasswords.id));

  const offered = appPasswordResources();

  return rows.map((row) => ({
    ...row,
    // A resource whose module was removed reaches nothing and isn't listed.
    resources: offered.filter((resource) =>
      row.resources.includes(resource.path)
    ),
  }));
}

export class AppPasswordError extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "NOT_FOUND",
    message: string
  ) {
    super(message);
  }
}

/** Makes an app password for some of the offered resources; the password, shown once. */
export async function createAppPassword(
  db: Database,
  userId: string,
  input: { name: string; resources: readonly string[] }
) {
  const name = input.name.trim();
  const resources = [...new Set(input.resources)];

  const offered = new Set(
    appPasswordResources().map((resource) => resource.path)
  );

  if (name === "") throw new AppPasswordError("BAD_REQUEST", "Name the app");

  if (name.length > MAX_APP_PASSWORD_NAME) {
    throw new AppPasswordError(
      "BAD_REQUEST",
      `The name can be at most ${MAX_APP_PASSWORD_NAME} characters`
    );
  }

  if (resources.length === 0) {
    throw new AppPasswordError("BAD_REQUEST", "Choose what the app may use");
  }

  if (resources.some((path) => !offered.has(path))) {
    throw new AppPasswordError("BAD_REQUEST", "App passwords don't work there");
  }

  const existing = await db
    .select({ id: appPasswords.id })
    .from(appPasswords)
    .where(eq(appPasswords.userId, userId));

  if (existing.length >= MAX_APP_PASSWORDS) {
    throw new AppPasswordError(
      "BAD_REQUEST",
      `You can have at most ${MAX_APP_PASSWORDS} app passwords. Revoke one you don't use.`
    );
  }

  const password = newAppPassword();
  const id = createId("apw");
  const letters = password.replaceAll("-", "");

  await db.insert(appPasswords).values({
    id,
    userId,
    name,
    passwordHash: await hashOf(letters),
    resources,
  });

  return { id, password };
}

/** Revokes one of the person's app passwords: the app is signed out at its next request. */
export async function revokeAppPassword(
  db: Database,
  userId: string,
  id: string
) {
  const removed = await db
    .delete(appPasswords)
    .where(and(eq(appPasswords.id, id), eq(appPasswords.userId, userId)))
    .returning({ id: appPasswords.id });

  if (removed.length === 0) {
    throw new AppPasswordError("NOT_FOUND", "That app password wasn't found");
  }
}

/** Every app password of the person, for signing them out of everything. */
export function endAppPasswords(db: Database, userId: string) {
  return db.delete(appPasswords).where(eq(appPasswords.userId, userId));
}
