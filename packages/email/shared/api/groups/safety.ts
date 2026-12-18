import { isValidExternalEmailAddress } from "@open-workspace/core/shared";
import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Effect, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { MessageSecurity } from "../../mail-authentication.ts";
import {
  SenderBlock,
  SenderStatus,
  Unsubscription,
} from "../../mail-feedback.ts";
import { SenderIntel } from "../../mail-sender-intel.ts";
import {
  MAIL_ORGANIZE_SCOPE,
  MAIL_READ_SCOPE,
  MAIL_SEND_SCOPE,
} from "../../permissions.ts";
import { ConversationPlace } from "../mail-schemas.ts";
import {
  maxItems,
  maxLength,
  minItems,
  minLength,
  rule,
  TrimmedString,
} from "../rules.ts";
import { MailboxQuery } from "./conversations.ts";

const ok = { ok: Schema.Literal(true) };

/** A block's pattern as typed: an address, a domain or `@domain` (normalized by the server). */
const BlockPattern = TrimmedString.check(minLength(3), maxLength(320));

export { SenderBlock, Unsubscription };

export const BlockedSender = Schema.Struct({
  pattern: Schema.String,
  scope: Schema.Literals(["address", "domain"]),
  blockedAt: Schema.Number,
  messageCount: Schema.Number,
});

export type BlockedSender = typeof BlockedSender.Type;

const ConversationIds = Schema.Struct({
  conversationIds: Schema.Array(
    TrimmedString.check(minLength(1), maxLength(255))
  ).check(minItems(1), maxItems(100)),
});

const Places = Schema.Struct({
  ...ok,
  places: Schema.Array(ConversationPlace),
});

/**
 * Unsubscribe, report spam and not spam, the senders a mailbox blocks or
 * trusts, and a message's sender lookups (DNS, blocklists) once they finish.
 */
export class SafetyGroup extends HttpApiGroup.make("safety")
  .add(
    HttpApiEndpoint.post("unsubscribe", "/api/mail/messages/:id/unsubscribe", {
      params: { id: Schema.String },
      query: MailboxQuery,
      payload: Schema.Struct({
        /** "link" records that the person opened the sender's page themselves. */
        method: Schema.Literals(["auto", "link"]).pipe(
          Schema.withDecodingDefaultKey(Effect.succeed("auto" as const))
        ),
      }),
      success: Schema.Struct({
        ...ok,
        outcome: Schema.Literals([
          "done",
          "requested",
          "opened",
          "link",
          "failed",
        ]),
        unsubscription: Schema.NullOr(Unsubscription),
        /** The sender's page, for the person to open themselves. */
        url: Schema.NullOr(Schema.String),
        detail: Schema.NullOr(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_SEND_SCOPE] }),
    HttpApiEndpoint.post("reportMessage", "/api/mail/messages/:id/report", {
      params: { id: Schema.String },
      query: MailboxQuery,
      success: Schema.Struct({
        ...ok,
        places: Schema.Array(ConversationPlace),
        undoId: Schema.NullOr(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post(
      "reportConversations",
      "/api/mail/conversations/report",
      {
        query: MailboxQuery,
        payload: ConversationIds,
        success: Places,
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post(
      "notSpamConversations",
      "/api/mail/conversations/not-spam",
      {
        query: MailboxQuery,
        payload: ConversationIds,
        success: Places,
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post("notSpamMessage", "/api/mail/messages/:id/not-spam", {
      params: { id: Schema.String },
      query: MailboxQuery,
      success: Places,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.get(
      "blockedSenders",
      "/api/mail/mailboxes/:id/blocked-senders",
      {
        params: { id: Schema.String },
        success: Schema.Struct({
          ...ok,
          blocked: Schema.Array(BlockedSender),
          /** Blocked for everyone by an administrator; read-only here. */
          workspace: Schema.Array(
            Schema.Struct({ pattern: Schema.String, blockedAt: Schema.Number })
          ),
        }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.post(
      "blockSender",
      "/api/mail/mailboxes/:id/blocked-senders",
      {
        params: { id: Schema.String },
        payload: Schema.Struct({
          pattern: BlockPattern,
          moveExisting: Schema.Boolean.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(false))
          ),
        }),
        success: Schema.Struct({
          ...ok,
          block: SenderBlock,
          places: Schema.Array(ConversationPlace),
        }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.delete(
      "unblockSender",
      "/api/mail/mailboxes/:id/blocked-senders",
      {
        params: { id: Schema.String },
        query: { pattern: BlockPattern },
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.put(
      "trustSender",
      "/api/mail/mailboxes/:id/trusted-senders",
      {
        params: { id: Schema.String },
        payload: Schema.Struct({
          address: Schema.String.check(
            rule(isValidExternalEmailAddress, "Enter a valid email address"),
            maxLength(254)
          ),
          trusted: Schema.Boolean,
        }),
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.get("senderIntel", "/api/mail/messages/:id/sender-intel", {
      params: { id: Schema.String },
      query: MailboxQuery,
      success: Schema.Struct({
        ...ok,
        senderIntel: Schema.NullOr(SenderIntel),
        senderIntelPending: Schema.Literal(false),
        security: Schema.NullOr(MessageSecurity),
        sender: Schema.NullOr(SenderStatus),
        senderLogoUrl: Schema.NullOr(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] })
  )
  .middleware(Authenticated) {}
