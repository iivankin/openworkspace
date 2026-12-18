import { emailSchema } from "@open-workspace/core/module";
import { z } from "zod";

import {
  mailboxStates,
  MAX_COMPOSER_ATTACHMENT_COUNT,
  MAX_COMPOSER_HTML_LENGTH,
  MAX_COMPOSER_TEXT_LENGTH,
  MAX_MAIL_RECIPIENTS,
  replyActionModes,
} from "../../shared/mail";
import { dedupeRecipientFields, recipientCount } from "./recipients";

export const retentionFolderSchema = z.enum(["trash", "spam"]);

export const mailboxQuerySchema = z.object({
  mailboxId: z.string().min(1),
});

export const remoteProxyQuerySchema = mailboxQuerySchema.extend({
  /** From the conversation response (`remoteTokens`, for this `url`); see remote-token.ts. */
  token: z.string().min(1).max(512),
  url: z.string().trim().min(1).max(4096),
});

export const mailboxStateSchema = z.enum(mailboxStates);

export const uploadIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^upl_[a-f0-9]{32}$/u, "Attachment upload id is invalid");

const contentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/u, "Content ID is invalid");

const outboundAttachmentSchema = z
  .object({
    uploadId: uploadIdSchema,
    disposition: z.enum(["attachment", "inline"]).default("attachment"),
    contentId: contentIdSchema.optional(),
  })
  .superRefine((attachment, context) => {
    if (attachment.disposition === "inline" && !attachment.contentId) {
      context.addIssue({
        code: "custom",
        path: ["contentId"],
        message: "Inline attachments require a content ID",
      });
    }

    if (attachment.disposition === "attachment" && attachment.contentId) {
      context.addIssue({
        code: "custom",
        path: ["contentId"],
        message: "Regular attachments cannot have a content ID",
      });
    }
  });

/** Saved images (a signature's) a body shows by `cid:`, by owner and content id. */
export const storedImageRefSchema = z.object({
  ownerId: z.string().min(1).max(80),
  contentId: contentIdSchema,
});

const storedImagesSchema = z
  .array(storedImageRefSchema)
  .max(MAX_COMPOSER_ATTACHMENT_COUNT)
  .default([]);

export const outboundMessageContentFields = {
  bodyText: z.string().max(500_000).default(""),
  /**
   * Appends the signature that applies: the team address's, or the sender's
   * own for their own mailbox. For API and MCP callers; the web app puts the
   * signature in its editor instead.
   */
  includeSignature: z.boolean().optional(),
  /**
   * Saved images (a signature's) the body shows by `cid:`, sent inline
   * without uploading them again.
   */
  storedImages: storedImagesSchema,
  bodyHtml: z.string().max(1_000_000).optional(),
  attachments: z
    .array(outboundAttachmentSchema)
    .max(MAX_COMPOSER_ATTACHMENT_COUNT)
    .default([])
    .refine(
      (attachments) =>
        new Set(attachments.map((file) => file.uploadId)).size ===
        attachments.length,
      { message: "Duplicate attachment uploads are not allowed" }
    )
    .refine(
      (attachments) => {
        const contentIds = attachments.flatMap((file) =>
          file.contentId ? [file.contentId.toLocaleLowerCase("en-US")] : []
        );

        return new Set(contentIds).size === contentIds.length;
      },
      { message: "Duplicate attachment content IDs are not allowed" }
    ),
};

const hasMessageContent = (value: {
  bodyText: string;
  bodyHtml?: string;
  attachments: readonly unknown[];
}) =>
  Boolean(
    value.bodyText.trim() || value.bodyHtml?.trim() || value.attachments.length
  );

const missingMessageBody = {
  path: ["bodyText"],
  message: "Add text or a file to the message before sending",
};

const outboundContentFields = {
  mailboxId: z.string().min(1),
  ...outboundMessageContentFields,
};

const draftIdSchema = z
  .string()
  .regex(/^drf_[A-Za-z0-9-]{8,64}$/u, "Draft id is invalid");

const outboundRequestFields = {
  requestId: z.uuid(),
  /** The sender's draft of this message, deleted once it is accepted. */
  draftId: draftIdSchema.optional(),
  draftVersion: z.number().int().positive().optional(),
  ...outboundContentFields,
};

export const outboundRecipientFields = {
  to: z.array(emailSchema).max(MAX_MAIL_RECIPIENTS).default([]),
  cc: z.array(emailSchema).max(MAX_MAIL_RECIPIENTS).default([]),
  bcc: z.array(emailSchema).max(MAX_MAIL_RECIPIENTS).default([]),
};

export const composeSchema = z
  .object({
    ...outboundRequestFields,
    ...outboundRecipientFields,
    replyTo: emailSchema.optional(),
    subject: z.string().trim().max(998).default(""),
  })
  .transform((value) => ({
    ...value,
    ...dedupeRecipientFields(value),
  }))
  .refine(hasMessageContent, missingMessageBody)
  .refine((value) => recipientCount(value) > 0, {
    message: "Add at least one recipient in To, Cc, or Bcc",
  })
  .refine((value) => recipientCount(value) <= MAX_MAIL_RECIPIENTS, {
    message: `An email can have at most ${MAX_MAIL_RECIPIENTS} recipients across To, Cc, and Bcc`,
  });

export const replySchema = z
  .object({
    ...outboundRequestFields,
    mode: z.enum(replyActionModes),
    cc: z.array(emailSchema).max(MAX_MAIL_RECIPIENTS).optional(),
    bcc: z.array(emailSchema).max(MAX_MAIL_RECIPIENTS).optional(),
  })
  .refine(hasMessageContent, missingMessageBody);

export const forwardedAttachmentIdsSchema = z.array(z.string().min(1).max(255));

export const forwardSchema = z
  .object({
    forwardedAttachmentIds: forwardedAttachmentIdsSchema.optional(),
    ...outboundRequestFields,
    ...outboundRecipientFields,
    replyTo: emailSchema.optional(),
  })
  .transform((value) => ({
    ...value,
    ...dedupeRecipientFields(value),
  }))
  .refine((value) => recipientCount(value) > 0, {
    message: "Add at least one recipient in To, Cc, or Bcc",
  })
  .refine((value) => recipientCount(value) <= MAX_MAIL_RECIPIENTS, {
    message: `An email can have at most ${MAX_MAIL_RECIPIENTS} recipients across To, Cc, and Bcc`,
  });

/** Addresses as typed: a draft may hold ones that aren't valid yet. */
const draftAddressesSchema = z
  .array(z.string().trim().min(1).max(320))
  .max(MAX_MAIL_RECIPIENTS)
  .default([]);

const draftReferenceSchema = z
  .string()
  .min(1)
  .max(200)
  .nullable()
  .default(null);

/** A composer file a draft keeps, named by its upload; the server adds the rest. */
const draftAttachmentsSchema = z
  .array(z.object({ assetId: z.uuid() }).and(outboundAttachmentSchema))
  .max(MAX_COMPOSER_ATTACHMENT_COUNT)
  .default([])
  .refine(
    (attachments) =>
      new Set(attachments.map((file) => file.uploadId)).size ===
      attachments.length,
    { message: "Duplicate attachment uploads are not allowed" }
  );

// A draft row stays well under the Durable Object's 2 MB value limit even
// when every character takes three UTF-8 bytes.
export const saveDraftSchema = z
  .object({
    /** The version this save is based on; 0 creates the draft. */
    expectedVersion: z.number().int().nonnegative(),
    kind: z.enum(["compose", "reply", "forward"]),
    sourceEmailId: draftReferenceSchema,
    forwardedAttachmentIds: forwardedAttachmentIdsSchema
      .nullable()
      .default(null),
    conversationId: draftReferenceSchema,
    replyMode: z.enum(replyActionModes).nullable().default(null),
    to: draftAddressesSchema,
    cc: draftAddressesSchema,
    bcc: draftAddressesSchema,
    replyTo: z.string().trim().max(320).nullable().default(null),
    subject: z.string().max(998).default(""),
    bodyText: z.string().max(MAX_COMPOSER_TEXT_LENGTH).default(""),
    bodyHtml: z.string().max(MAX_COMPOSER_HTML_LENGTH).nullable().default(null),
    editorHtml: z
      .string()
      .max(MAX_COMPOSER_HTML_LENGTH)
      .nullable()
      .default(null),
    attachments: draftAttachmentsSchema,
    /** Signature images the HTML shows; the draft keeps its own copies. */
    storedImages: storedImagesSchema,
  })
  .refine((value) => value.kind === "compose" || value.sourceEmailId, {
    path: ["sourceEmailId"],
    message: "Replies and forwards name their message",
  })
  .refine((value) => value.kind !== "reply" || value.conversationId, {
    path: ["conversationId"],
    message: "Replies name their conversation",
  })
  .refine((value) => value.kind !== "reply" || value.replyMode, {
    path: ["replyMode"],
    message: "Replies name their reply mode",
  });
