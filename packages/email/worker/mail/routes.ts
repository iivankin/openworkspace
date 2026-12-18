import {
  oauthScope,
  zValidator,
  requireAuthWith,
  apiError,
  normalizeAddress,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { waitUntil } from "cloudflare:workers";
import { Hono } from "hono";
import type { Context, ErrorHandler } from "hono";
import { z } from "zod";

import { attachmentPreview } from "../../shared/attachment-preview";
import {
  baseSubject,
  EmailSizeLimitError,
  isComposerInlineImageContentType,
} from "../../shared/mail";
import { MAIL_READ_SCOPE } from "../../shared/permissions";
import { mailboxKind } from "../db/mailboxes";
import { mailboxStub } from "../mailbox";
import type { MailboxDO } from "../mailbox";
import { isRetentionFolder } from "../mailbox/retention";
import type { Email } from "../mailbox/schema";
import type { ConversationPage, ListEmail } from "../mailbox/support";
import { accessibleMailbox, mailAccessCompanion } from "./access";
import type { MailboxListRow } from "./access";
import { autoReplyRoutes } from "./auto-reply-routes";
import { BIMI_LOGO_HEADERS, bimiLogoPath, bimiObjectKey } from "./bimi";
import { mayOrganizeMailbox } from "./capabilities";
import { encodeConversationCursor } from "./conversation-cursor";
import { mailDraftRoutes } from "./draft-routes";
import type { SenderHistory } from "./message-security";
import { emailListKey, emailSecurity, senderStatus } from "./message-view";
import type { MessageSafetyContext } from "./message-view";
import { ComposerAttachmentLimitError } from "./outbound";
import { separateHtmlQuote } from "./outbound-content";
import { OutgoingRequestConflictError } from "./outbound-service";
import { OutgoingContextError } from "./outgoing-context";
import { participantLabels } from "./participants";
import { signR2GetUrl } from "./r2-presigned-urls";
import { buildReplyPlan } from "./reply-plan";
import { mailboxQuerySchema } from "./schemas";
import type { WorkspaceIdentity } from "./security-settings";
import { storedSenderIntel } from "./sender-intel";
import { signatureRoutes } from "./signature-routes";
import { officePreviewKey } from "./storage-keys";
import { UploadValidationError } from "./uploads";

function mediaType(contentType: string) {
  return contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/**
 * The range R2 returned. Its runtime object can carry every key of R2Range
 * with the unused ones undefined (`{ offset, length, suffix: undefined }`),
 * so it is parsed rather than narrowed with `in`.
 */
const returnedRangeSchema = z.union([
  z.object({ suffix: z.number() }),
  z.object({
    offset: z.number().optional(),
    length: z.number().optional(),
  }),
]);

function returnedObjectRange(object: R2ObjectBody, totalBytes: number) {
  if (!object.range) return { offset: 0, length: totalBytes };
  const range = returnedRangeSchema.parse(object.range);

  if ("suffix" in range) {
    const length = Math.min(range.suffix, totalBytes);

    return { offset: totalBytes - length, length };
  }

  const offset = range.offset ?? 0;
  const available = Math.max(0, totalBytes - offset);
  const length = Math.min(range.length ?? available, available);

  return { offset, length };
}

function storedObjectResponse(input: {
  object: R2ObjectBody;
  contentType: string;
  contentDisposition: string;
  totalBytes: number;
  rangeRequested: boolean;
}) {
  const { object } = input;
  const returnedRange = returnedObjectRange(object, input.totalBytes);

  const headers = new Headers({
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "content-disposition": input.contentDisposition,
    "content-length": String(returnedRange.length),
    "content-type": input.contentType,
    "x-content-type-options": "nosniff",
  });

  if (!input.rangeRequested || !object.range) {
    return new Response(object.body, { headers });
  }

  headers.set(
    "content-range",
    `bytes ${returnedRange.offset}-${returnedRange.offset + returnedRange.length - 1}/${input.totalBytes}`
  );

  return new Response(object.body, { status: 206, headers });
}

function getStoredObject(
  bucket: R2Bucket,
  key: string,
  range: string | undefined
) {
  return range
    ? bucket.get(key, { range: new Headers({ range }) })
    : bucket.get(key);
}

/** Our own route for a BIMI logo, when DMARC allowed one for this message. */
export function senderLogoUrl(email: ListEmail) {
  const bimi =
    email.direction === "incoming"
      ? storedSenderIntel(email.senderIntelJson)?.bimi
      : null;

  return bimi?.status === "ok" ? bimiLogoPath(bimi.domain) : null;
}

export function messagePreview(email: ListEmail) {
  const from = email.fromJson[0] ?? { address: "unknown@invalid", name: null };

  return {
    id: email.id,
    conversationId: email.conversationId,
    fromAddress: from.address,
    fromName: from.name,
    subject: email.subject,
    preview: email.preview,
  };
}

function toMessageSummary(email: ListEmail) {
  return {
    ...messagePreview(email),
    direction: email.direction,
    toAddresses: email.toJson.map((item) => item.address),
    ccAddresses: email.ccJson.map((item) => item.address),
    bccAddresses: email.bccJson.map((item) => item.address),
    replyToAddresses: email.replyToJson.map((item) => item.address),
    transportState: email.transportState,
    transportError: email.transportError,
    deliveryStatuses: email.deliveryStatusJson,
    timelineAt: email.timelineAt,
    senderLogoUrl: senderLogoUrl(email),
  };
}

/** The workspace mailing list a received copy came through, if any. */
function workspaceListAddress(email: Email) {
  return email.direction === "incoming" &&
    email.listPostAddress &&
    email.envelopeTo &&
    normalizeAddress(email.envelopeTo) === email.listPostAddress
    ? email.listPostAddress
    : null;
}

export function toMessageDetail(
  email: Email,
  ownAddresses: readonly string[],
  identity: WorkspaceIdentity,
  history: Record<string, SenderHistory>,
  safety: MessageSafetyContext,
  bodyHtml: string | null,
  readReceipt: {
    isRead: boolean;
    viewedBy: {
      userId: string;
      name: string;
      readAt: Date;
    }[];
  }
) {
  return {
    ...toMessageSummary(email),
    bodyText: email.bodyText,
    quotedText: email.quotedText,
    hasSeparateHtmlQuote: Boolean(separateHtmlQuote(email)),
    bodyHtml,
    aiClassification: email.aiClassificationJson,
    security: emailSecurity(email, identity, history, safety),
    sender: senderStatus(email, safety),
    listId: email.listId,
    viaList: workspaceListAddress(email),
    unsubscription: safety.unsubscriptions[emailListKey(email) ?? ""] ?? null,
    reported: email.reportLabel !== null,
    screening: email.screeningJson,
    senderIntel:
      email.direction === "incoming"
        ? storedSenderIntel(email.senderIntelJson)
        : null,
    // "Show original" explains how received mail got here.
    hasOriginal: email.direction === "incoming" && Boolean(email.rawMimeR2Key),
    attachments: email.attachmentsJson.map((file) => ({
      id: file.id,
      filename: file.filename,
      contentType: file.contentType,
      size: file.size,
      contentId: file.contentId,
      disposition: file.disposition,
      pdfPreviewStatus: file.pdfPreviewStatus ?? null,
    })),
    replyPlan: buildReplyPlan(ownAddresses, email),
    ...readReceipt,
  };
}

/**
 * Who a row is with, by the latest message's people; those it names by
 * address only take the names their own mail in the thread gave
 * (`senderNames`).
 */
function conversationLabel(
  ownAddress: string,
  latest: ListEmail,
  senderNames: Record<string, string>
) {
  const labels = participantLabels(
    [...latest.fromJson, ...latest.toJson, ...latest.ccJson].map(
      (participant) => ({
        address: participant.address,
        name:
          participant.name?.trim() ||
          senderNames[participant.address.toLowerCase()] ||
          null,
      })
    ),
    ownAddress
  );

  if (!labels.length) {
    return (
      latest.fromJson[0]?.name ||
      latest.fromJson[0]?.address ||
      "Unknown sender"
    );
  }

  if (labels.length <= 3) return labels.join(", ");

  return `${labels.slice(0, 3).join(", ")} +${labels.length - 3}`;
}

function conversationSubject(subject: string) {
  return baseSubject(subject) || "(no subject)";
}

function outboundTransportState(email: Email) {
  if (email.transportState === "received") {
    throw new Error("Outgoing message has an inbound transport state");
  }

  return email.transportState;
}

/** Where permanently deleted conversations are: nowhere. */
export function deletedPlaces(conversationIds: readonly string[]) {
  return conversationIds.map((id) => ({
    from: id,
    conversationId: id,
    folder: null,
    left: true,
  }));
}

/** Keeps `work` running after the response; failures are only logged. */
export function runInBackground(work: Promise<unknown>) {
  waitUntil(
    work.catch((error) => console.error("Background work failed", error))
  );
}

/** What a send answers (the compose handlers). */
export function outgoingResponse(email: Email, detached: boolean) {
  return {
    ok: true as const,
    messageId: email.id,
    conversationId: email.conversationId,
    transportState: outboundTransportState(email),
    transportError: email.transportError,
    detached,
    externalizedAttachments: email.attachmentsJson.filter(
      (file) => file.delivery === "download_link"
    ).length,
  };
}

/** The mail routes' `onError`: what sending and uploading refuse, else thrown on. */
const outgoingError: ErrorHandler<AppEnv> = (error, c) => {
  if (error instanceof EmailSizeLimitError) {
    return apiError(c, 413, "TOO_LARGE", error.message);
  }

  if (
    error instanceof ComposerAttachmentLimitError ||
    error instanceof UploadValidationError
  ) {
    return apiError(c, 400, "BAD_REQUEST", error.message);
  }

  if (error instanceof OutgoingRequestConflictError) {
    return apiError(c, 409, "CONFLICT", error.message);
  }

  if (error instanceof OutgoingContextError) {
    return apiError(c, error.status, error.code, error.message);
  }

  throw error;
};

/**
 * GET /mailboxes without `ok`. Each mailbox's `version` is the change
 * counter its `unreadCount` reflects; see `update:<version>`. Whether this
 * request may organize each one (capabilities.ts) is its `canOrganize`, so
 * the app hides what the Worker would refuse.
 */
export function mailboxListView(c: Context<AppEnv>, rows: MailboxListRow[]) {
  return {
    mailboxes: rows.map(
      ({
        ownerUserId,
        isPrimary: _isPrimary,
        signatureUserId,
        signatureMailboxId,
        signatureHtml,
        signatureUseOnNew,
        signatureUseOnReply,
        ...mailbox
      }) => {
        const signatureOwnerId = signatureUserId ?? signatureMailboxId;

        return {
          ...mailbox,
          kind: mailboxKind(ownerUserId),
          /** Its folders, rules and AI sorting (capabilities.ts). */
          canOrganize: mayOrganizeMailbox(c, { ownerUserId }),
          /** The signature sending from here adds (signatures.ts), if any. */
          signature:
            signatureOwnerId && signatureHtml !== null
              ? {
                  ownerId: signatureOwnerId,
                  html: signatureHtml,
                  useOnNew: signatureUseOnNew ?? true,
                  useOnReply: signatureUseOnReply ?? true,
                }
              : null,
        };
      }
    ),
  };
}

/** GET /mailboxes/:id/folders without `ok`. */
export function folderListView(view: ReturnType<MailboxDO["folderView"]>) {
  return {
    version: view.version,
    folders: view.folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      kind: folder.kind,
      systemType: folder.systemType,
      /** The folder's place in the mailbox's one order; Inbox is 0. */
      sortOrder: folder.sortOrder,
      totalCount: folder.totalCount,
      unreadCount: folder.unreadCount,
      /** Days mail stays in Trash or Spam before it is deleted; null keeps it. */
      retentionDays: isRetentionFolder(folder.systemType)
        ? view.retention[folder.systemType]
        : null,
    })),
  };
}

const NO_DELIVERY_STATUSES: Email["deliveryStatusJson"] = [];

/**
 * A Drafts folder row, in a conversation row's shape. A reply draft stands
 * for its conversation, which the row opens; a new message or forward is its
 * own row (`conversationId` is the draft's id) and opens the composer.
 */
function draftRowView(
  draft: ConversationPage["drafts"][number],
  mailboxAddress: string
) {
  const conversationId =
    draft.kind === "reply" && draft.conversationId
      ? draft.conversationId
      : draft.id;

  const recipients =
    draft.to.length || draft.cc.length ? [...draft.to, ...draft.cc] : draft.bcc;

  const labels = participantLabels(
    recipients.map((address) => ({ address, name: null })),
    mailboxAddress
  );

  return {
    id: draft.id,
    conversationId,
    direction: "outgoing" as const,
    fromAddress: draft.sender?.address ?? mailboxAddress,
    fromName: draft.sender?.displayName ?? null,
    toAddresses: draft.to,
    ccAddresses: draft.cc,
    bccAddresses: draft.bcc,
    replyToAddresses: draft.replyTo ? [draft.replyTo] : [],
    subject: conversationSubject(draft.subject),
    preview: draft.preview,
    searchMatch: null,
    transportState: null,
    transportError: null,
    deliveryStatuses: NO_DELIVERY_STATUSES,
    timelineAt: draft.updatedAt,
    senderLogoUrl: null,
    conversationLabel: labels.length
      ? labels.slice(0, 3).join(", ")
      : (recipients[0] ?? "(no recipients)"),
    messageCount: 1,
    unreadCount: 0,
    isUnread: false,
    hasIncoming: false,
    draft: true,
    draftId: draft.id,
    draftVersion: draft.version,
  };
}

/** GET /conversations without `ok`. */
export function conversationPageView(
  page: NonNullable<ReturnType<MailboxDO["listConversations"]>>,
  mailboxAddress: string
) {
  return {
    version: page.version,
    conversations: [
      ...page.items.map((item) => ({
        ...toMessageSummary(item.email),
        searchMatch: item.searchMatch,
        subject: conversationSubject(item.email.subject),
        conversationLabel: conversationLabel(
          mailboxAddress,
          item.email,
          item.senderNames
        ),
        messageCount: item.messageCount,
        unreadCount: item.unreadCount,
        isUnread: item.unreadCount > 0,
        hasIncoming: item.hasIncoming,
        hasOutgoing: item.hasOutgoing,
        mailboxState: item.mailboxState,
        folderId: item.folderId,
        /** The caller has a reply draft here; shown as "Draft". */
        draft: item.hasDraft,
        /** Set on Drafts folder rows only: the draft the row is. */
        draftId: null,
        draftVersion: null,
      })),
      ...page.drafts.map((draft) => draftRowView(draft, mailboxAddress)),
    ],
    nextCursor: page.next ? encodeConversationCursor(page.next) : null,
  };
}

export const mailRoutes = new Hono<AppEnv>()
  .use("*", requireAuthWith(mailAccessCompanion))
  .get("/mailboxes/:id/realtime", oauthScope(MAIL_READ_SCOPE), async (c) => {
    if (c.get("authKind") !== "session") {
      return apiError(
        c,
        401,
        "UNAUTHORIZED",
        "A browser session is required for realtime updates"
      );
    }

    const origin = c.req.header("origin");

    if (!origin || origin !== new URL(c.req.url).origin) {
      return apiError(c, 403, "FORBIDDEN", "Cross-origin WebSocket rejected");
    }

    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return apiError(c, 426, "UPGRADE_REQUIRED", "WebSocket upgrade required");
    }

    const mailboxId = c.req.param("id");
    const user = c.get("user");

    if (!(await accessibleMailbox(c, mailboxId, "read"))) {
      return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
    }

    const headers = new Headers(c.req.raw.headers);
    // Only the Worker's JMAP stream may ask for a socket nothing re-checks.
    headers.delete("x-openworkspace-jmap");
    headers.set("x-openworkspace-user-id", user.id);
    headers.set("x-openworkspace-session-id", c.get("sessionId"));
    headers.set(
      "x-openworkspace-session-token-hash",
      c.get("sessionTokenHash")
    );
    headers.set(
      "x-openworkspace-visibility",
      c.req.query("visibility") === "hidden" ? "hidden" : "visible"
    );

    return mailboxStub(c.env, mailboxId).fetch(
      new Request(c.req.raw, { headers })
    );
  })
  .get("/bimi/:domain", oauthScope(MAIL_READ_SCOPE), async (c) => {
    const domain = c.req.param("domain").toLocaleLowerCase();

    if (
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(
        domain
      )
    ) {
      return apiError(c, 400, "BAD_REQUEST", "Domain is invalid");
    }

    const object = await c.env.MAIL_STORAGE.get(bimiObjectKey(domain));

    if (
      !object ||
      object.customMetadata?.status !== "ok" ||
      object.size === 0
    ) {
      return apiError(c, 404, "NOT_FOUND", "No logo for this domain");
    }

    return new Response(object.body, { headers: BIMI_LOGO_HEADERS });
  })
  .get(
    "/messages/:messageId/original",
    oauthScope(MAIL_READ_SCOPE),
    zValidator("query", mailboxQuerySchema),
    async (c) => {
      const { mailboxId } = c.req.valid("query");

      if (!(await accessibleMailbox(c, mailboxId, "read"))) {
        return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
      }

      const messageId = c.req.param("messageId");
      const key = await mailboxStub(c.env, mailboxId).getRawMimeKey(messageId);

      if (!key) {
        return apiError(c, 404, "NOT_FOUND", "Original message not found");
      }

      const requestedRange = c.req.header("range");

      const object = await getStoredObject(
        c.env.MAIL_STORAGE,
        key,
        requestedRange
      );

      if (!object) {
        return apiError(c, 404, "NOT_FOUND", "Original message is missing");
      }

      return storedObjectResponse({
        object,
        contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(`${messageId}.eml`)}`,
        contentType: "text/plain; charset=utf-8",
        totalBytes: object.size,
        rangeRequested: Boolean(requestedRange),
      });
    }
  )
  .get(
    "/messages/:messageId/attachments/:attachmentId",
    oauthScope(MAIL_READ_SCOPE),
    zValidator("query", mailboxQuerySchema),
    async (c) => {
      const { mailboxId } = c.req.valid("query");

      if (!(await accessibleMailbox(c, mailboxId, "read"))) {
        return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
      }

      const file = await mailboxStub(c.env, mailboxId).getAttachment(
        c.req.param("messageId"),
        c.req.param("attachmentId")
      );

      if (!file) return apiError(c, 404, "NOT_FOUND", "Attachment not found");
      const requestedRange = c.req.header("range");

      const object = await getStoredObject(
        c.env.MAIL_STORAGE,
        file.r2Key,
        requestedRange
      );

      if (!object) {
        return apiError(c, 404, "NOT_FOUND", "Attachment data is missing");
      }

      return storedObjectResponse({
        object,
        contentType: file.contentType,
        contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        totalBytes: file.size,
        rangeRequested: Boolean(requestedRange),
      });
    }
  )
  .get(
    "/messages/:messageId/attachments/:attachmentId/preview",
    oauthScope(MAIL_READ_SCOPE),
    zValidator("query", mailboxQuerySchema),
    async (c) => {
      const { mailboxId } = c.req.valid("query");

      if (!(await accessibleMailbox(c, mailboxId, "read"))) {
        return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
      }

      const file = await mailboxStub(c.env, mailboxId).getAttachment(
        c.req.param("messageId"),
        c.req.param("attachmentId")
      );

      if (!file) return apiError(c, 404, "NOT_FOUND", "Attachment not found");
      const preview = attachmentPreview(file);

      if (!preview) {
        return apiError(
          c,
          422,
          "BAD_REQUEST",
          "Preview is not available for this file"
        );
      }

      if (file.pdfPreviewStatus === "pending") {
        return apiError(c, 409, "NOT_READY", "Preview is being generated");
      }

      if (file.pdfPreviewStatus === "failed") {
        return apiError(
          c,
          422,
          "UNAVAILABLE",
          "Preview could not be generated"
        );
      }

      const requestedRange = c.req.header("range");

      const previewKey =
        file.pdfPreviewStatus === "ready"
          ? officePreviewKey(file.r2Key)
          : file.r2Key;

      const object = await getStoredObject(
        c.env.MAIL_STORAGE,
        previewKey,
        requestedRange
      );

      if (!object) {
        return apiError(c, 404, "NOT_FOUND", "Attachment data is missing");
      }

      const response = storedObjectResponse({
        object,
        contentType: preview.contentType,
        contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(file.pdfPreviewStatus === "ready" ? `${file.filename}.pdf` : file.filename)}`,
        totalBytes: object.size,
        rangeRequested: Boolean(requestedRange),
      });

      response.headers.set("cross-origin-resource-policy", "same-origin");
      response.headers.set("content-security-policy", "frame-ancestors 'self'");

      return response;
    }
  )
  .get(
    "/messages/:messageId/attachments/:attachmentId/download-url",
    oauthScope(MAIL_READ_SCOPE),
    zValidator("query", mailboxQuerySchema),
    async (c) => {
      const { mailboxId } = c.req.valid("query");

      if (!(await accessibleMailbox(c, mailboxId, "read"))) {
        return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
      }

      const file = await mailboxStub(c.env, mailboxId).getAttachment(
        c.req.param("messageId"),
        c.req.param("attachmentId")
      );

      if (!file) return apiError(c, 404, "NOT_FOUND", "Attachment not found");

      if (!(await c.env.MAIL_STORAGE.head(file.r2Key))) {
        return apiError(c, 404, "NOT_FOUND", "Attachment data is missing");
      }

      const download = await signR2GetUrl({
        env: c.env,
        r2Key: file.r2Key,
      });

      return c.json({
        ok: true as const,
        attachment: {
          id: file.id,
          filename: file.filename,
          contentType: file.contentType,
          size: file.size,
          url: download.url,
          expiresAt: download.expiresAt,
        },
      });
    }
  )
  .get(
    "/messages/:messageId/attachments/:attachmentId/inline",
    oauthScope(MAIL_READ_SCOPE),
    zValidator("query", mailboxQuerySchema),
    async (c) => {
      const { mailboxId } = c.req.valid("query");

      if (!(await accessibleMailbox(c, mailboxId, "read"))) {
        return apiError(c, 403, "FORBIDDEN", "Mailbox access is required");
      }

      const file = await mailboxStub(c.env, mailboxId).getAttachment(
        c.req.param("messageId"),
        c.req.param("attachmentId")
      );

      const contentType = file ? mediaType(file.contentType) : "";

      if (!file?.contentId || !isComposerInlineImageContentType(contentType)) {
        return apiError(c, 404, "NOT_FOUND", "Inline image not found");
      }

      const object = await c.env.MAIL_STORAGE.get(file.r2Key);

      if (!object) {
        return apiError(c, 404, "NOT_FOUND", "Inline image data is missing");
      }

      return new Response(object.body, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          "content-type": contentType,
          "cross-origin-resource-policy": "same-origin",
          "x-content-type-options": "nosniff",
        },
      });
    }
  )
  .route("/drafts", mailDraftRoutes)
  .route("/", signatureRoutes)
  .route("/", autoReplyRoutes)
  .onError(outgoingError);
