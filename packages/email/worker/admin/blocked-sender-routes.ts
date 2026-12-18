import { createDb } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { apiFailure } from "@open-workspace/core/shared/api";
import { desc, eq } from "drizzle-orm";

import { normalizeBlockPattern } from "../../shared/mail-feedback";
import { blockedSenders, mailboxes } from "../db/schema";
import {
  blocksOwnMailDomain,
  forgetWorkspaceBlockPatterns,
} from "../mail/workspace-safety";
import { mailboxStub } from "../mailbox";

const MAILBOX_FANOUT = 20;

/** Moves existing mail from a newly blocked pattern to Spam in every mailbox. */
async function moveBlockedMailToSpam(env: Env, pattern: string) {
  // Only mailboxes keep mail; lists, aliases and forwards have none.
  const rows = await createDb(env.DB)
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(eq(mailboxes.delivery, "inbox"));

  let conversations = 0;
  let affectedMailboxes = 0;
  let failedMailboxes = 0;

  for (let index = 0; index < rows.length; index += MAILBOX_FANOUT) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- at most MAILBOX_FANOUT mailboxes at a time, so one block does not wake every mailbox at once
    const results = await Promise.allSettled(
      rows
        .slice(index, index + MAILBOX_FANOUT)
        .map((row) => mailboxStub(env, row.id).moveSenderToSpam(pattern))
    );

    for (const result of results) {
      if (result.status === "rejected") {
        failedMailboxes += 1;
        console.error(
          `Could not move mail from ${pattern} to Spam`,
          result.reason
        );
      } else if (result.value > 0) {
        conversations += result.value;
        affectedMailboxes += 1;
      }
    }
  }

  return { conversations, mailboxes: affectedMailboxes, failedMailboxes };
}

/** Workspace-wide sender blocks, newest first. */
export async function listWorkspaceBlocks(env: Env) {
  const rows = await createDb(env.DB)
    .select({
      pattern: blockedSenders.pattern,
      createdAt: blockedSenders.createdAt,
      createdByName: users.name,
    })
    .from(blockedSenders)
    .leftJoin(users, eq(users.id, blockedSenders.createdByUserId))
    .orderBy(desc(blockedSenders.createdAt));

  return {
    ok: true as const,
    blockedSenders: rows.map((row) => ({
      pattern: row.pattern,
      scope: row.pattern.startsWith("@")
        ? ("domain" as const)
        : ("address" as const),
      createdByName: row.createdByName,
      createdAt: row.createdAt,
    })),
  };
}

/**
 * Blocks a sender for the whole workspace, and with `moveExisting` moves
 * mail already delivered from it to Spam in every mailbox.
 */
export async function blockForWorkspace(
  env: Env,
  userId: string,
  input: { pattern: string; moveExisting: boolean }
) {
  const pattern = normalizeBlockPattern(input.pattern);

  if (!pattern) {
    return apiFailure("BAD_REQUEST", "Enter an email address or a domain");
  }

  if (blocksOwnMailDomain(pattern)) {
    return apiFailure(
      "BAD_REQUEST",
      "Workspace mail domains cannot be blocked"
    );
  }

  await createDb(env.DB)
    .insert(blockedSenders)
    .values({ pattern, createdByUserId: userId, createdAt: new Date() })
    .onConflictDoNothing();
  forgetWorkspaceBlockPatterns();

  const moved = input.moveExisting
    ? await moveBlockedMailToSpam(env, pattern)
    : null;

  return { ok: true as const, pattern, moved };
}

/** Lifts a workspace block. */
export async function unblockForWorkspace(env: Env, input: string) {
  const pattern = normalizeBlockPattern(input);

  const deleted = pattern
    ? await createDb(env.DB)
        .delete(blockedSenders)
        .where(eq(blockedSenders.pattern, pattern))
        .returning()
    : [];

  if (!deleted.length) {
    return apiFailure("NOT_FOUND", "Blocked sender not found");
  }

  forgetWorkspaceBlockPatterns();

  return { ok: true as const };
}
