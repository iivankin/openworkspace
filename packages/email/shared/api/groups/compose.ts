import { isValidExternalEmailAddress } from "@open-workspace/core/shared";
import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { MessageSecurity } from "../../mail-authentication.ts";
import {
  MAX_COMPOSER_ATTACHMENT_BYTES,
  MAX_COMPOSER_ATTACHMENT_COUNT,
  MAX_COMPOSER_HTML_LENGTH,
  MAX_COMPOSER_TEXT_LENGTH,
  MAX_MAIL_RECIPIENTS,
  replyActionModes,
} from "../../mail.ts";
import { MAIL_READ_SCOPE, MAIL_SEND_SCOPE } from "../../permissions.ts";
import { TransportState } from "../mail-schemas.ts";
import {
  maxItems,
  maxLength,
  minItems,
  minLength,
  rule,
  ruleAt,
  TrimmedString,
} from "../rules.ts";

const ok = { ok: Schema.Literal(true) };

/** Most drafts one person keeps in a mailbox (worker/mailbox/support.ts). */
const MAX_DRAFTS_PER_USER = 200;

const UUID =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$|^0{8}-0{4}-0{4}-0{4}-0{12}$|^f{8}-f{4}-f{4}-f{4}-f{12}$/iu;

const Uuid = Schema.String.check(
  rule((value: string) => UUID.test(value), "Invalid UUID")
);

const PositiveInt = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);

const NonNegativeInt = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0)
);

/** An address a message goes to; the server normalizes it. */
export const RecipientAddress = Schema.String.check(
  rule(isValidExternalEmailAddress, "Enter a valid email address"),
  maxLength(254)
);

const Recipients = Schema.Array(RecipientAddress).check(
  maxItems(MAX_MAIL_RECIPIENTS)
);

export const UploadId = TrimmedString.check(
  minLength(1),
  maxLength(80),
  rule(
    (value: string) => /^upl_[a-f0-9]{32}$/u.test(value),
    "Attachment upload id is invalid"
  )
);

export const DraftId = Schema.String.check(
  rule(
    (value: string) => /^drf_[A-Za-z0-9-]{8,64}$/u.test(value),
    "Draft id is invalid"
  )
);

const ContentId = TrimmedString.check(
  minLength(1),
  maxLength(255),
  rule(
    (value: string) => /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/u.test(value),
    "Content ID is invalid"
  )
);

const attachmentFields = {
  uploadId: UploadId,
  /** Defaults to "attachment". */
  disposition: Schema.optionalKey(Schema.Literals(["attachment", "inline"])),
  contentId: Schema.optionalKey(ContentId),
};

type AttachmentFields = {
  readonly disposition?: "attachment" | "inline";
  readonly contentId?: string;
};

const contentIdRules = [
  ruleAt<AttachmentFields>(
    "contentId",
    (file) => file.disposition !== "inline" || Boolean(file.contentId),
    "Inline attachments require a content ID"
  ),
  ruleAt<AttachmentFields>(
    "contentId",
    (file) =>
      (file.disposition ?? "attachment") !== "attachment" || !file.contentId,
    "Regular attachments cannot have a content ID"
  ),
] as const;

/** A composer upload a message sends, inline (by `cid:`) or as a file. */
export const OutboundAttachment = Schema.Struct(attachmentFields).check(
  ...contentIdRules
);

export type OutboundAttachment = typeof OutboundAttachment.Type;

const uniqueUploads = rule<readonly { readonly uploadId: string }[]>(
  (files) => new Set(files.map((file) => file.uploadId)).size === files.length,
  "Duplicate attachment uploads are not allowed"
);

const OutboundAttachments = Schema.Array(OutboundAttachment).check(
  maxItems(MAX_COMPOSER_ATTACHMENT_COUNT),
  uniqueUploads,
  rule<readonly OutboundAttachment[]>((files) => {
    const ids = files.flatMap((file) =>
      file.contentId ? [file.contentId.toLocaleLowerCase("en-US")] : []
    );

    return new Set(ids).size === ids.length;
  }, "Duplicate attachment content IDs are not allowed")
);

/** A saved image (a signature's) a body shows by `cid:`. */
export const StoredImageRef = Schema.Struct({
  ownerId: Schema.String.check(minLength(1), maxLength(80)),
  contentId: ContentId,
});

export type StoredImageRef = typeof StoredImageRef.Type;

const StoredImages = Schema.Array(StoredImageRef).check(
  maxItems(MAX_COMPOSER_ATTACHMENT_COUNT)
);

const contentFields = {
  mailboxId: Schema.String.check(minLength(1)),
  bodyText: Schema.optionalKey(Schema.String.check(maxLength(500_000))),
  /** Appends the signature that applies (API and MCP callers; the app puts it in its editor). */
  includeSignature: Schema.optionalKey(Schema.Boolean),
  storedImages: Schema.optionalKey(StoredImages),
  bodyHtml: Schema.optionalKey(Schema.String.check(maxLength(1_000_000))),
  attachments: Schema.optionalKey(OutboundAttachments),
};

const requestFields = {
  requestId: Uuid,
  /** The sender's draft of this message, deleted once it is accepted. */
  draftId: Schema.optionalKey(DraftId),
  draftVersion: Schema.optionalKey(PositiveInt),
  ...contentFields,
};

const recipientFields = {
  to: Schema.optionalKey(Recipients),
  cc: Schema.optionalKey(Recipients),
  bcc: Schema.optionalKey(Recipients),
};

type Content = {
  readonly bodyText?: string;
  readonly bodyHtml?: string;
  readonly attachments?: readonly unknown[];
};

const hasContent = ruleAt<Content>(
  "bodyText",
  (value) =>
    Boolean(
      value.bodyText?.trim() ||
      value.bodyHtml?.trim() ||
      value.attachments?.length
    ),
  "Add text or a file to the message before sending"
);

type Addressed = {
  readonly to?: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
};

/** Recipients once each across To, Cc and Bcc, as the server dedupes them. */
const recipientTotal = (value: Addressed) =>
  new Set(
    [...(value.to ?? []), ...(value.cc ?? []), ...(value.bcc ?? [])].map(
      (address) => address.trim().toLowerCase()
    )
  ).size;

const recipientRules = [
  rule<Addressed>(
    (value) => recipientTotal(value) > 0,
    "Add at least one recipient in To, Cc, or Bcc"
  ),
  rule<Addressed>(
    (value) => recipientTotal(value) <= MAX_MAIL_RECIPIENTS,
    `An email can have at most ${MAX_MAIL_RECIPIENTS} recipients across To, Cc, and Bcc`
  ),
] as const;

const ReplyMode = Schema.Literals(replyActionModes);

export const ComposePayload = Schema.Struct({
  ...requestFields,
  ...recipientFields,
  replyTo: Schema.optionalKey(RecipientAddress),
  subject: Schema.optionalKey(TrimmedString.check(maxLength(998))),
}).check(hasContent, ...recipientRules);

export type ComposePayload = typeof ComposePayload.Type;

export const ReplyPayload = Schema.Struct({
  ...requestFields,
  mode: ReplyMode,
  cc: Schema.optionalKey(Recipients),
  bcc: Schema.optionalKey(Recipients),
}).check(hasContent);

export type ReplyPayload = typeof ReplyPayload.Type;

const ForwardedAttachmentIds = Schema.Array(
  Schema.String.check(minLength(1), maxLength(255))
);

export const ForwardPayload = Schema.Struct({
  forwardedAttachmentIds: Schema.optionalKey(ForwardedAttachmentIds),
  ...requestFields,
  ...recipientFields,
  replyTo: Schema.optionalKey(RecipientAddress),
}).check(...recipientRules);

export type ForwardPayload = typeof ForwardPayload.Type;

const SourceEmailId = TrimmedString.check(minLength(1), maxLength(255));

export const PreflightPayload = Schema.Union([
  Schema.Struct({
    ...contentFields,
    kind: Schema.Literal("compose"),
    subject: Schema.optionalKey(TrimmedString.check(maxLength(998))),
  }),
  Schema.Struct({
    ...contentFields,
    kind: Schema.Literal("forward"),
    forwardedAttachmentIds: Schema.optionalKey(ForwardedAttachmentIds),
    sourceEmailId: SourceEmailId,
  }),
  Schema.Struct({
    ...contentFields,
    kind: Schema.Literal("reply"),
    sourceEmailId: SourceEmailId,
    mode: ReplyMode,
    cc: Schema.optionalKey(Recipients),
    bcc: Schema.optionalKey(Recipients),
  }),
]);

export type PreflightPayload = typeof PreflightPayload.Type;

/** What a send answers. `detached`: a reply that left its conversation. */
export const SentMessage = Schema.Struct({
  ...ok,
  messageId: Schema.String,
  conversationId: Schema.String,
  transportState: Schema.NullOr(TransportState),
  transportError: Schema.NullOr(Schema.String),
  detached: Schema.Boolean,
  /** Files sent as download links (too large to attach). */
  externalizedAttachments: Schema.Number,
});

export type SentMessage = typeof SentMessage.Type;

export const UploadIntent = Schema.Struct({
  id: Schema.String,
  /** A presigned R2 PUT URL. */
  uploadUrl: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
});

export type UploadIntent = typeof UploadIntent.Type;

export const CompletedUpload = Schema.Struct({
  id: Schema.String,
  r2Key: Schema.String,
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
});

export const RecipientSuggestion = Schema.Struct({
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
});

export type RecipientSuggestion = typeof RecipientSuggestion.Type;

/** The message a forward is written from: its files, and what the reader warns about it. */
export const ForwardSource = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  fromAddress: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  subject: Schema.String,
  preview: Schema.String,
  attachments: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      filename: Schema.String,
      size: Schema.Number,
    })
  ),
  security: Schema.NullOr(MessageSecurity),
});

export type ForwardSource = typeof ForwardSource.Type;

export const SavedDraftFile = Schema.Struct({
  /** The composer's asset id, which the saved editor HTML refers to. */
  assetId: Schema.String,
  uploadId: Schema.String,
  disposition: Schema.Literals(["attachment", "inline"]),
  contentId: Schema.NullOr(Schema.String),
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
  /** The signature image this is a copy of, while the editor shows it as one. */
  storedImage: Schema.optionalKey(
    Schema.Struct({ ownerId: Schema.String, contentId: Schema.String })
  ),
});

export type SavedDraftFile = typeof SavedDraftFile.Type;

/** An autosaved composer; `version` counts saves. */
export const SavedDraft = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["compose", "reply", "forward"]),
  sourceEmailId: Schema.NullOr(Schema.String),
  /** Null forwards all source files; an empty selection forwards none. */
  forwardedAttachmentIds: Schema.NullOr(Schema.Array(Schema.String)),
  conversationId: Schema.NullOr(Schema.String),
  replyMode: Schema.NullOr(ReplyMode),
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  replyTo: Schema.NullOr(Schema.String),
  subject: Schema.String,
  bodyText: Schema.String,
  bodyHtml: Schema.NullOr(Schema.String),
  editorHtml: Schema.NullOr(Schema.String),
  attachments: Schema.Array(SavedDraftFile),
  version: Schema.Number,
  updatedAt: Schema.String,
  /** The address a reopened reply or forward is sent from. */
  fromAddress: Schema.optionalKey(Schema.String),
});

export type SavedDraft = typeof SavedDraft.Type;

/** Addresses as typed: a draft may hold ones that aren't valid yet. */
const DraftAddresses = Schema.Array(
  TrimmedString.check(minLength(1), maxLength(320))
).check(maxItems(MAX_MAIL_RECIPIENTS));

const DraftReference = Schema.NullOr(
  Schema.String.check(minLength(1), maxLength(200))
);

export const DraftFile = Schema.Struct({
  assetId: Uuid,
  ...attachmentFields,
}).check(...contentIdRules);

export type DraftFile = typeof DraftFile.Type;

type DraftOrigin = {
  readonly kind: "compose" | "reply" | "forward";
  readonly sourceEmailId?: string | null;
  readonly conversationId?: string | null;
  readonly replyMode?: string | null;
};

/** A save of a draft; fields left out keep their defaults (empty, null). */
export const SaveDraftPayload = Schema.Struct({
  /** The version this save is based on; 0 creates the draft. */
  expectedVersion: NonNegativeInt,
  kind: Schema.Literals(["compose", "reply", "forward"]),
  sourceEmailId: Schema.optionalKey(DraftReference),
  forwardedAttachmentIds: Schema.optionalKey(
    Schema.NullOr(ForwardedAttachmentIds)
  ),
  conversationId: Schema.optionalKey(DraftReference),
  replyMode: Schema.optionalKey(Schema.NullOr(ReplyMode)),
  to: Schema.optionalKey(DraftAddresses),
  cc: Schema.optionalKey(DraftAddresses),
  bcc: Schema.optionalKey(DraftAddresses),
  replyTo: Schema.optionalKey(
    Schema.NullOr(TrimmedString.check(maxLength(320)))
  ),
  subject: Schema.optionalKey(Schema.String.check(maxLength(998))),
  bodyText: Schema.optionalKey(
    Schema.String.check(maxLength(MAX_COMPOSER_TEXT_LENGTH))
  ),
  bodyHtml: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(maxLength(MAX_COMPOSER_HTML_LENGTH)))
  ),
  editorHtml: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(maxLength(MAX_COMPOSER_HTML_LENGTH)))
  ),
  attachments: Schema.optionalKey(
    Schema.Array(DraftFile).check(
      maxItems(MAX_COMPOSER_ATTACHMENT_COUNT),
      uniqueUploads
    )
  ),
  /** Signature images the HTML shows; the draft keeps its own copies. */
  storedImages: Schema.optionalKey(StoredImages),
}).check(
  ruleAt<DraftOrigin>(
    "sourceEmailId",
    (value) => value.kind === "compose" || Boolean(value.sourceEmailId),
    "Replies and forwards name their message"
  ),
  ruleAt<DraftOrigin>(
    "conversationId",
    (value) => value.kind !== "reply" || Boolean(value.conversationId),
    "Replies name their conversation"
  ),
  ruleAt<DraftOrigin>(
    "replyMode",
    (value) => value.kind !== "reply" || Boolean(value.replyMode),
    "Replies name their reply mode"
  )
);

export type SaveDraftPayload = typeof SaveDraftPayload.Type;

/** PUT /drafts/:id when another window saved first: the draft as it is now. */
export const DraftChanged = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literal("DRAFT_CHANGED"),
    message: Schema.String,
  }),
  draft: Schema.NullOr(SavedDraft),
}).pipe(HttpApiSchema.status(409));

export type DraftChanged = typeof DraftChanged.Type;

const MailboxQuery = { mailboxId: Schema.String.check(minLength(1)) };

const intFromString = (min: number, max: number) =>
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(min),
    Schema.isLessThanOrEqualTo(max)
  );

const send = { allOf: [MAIL_SEND_SCOPE] };
const read = { allOf: [MAIL_READ_SCOPE] };

/**
 * Sending (new, reply, forward, send again), the forward's source, attachment
 * preflight, composer uploads (presigned R2), recipient suggestions and
 * drafts. Draft files (images) stay on Hono: they are binary.
 */
/** 201 for a new message; 200 when its request id was sent already (a replay). */
const sentOrReplayed = [
  SentMessage.pipe(HttpApiSchema.status(201)),
  SentMessage.pipe(HttpApiSchema.status(200)),
];

export class ComposeGroup extends HttpApiGroup.make("compose")
  .add(
    HttpApiEndpoint.post("send", "/api/mail/messages", {
      payload: ComposePayload,
      success: sentOrReplayed,
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("reply", "/api/mail/messages/:id/replies", {
      params: { id: Schema.String },
      payload: ReplyPayload,
      success: sentOrReplayed,
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("forward", "/api/mail/messages/:id/forward", {
      params: { id: Schema.String },
      payload: ForwardPayload,
      success: sentOrReplayed,
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("sendAgain", "/api/mail/messages/:id/send-again", {
      params: { id: Schema.String },
      query: MailboxQuery,
      success: Schema.Struct({
        ...ok,
        messageId: Schema.String,
        transportState: Schema.NullOr(TransportState),
        transportError: Schema.NullOr(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.get(
      "forwardSource",
      "/api/mail/messages/:id/forward-source",
      {
        params: { id: Schema.String },
        query: MailboxQuery,
        success: Schema.Struct({ ...ok, message: ForwardSource }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, read),
    HttpApiEndpoint.post("preflight", "/api/mail/attachment-preflight", {
      payload: PreflightPayload,
      success: Schema.Struct({
        ...ok,
        externalizedAttachments: Schema.Number,
        linkedForwardedIds: Schema.Array(Schema.String),
        linkedUploadIds: Schema.Array(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("createUpload", "/api/mail/uploads", {
      query: MailboxQuery,
      payload: Schema.Struct({
        filename: TrimmedString.check(minLength(1), maxLength(255)),
        contentType: TrimmedString.check(minLength(1), maxLength(255)),
        size: PositiveInt.check(
          Schema.isLessThanOrEqualTo(MAX_COMPOSER_ATTACHMENT_BYTES)
        ),
      }),
      success: Schema.Struct({ ...ok, upload: UploadIntent }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("completeUpload", "/api/mail/uploads/:id/complete", {
      params: { id: UploadId },
      query: MailboxQuery,
      success: Schema.Struct({ ...ok, upload: CompletedUpload }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.delete("discardUpload", "/api/mail/uploads/:id", {
      params: { id: UploadId },
      query: MailboxQuery,
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.get(
      "recipientSuggestions",
      "/api/mail/mailboxes/:id/recipient-suggestions",
      {
        params: { id: Schema.String },
        query: {
          q: Schema.optionalKey(TrimmedString.check(maxLength(200))),
          limit: Schema.optionalKey(intFromString(1, 12)),
        },
        success: Schema.Struct({
          ...ok,
          suggestions: Schema.Array(RecipientSuggestion),
        }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, read),
    HttpApiEndpoint.get("drafts", "/api/mail/drafts", {
      query: MailboxQuery,
      success: Schema.Struct({
        ...ok,
        drafts: Schema.Array(SavedDraft),
        version: Schema.Number,
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.get("draft", "/api/mail/drafts/:id", {
      params: { id: DraftId },
      query: MailboxQuery,
      success: Schema.Struct({ ...ok, draft: SavedDraft }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.put("saveDraft", "/api/mail/drafts/:id", {
      params: { id: DraftId },
      query: MailboxQuery,
      payload: SaveDraftPayload,
      success: Schema.Struct({ ...ok, draft: SavedDraft }),
      error: [...ApiFailure, DraftChanged],
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.post("discardDrafts", "/api/mail/drafts/discard", {
      query: MailboxQuery,
      payload: Schema.Struct({
        drafts: Schema.Array(
          Schema.Struct({ id: DraftId, version: PositiveInt })
        ).check(minItems(1), maxItems(MAX_DRAFTS_PER_USER)),
      }),
      success: Schema.Struct({
        ...ok,
        discarded: Schema.Array(Schema.String),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, send),
    HttpApiEndpoint.delete("deleteDraft", "/api/mail/drafts/:id", {
      params: { id: DraftId },
      query: {
        ...MailboxQuery,
        version: Schema.optionalKey(intFromString(1, Number.MAX_SAFE_INTEGER)),
      },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, send)
  )
  .middleware(Authenticated) {}
