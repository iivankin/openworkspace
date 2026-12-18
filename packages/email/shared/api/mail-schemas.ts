/**
 * The mail data the API returns, as Schemas: what the browser app reads and
 * the Worker encodes. They describe today's JSON exactly (a field left out
 * here would be dropped from the answer). The safety and sender facts are
 * the shared Schemas their worker types are derived from. Still
 * `Schema.Unknown`: `screening`, which the app does not read, and the reply
 * plan and reply draft, which the composer decodes itself.
 */
import { Schema } from "effect";

import { mailboxColors } from "../addresses.ts";
import {
  InboundAuthentication,
  MessageSecurity,
} from "../mail-authentication.ts";
import { SenderStatus, Unsubscription } from "../mail-feedback.ts";
import { SenderIntel } from "../mail-sender-intel.ts";
import { mailboxStates, transportStates } from "../mail.ts";

const Nullable = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema);

export const MailboxState = Schema.Literals(mailboxStates);

export type MailboxState = typeof MailboxState.Type;

export const TransportState = Schema.Literals(transportStates);

/** A mailbox the signed-in person may open. `version` is the change counter its `unreadCount` reflects. */
export const Mailbox = Schema.Struct({
  id: Schema.String,
  address: Schema.String,
  displayName: Schema.String,
  canSend: Schema.Boolean,
  unreadCount: Schema.Number,
  version: Schema.Number,
  kind: Schema.Literals(["personal", "shared"]),
  /** A shared mailbox's emoji and colour, set in Administration; null for none. */
  icon: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.Literals(mailboxColors)),
  /** Its folders, rules and AI sorting may be changed by this person. */
  canOrganize: Schema.Boolean,
  /** The signature sending from here adds, if any. */
  signature: Nullable(
    Schema.Struct({
      ownerId: Schema.String,
      html: Schema.String,
      useOnNew: Schema.Boolean,
      useOnReply: Schema.Boolean,
    })
  ),
});

export type Mailbox = typeof Mailbox.Type;

export const MailFolder = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["system", "custom"]),
  systemType: Nullable(Schema.String),
  /** The folder's place in the mailbox's one order; Inbox is 0. */
  sortOrder: Schema.Number,
  totalCount: Schema.Number,
  unreadCount: Schema.Number,
  /** Days mail stays in Trash or Spam before it is deleted; null keeps it. */
  retentionDays: Nullable(Schema.Number),
});

export type MailFolder = typeof MailFolder.Type;

export const RecipientDeliveryStatus = Schema.Struct({
  recipient: Schema.String,
  status: Schema.String,
  eventId: Schema.String,
  eventAt: Schema.Number,
  smtpCode: Nullable(Schema.String),
  detail: Nullable(Schema.String),
});

export type RecipientDeliveryStatus = typeof RecipientDeliveryStatus.Type;

/** What a row and a message share. Dates are ISO strings. */
const messageSummaryFields = {
  id: Schema.String,
  conversationId: Schema.String,
  fromAddress: Schema.String,
  fromName: Nullable(Schema.String),
  subject: Schema.String,
  preview: Schema.String,
  direction: Schema.Literals(["incoming", "outgoing"]),
  toAddresses: Schema.Array(Schema.String),
  ccAddresses: Schema.Array(Schema.String),
  bccAddresses: Schema.Array(Schema.String),
  replyToAddresses: Schema.Array(Schema.String),
  transportState: Nullable(TransportState),
  transportError: Nullable(Schema.String),
  deliveryStatuses: Schema.Array(RecipientDeliveryStatus),
  timelineAt: Schema.String,
  /** Our route for the sender's BIMI logo, when DMARC allowed one. */
  senderLogoUrl: Nullable(Schema.String),
};

export const SearchMatch = Schema.Struct({
  id: Schema.String,
  snippet: Schema.String,
  quoted: Schema.Boolean,
});

export type SearchMatch = typeof SearchMatch.Type;

/**
 * A row of a folder's list: a conversation by its latest message, or in
 * Drafts a draft (`draftId` set; no filing fields).
 */
export const ConversationSummary = Schema.Struct({
  ...messageSummaryFields,
  searchMatch: Nullable(SearchMatch),
  conversationLabel: Schema.String,
  messageCount: Schema.Number,
  unreadCount: Schema.Number,
  isUnread: Schema.Boolean,
  hasIncoming: Schema.Boolean,
  hasOutgoing: Schema.optionalKey(Schema.Boolean),
  mailboxState: Schema.optionalKey(MailboxState),
  folderId: Schema.optionalKey(Nullable(Schema.String)),
  /** The person has a reply draft here (shown as "Draft"); on Drafts rows, always. */
  draft: Schema.Boolean,
  /** Set on Drafts folder rows only: the draft the row is. */
  draftId: Nullable(Schema.String),
  draftVersion: Nullable(Schema.Number),
});

export type ConversationSummary = typeof ConversationSummary.Type;

export const ConversationListPage = Schema.Struct({
  ok: Schema.Literal(true),
  version: Schema.Number,
  conversations: Schema.Array(ConversationSummary),
  nextCursor: Nullable(Schema.String),
});

export type ConversationListPage = typeof ConversationListPage.Type;

export const MessageAttachment = Schema.Struct({
  id: Schema.String,
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
  contentId: Nullable(Schema.String),
  disposition: Schema.Literals(["attachment", "inline"]),
  pdfPreviewStatus: Nullable(Schema.Literals(["pending", "ready", "failed"])),
});

export type MessageAttachment = typeof MessageAttachment.Type;

export const MessageViewer = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  readAt: Schema.String,
});

/** The AI sorting verdict a received message carries: the parts the reader shows. */
export const AiClassification = Schema.Struct({
  model: Schema.String,
  processedAt: Schema.Number,
  spam: Schema.Boolean,
  spamConfidence: Schema.Number,
  reason: Schema.String,
});

export type AiClassification = typeof AiClassification.Type;

/** One message of an open conversation. */
export const MessageDetail = Schema.Struct({
  ...messageSummaryFields,
  bodyText: Nullable(Schema.String),
  quotedText: Nullable(Schema.String),
  hasSeparateHtmlQuote: Schema.Boolean,
  bodyHtml: Nullable(Schema.String),
  aiClassification: Schema.optionalKey(Nullable(AiClassification)),
  security: Schema.optionalKey(Nullable(MessageSecurity)),
  sender: Schema.optionalKey(Nullable(SenderStatus)),
  listId: Nullable(Schema.String),
  /** The workspace mailing list it came through. */
  viaList: Nullable(Schema.String),
  unsubscription: Schema.optionalKey(Nullable(Unsubscription)),
  reported: Schema.Boolean,
  screening: Schema.optionalKey(Schema.Unknown),
  senderIntel: Schema.optionalKey(Nullable(SenderIntel)),
  /** "Show original" can explain how it got here. */
  hasOriginal: Schema.Boolean,
  attachments: Schema.Array(MessageAttachment),
  replyPlan: Schema.optionalKey(Schema.Unknown),
  isRead: Schema.Boolean,
  viewedBy: Schema.Array(MessageViewer),
  /** Sender lookups still run: `security` lacks their warnings until GET /messages/:id/sender-intel answers. */
  senderIntelPending: Schema.Boolean,
  /** For each remote image URL in `bodyHtml`, the token it is proxied with; an image without one is not shown. */
  remoteTokens: Nullable(Schema.Record(Schema.String, Schema.String)),
});

export type MessageDetail = typeof MessageDetail.Type;

/**
 * How a received message got here (GET /messages/:id/authentication): its
 * envelope, the receiving server's authentication results, the reader's
 * safety facts and the sender lookups.
 */
export const MessageAuthentication = Schema.Struct({
  ok: Schema.Literal(true),
  original: Schema.Struct({
    subject: Schema.String,
    from: Schema.String,
    to: Schema.Array(Schema.String),
    messageId: Nullable(Schema.String),
    receivedAt: Schema.String,
    envelopeFrom: Nullable(Schema.String),
    envelopeTo: Nullable(Schema.String),
  }),
  authentication: Nullable(InboundAuthentication),
  security: Nullable(MessageSecurity),
  senderIntel: Nullable(SenderIntel),
});

export type MessageAuthentication = typeof MessageAuthentication.Type;

/** A page of an open conversation, newest messages first page; within a page, oldest first. */
export const ConversationPage = Schema.Struct({
  ok: Schema.Literal(true),
  version: Schema.Number,
  replyDraftSource: Schema.optionalKey(Schema.Unknown),
  pinnedMessageId: Nullable(Schema.String),
  replyDraft: Schema.optionalKey(Schema.Unknown),
  mailboxState: MailboxState,
  folderId: Nullable(Schema.String),
  hasIncoming: Schema.Boolean,
  hasOutgoing: Schema.Boolean,
  translationEnabled: Schema.Boolean,
  messageCount: Schema.Number,
  unreadCount: Schema.Number,
  nextCursor: Nullable(Schema.String),
  messages: Schema.Array(MessageDetail),
});

export type ConversationPage = typeof ConversationPage.Type;

/** Where a conversation acted on is now, and whether it left where it was. */
export const ConversationPlace = Schema.Struct({
  /** Filing to restore on Undo. */
  previous: Schema.optionalKey(
    Schema.Struct({
      mailboxState: MailboxState,
      folderId: Schema.optionalKey(Nullable(Schema.String)),
    })
  ),
  from: Schema.String,
  conversationId: Schema.String,
  folder: Nullable(Schema.String),
  left: Schema.Boolean,
});

export type ConversationPlace = typeof ConversationPlace.Type;
