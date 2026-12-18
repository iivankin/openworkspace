/**
 * What composers and the outbox (outbox.ts) say to each other: what a
 * message sends, the requests a composer sends the outbox (`$.send`), and
 * the answers it reads back from the outbox's shared value.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import {
  OutboundAttachment,
  StoredImageRef,
} from "../../../shared/api/groups/compose.ts";
import { replyActionModes } from "../../../shared/mail.ts";
import { DraftBody } from "./draft-body.ts";

/* ------------------------------------------------------------------ */
/* What is sent                                                        */
/* ------------------------------------------------------------------ */

/** Who and what a message goes to, as the composer's fields say. */
export const SendTarget = Schema.Struct({
  kind: Schema.Literals(["compose", "reply", "forward"]),
  sourceEmailId: Schema.NullOr(Schema.String),
  mode: Schema.NullOr(Schema.Literals(replyActionModes)),
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  replyTo: Schema.NullOr(Schema.String),
  subject: Schema.String,
});

export type SendTarget = typeof SendTarget.Type;

/** The text, images and files a message sends, settled by the composer. */
export const SendBody = Schema.Struct({
  bodyText: Schema.String,
  /** Only when the message has a body. */
  bodyHtml: Schema.optionalKey(Schema.String),
  storedImages: Schema.Array(StoredImageRef),
  attachments: Schema.Array(OutboundAttachment),
  forwardedAttachmentIds: Schema.Array(Schema.String),
});

export type SendBody = typeof SendBody.Type;

export const SentResult = Schema.Struct({
  messageId: Schema.String,
  conversationId: Schema.String,
  transportState: Schema.NullOr(Schema.String),
  transportError: Schema.NullOr(Schema.String),
  detached: Schema.Boolean,
  externalizedAttachments: Schema.Number,
  /** The HTML the message was sent with, exactly as the editor produced it. */
  bodyHtml: Schema.NullOr(Schema.String),
});

export type SentResult = typeof SentResult.Type;

/* ------------------------------------------------------------------ */
/* Requests and answers                                                */
/* ------------------------------------------------------------------ */

export const draftWrite = {
  draftId: Schema.String,
  mailboxId: Schema.String,
  /** The version the server holds as far as the composer knows; 0 before the first save. */
  expectedVersion: Schema.Number,
  /** A save whose answer was lost, written again first. */
  replay: Schema.NullOr(DraftBody),
};

/** What a composer asks of the outbox. */
export const outboxRequests = {
  RequestedSaveDraft: {
    ...draftWrite,
    body: DraftBody,
    /** The composer's edit count this save covers. */
    edits: Schema.Number,
    /** The page may close before the answer: the request should outlive it. */
    keepalive: Schema.Boolean,
  },
  /**
   * A send is being prepared (its files checked): the draft as it was when
   * Send was clicked, saved instead if the composer goes before it sends.
   */
  HeldSendDraft: { ...draftWrite, body: DraftBody },
  /** The send was refused before it went: the held draft is the composer's again. */
  ReleasedSendDraft: { draftId: Schema.String },
  RequestedSend: {
    ...draftWrite,
    target: SendTarget,
    body: SendBody,
    /** The same for a retry of the same message, so it is sent once. */
    requestId: Schema.String,
  },
  RequestedDiscard: {
    ...draftWrite,
    /** Another window changed the draft: its revision is left alone. */
    stopped: Schema.Boolean,
  },
  /**
   * The draft as it would save now, after an edit no save covers yet (null:
   * nothing to save). Saved if the composer goes before it saves it: a
   * navigation can beat the block its edit asked for.
   */
  NotedDraft: {
    ...draftWrite,
    body: Schema.NullOr(DraftBody),
    edits: Schema.Number,
  },
};

export const OutboxRequest = UiSchema.TaggedEnum(outboxRequests);

export type OutboxRequest = typeof OutboxRequest.Type;

/** The answers a composer gets, as its own messages. */
export const outboxAnswers = {
  SavedDraft: { edits: Schema.Number, version: Schema.Number },
  FailedSaveDraft: {
    message: Schema.String,
    /** Another window changed the draft: this one stops saving. */
    stopped: Schema.Boolean,
    /** The write whose answer was lost, if any. */
    unconfirmed: Schema.NullOr(DraftBody),
  },
  SentMessage: { result: SentResult },
  FailedSendMessage: {
    message: Schema.String,
    detail: Schema.NullOr(Schema.String),
    /** It may have gone anyway: a retry reuses its request id. */
    retryable: Schema.Boolean,
    version: Schema.Number,
    unconfirmed: Schema.NullOr(DraftBody),
  },
  DiscardedDraft: {},
  FailedDiscardDraft: {
    message: Schema.String,
    stopped: Schema.Boolean,
    version: Schema.Number,
    unconfirmed: Schema.NullOr(DraftBody),
  },
};

export const OutboxAnswer = UiSchema.TaggedEnum(outboxAnswers);

export type OutboxAnswer = typeof OutboxAnswer.Type;
