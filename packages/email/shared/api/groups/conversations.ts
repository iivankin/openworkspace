import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import {
  MAX_TRANSLATION_CHARACTERS,
  MAX_TRANSLATION_SEGMENTS,
} from "../../mail-translation.ts";
import { MAX_BULK_CONVERSATION_COUNT } from "../../mail.ts";
import { MAIL_ORGANIZE_SCOPE, MAIL_READ_SCOPE } from "../../permissions.ts";
import {
  ConversationListPage,
  ConversationPage,
  ConversationPlace,
  MailboxState,
  MessageAuthentication,
} from "../mail-schemas.ts";

const ok = { ok: Schema.Literal(true) };

const text = (min: number, max: number) =>
  Schema.String.check(Schema.isMinLength(min), Schema.isMaxLength(max));

const intFromString = (min: number, max: number) =>
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(min),
    Schema.isLessThanOrEqualTo(max)
  );

export const MailboxQuery = { mailboxId: text(1, Number.MAX_SAFE_INTEGER) };

const conversationIds = Schema.Array(text(1, 255)).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_BULK_CONVERSATION_COUNT)
);

/** Where conversations go: a mailbox state, a custom folder (null for the Inbox), or both. */
export const ConversationUpdate = Schema.Struct({
  mailboxState: Schema.optionalKey(MailboxState),
  folderId: Schema.optionalKey(Schema.NullOr(text(1, Number.MAX_SAFE_INTEGER))),
});

export type ConversationUpdate = typeof ConversationUpdate.Type;

/** What PATCH /conversations/bulk does: mark read, file (move, Report spam, Not spam, Undo), or delete for good. */
export const BulkConversationAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("read"),
    conversationIds,
    isRead: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("update"),
    conversationIds,
    sourceFolderId: text(1, 255),
    update: ConversationUpdate,
    /** Puts conversations back as an Undo: no verdict on their senders, nobody trusted. */
    undo: Schema.optionalKey(Schema.Boolean),
    offerUndo: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("delete_permanently"),
    conversationIds,
  }),
]);

export type BulkConversationAction = typeof BulkConversationAction.Type;

/**
 * Conversation list and threads, bulk actions, undo spam, message read
 * state, a message's translation and its authentication facts. (Sender
 * intel and forward source come with the reader's panels; attachments and
 * originals stay on Hono.)
 */
export class ConversationsGroup extends HttpApiGroup.make("conversations")
  .add(
    HttpApiEndpoint.get("list", "/api/mail/conversations", {
      query: {
        ...MailboxQuery,
        folder: Schema.optionalKey(text(1, 80)),
        limit: Schema.optionalKey(intFromString(1, 50)),
        cursor: Schema.optionalKey(text(1, 512)),
        search: Schema.optionalKey(
          Schema.String.check(Schema.isMaxLength(200))
        ),
        unreadOnly: Schema.optionalKey(Schema.Literal("true")),
      },
      success: ConversationListPage,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.patch("bulk", "/api/mail/conversations/bulk", {
      query: MailboxQuery,
      payload: BulkConversationAction,
      success: Schema.Struct({
        ...ok,
        updatedCount: Schema.Number,
        undoId: Schema.optionalKey(Schema.String),
        places: Schema.Array(ConversationPlace),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post("undoSpam", "/api/mail/conversations/undo-spam", {
      query: MailboxQuery,
      payload: Schema.Struct({
        undoId: Schema.String.check(Schema.isPattern(/^undo_[\da-f]{32}$/u)),
      }),
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.get("get", "/api/mail/conversations/:id", {
      params: { id: Schema.String },
      query: {
        ...MailboxQuery,
        match: Schema.optionalKey(text(1, 512)),
        limit: Schema.optionalKey(intFromString(1, 25)),
        cursor: Schema.optionalKey(text(1, 512)),
      },
      success: ConversationPage,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.patch("setMessageRead", "/api/mail/messages/:id/read", {
      params: { id: Schema.String },
      query: MailboxQuery,
      payload: Schema.Struct({ isRead: Schema.Boolean }),
      success: Schema.Struct({
        ...ok,
        previousVersion: Schema.Number,
        version: Schema.Number,
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post("translate", "/api/mail/messages/:id/translate", {
      params: { id: Schema.String },
      query: MailboxQuery,
      payload: Schema.Struct({
        language: Schema.String.check(
          Schema.isMinLength(2),
          Schema.isMaxLength(35),
          Schema.isPattern(/^\s*[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*\s*$/u)
        ),
        segments: Schema.Array(
          Schema.String.check(
            Schema.isPattern(/\S/u),
            Schema.isMaxLength(MAX_TRANSLATION_CHARACTERS)
          )
        ).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(MAX_TRANSLATION_SEGMENTS)
        ),
      }),
      success: Schema.Struct({
        ...ok,
        translations: Schema.Array(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.get(
      "authentication",
      "/api/mail/messages/:messageId/authentication",
      {
        params: { messageId: Schema.String },
        query: MailboxQuery,
        success: MessageAuthentication,
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] })
  )
  .middleware(Authenticated) {}
