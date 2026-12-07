import { createDb } from "@open-workspace/core/module";
import type { WorkspaceModule } from "@open-workspace/core/module";
import { z } from "zod";

import type {
  AuthResult,
  SenderVerdict,
} from "../../shared/mail-authentication";
import { webhookMailbox } from "../admin/address-webhooks";
import type { WebhookMailbox } from "../admin/address-webhooks";
import { mailboxStub } from "../mailbox";
import type { MailAddress } from "../mailbox/model";
import type { Email } from "../mailbox/schema";
import { headerAuthentication } from "./header-metadata";
import { messageText } from "./outbound-content";

/** An address in a mail event: a name when the header gave one. */
export type WebhookAddress = { name: string | null; address: string };

/**
 * A message as `email.*` events carry it (docs/webhooks.md). A public
 * contract: fields may be added, never removed or renamed.
 */
export type WebhookEmail = {
  id: string;
  conversationId: string;
  direction: "incoming" | "outgoing";
  from: WebhookAddress | null;
  to: WebhookAddress[];
  cc: WebhookAddress[];
  bcc: WebhookAddress[];
  replyTo: WebhookAddress[];
  subject: string;
  body: { text: string; html: string | null };
  /** Attachments as listed; their contents are not sent. */
  attachments: {
    id: string;
    filename: string;
    contentType: string;
    size: number;
    contentId: string | null;
    disposition: "attachment" | "inline";
  }[];
  /** How the sender checked out, for received mail; null when unknown or sent. */
  authentication: {
    verdict: SenderVerdict;
    spf: AuthResult | null;
    dkim: AuthResult | null;
    dmarc: AuthResult | null;
  } | null;
  /** Whether the message was in Spam when the event was sent. */
  spam: boolean;
  occurredAt: string;
};

/** The `data` of an `email.received` or `email.sent` event. */
export type MailEventData = {
  mailbox: WebhookMailbox;
  email: WebhookEmail;
};

function webhookAddress(address: MailAddress) {
  return {
    name: address.name,
    address: address.address,
  } satisfies WebhookAddress;
}

/** Of the message's DKIM signatures: "pass" when one passed, else the first one's result. */
function dkimResult(results: readonly { result: AuthResult }[]) {
  return (
    results.find((dkim) => dkim.result === "pass")?.result ??
    results[0]?.result ??
    null
  );
}

function webhookAuthentication(email: Email) {
  const stored = headerAuthentication(email);

  if (!stored) return null;

  return {
    verdict: stored.verdict,
    spf: stored.spf?.result ?? null,
    dkim: dkimResult(stored.dkim),
    dmarc: stored.dmarc?.result ?? null,
  } satisfies WebhookEmail["authentication"];
}

function webhookEmail(email: Email, bodyHtml: string | null, spam: boolean) {
  return {
    id: email.id,
    conversationId: email.conversationId,
    direction: email.direction,
    from: email.fromJson[0] ? webhookAddress(email.fromJson[0]) : null,
    to: email.toJson.map(webhookAddress),
    cc: email.ccJson.map(webhookAddress),
    bcc: email.bccJson.map(webhookAddress),
    replyTo: email.replyToJson.map(webhookAddress),
    subject: email.subject,
    body: { text: messageText(email), html: bodyHtml },
    attachments: email.attachmentsJson.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
      contentId: attachment.contentId,
      disposition: attachment.disposition,
    })),
    authentication: webhookAuthentication(email),
    spam,
    occurredAt: email.timelineAt.toISOString(),
  } satisfies WebhookEmail;
}

/** What outbound-service queues as an `EMAIL_WEBHOOK_SOURCE` source. */
const EmailWebhookSource = z.object({
  /** The mailbox: core's `resourceId`, since the events are about one. */
  resourceId: z.string(),
  messageId: z.string(),
});

type WebhookSourceBuilder = NonNullable<
  WorkspaceModule["webhookSources"]
>[string];

/** The payload of a mail webhook event, from its `EMAIL_WEBHOOK_SOURCE` source. */
export const emailWebhookData: WebhookSourceBuilder = async (env, queued) => {
  const parsed = EmailWebhookSource.safeParse(queued);

  if (!parsed.success) {
    throw new Error("Email webhook source needs a mailbox and message");
  }

  const source = parsed.data;
  const stub = mailboxStub(env, source.resourceId);

  const [mailbox, email, place] = await Promise.all([
    webhookMailbox(createDb(env.DB), source.resourceId),
    stub.getEmail(source.messageId),
    stub.getEmailPlace(source.messageId),
  ]);

  if (!mailbox || !email) throw new Error("Webhook email no longer exists");

  const htmlObject = email.bodyHtmlR2Key
    ? await env.MAIL_STORAGE.get(email.bodyHtmlR2Key)
    : null;

  return {
    mailbox,
    email: webhookEmail(
      email,
      htmlObject ? await htmlObject.text() : null,
      place?.mailboxState === "spam"
    ),
  } satisfies MailEventData;
};
