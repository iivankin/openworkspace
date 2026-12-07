import { queueWebhookEvent } from "@open-workspace/core/module";
import type { Database } from "@open-workspace/core/module";
import { eq } from "drizzle-orm";

import type { MailboxDelivery } from "../../shared/addresses";
import { SEND_MAIL } from "../../shared/permissions";
import { mailboxAddressSql, mailboxKind } from "../db/mailboxes";
import { mailboxAccess, mailboxes } from "../db/schema";

/**
 * A mailbox as every webhook about one carries it, `email.*` and
 * `mailbox.*` alike (docs/webhooks.md). A public contract: fields may be
 * added, never removed or renamed.
 */
export type WebhookMailbox = {
  id: string;
  address: string;
  displayName: string;
  kind: "personal" | "shared";
  /** The person a personal mailbox belongs to; null for a shared one. */
  ownerUserId: string | null;
  /** The team a shared mailbox belongs to; null for a personal one. */
  teamId: string | null;
  delivery: MailboxDelivery;
  /** The mailbox an alias delivers into; null otherwise. */
  aliasOf: string | null;
  /** The outside addresses a forward sends to; empty otherwise. */
  forwardTo: string[];
  catchAll: boolean;
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Someone who can open a mailbox, with the admin API's team permissions there. */
export type WebhookMailboxMember = {
  userId: string;
  /** `send_mail` when they may send from it; empty when they only read. */
  permissions: string[];
};

/** The `data` of a `mailbox.*` event. */
export type MailboxEventData = {
  mailbox: WebhookMailbox;
  members: WebhookMailboxMember[];
};

/** A mailbox as webhooks carry it; null when there is none. */
export async function webhookMailbox(db: Database, mailboxId: string) {
  const [row] = await db
    .select({
      id: mailboxes.id,
      address: mailboxAddressSql,
      displayName: mailboxes.displayName,
      ownerUserId: mailboxes.ownerUserId,
      teamId: mailboxes.teamId,
      delivery: mailboxes.delivery,
      aliasOf: mailboxes.aliasOf,
      forwardTo: mailboxes.forwardTo,
      catchAll: mailboxes.catchAll,
      isPrimary: mailboxes.isPrimary,
      createdAt: mailboxes.createdAt,
      updatedAt: mailboxes.updatedAt,
    })
    .from(mailboxes)
    .where(eq(mailboxes.id, mailboxId))
    .limit(1);

  if (!row) return null;

  return {
    id: row.id,
    address: row.address,
    displayName: row.displayName,
    kind: mailboxKind(row.ownerUserId),
    ownerUserId: row.ownerUserId,
    teamId: row.teamId,
    delivery: row.delivery,
    aliasOf: row.aliasOf,
    forwardTo: row.forwardTo ?? [],
    catchAll: row.catchAll,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  } satisfies WebhookMailbox;
}

/** A `mailbox.*` event's `data`: the mailbox and who may open it; null when it is gone. */
export async function mailboxWebhookData(db: Database, mailboxId: string) {
  const [mailbox, access] = await Promise.all([
    webhookMailbox(db, mailboxId),
    db
      .select({
        userId: mailboxAccess.userId,
        canSend: mailboxAccess.canSend,
      })
      .from(mailboxAccess)
      .where(eq(mailboxAccess.mailboxId, mailboxId)),
  ]);

  if (!mailbox) return null;

  return {
    mailbox,
    members: access.map((member) => ({
      userId: member.userId,
      permissions: member.canSend ? [SEND_MAIL] : [],
    })),
  } satisfies MailboxEventData;
}

export async function queueMailboxWebhookEvent(
  env: Env,
  eventType: "mailbox.created" | "mailbox.updated" | "mailbox.deleted",
  data: MailboxEventData,
  eventId: string
) {
  await queueWebhookEvent(env, {
    eventId,
    eventType,
    occurredAt: Date.now(),
    source: { kind: "data", data },
  });
}
