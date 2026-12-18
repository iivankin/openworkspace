/**
 * A composer's files as its Model holds them, and the pure steps that change
 * them. The uploads themselves (presigned R2 PUTs with progress) are the
 * `ComposerUploads` service's (uploads.ts): its Commands report back here.
 *
 * The editor bookmarks every file in the text, so the files a message holds
 * are the ones its text refers to (`shown`), and undo brings a removed one
 * back: `held` keeps every file a step of undo could bring back.
 */
import { Equal, Schema } from "effect";

import {
  composerAttachmentLimitError,
  EMAIL_SERVICE_MAX_BYTES,
  isComposerInlineImageContentType,
} from "../../../shared/mail.ts";

export const FileIntent = Schema.Literals(["attachment", "inline"]);

export type FileIntent = typeof FileIntent.Type;

export const ComposerFile = Schema.Struct({
  id: Schema.String,
  uploadId: Schema.NullOr(Schema.String),
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
  intent: FileIntent,
  contentId: Schema.NullOr(Schema.String),
  previewUrl: Schema.NullOr(Schema.String),
  status: Schema.Literals(["uploading", "uploaded", "error"]),
  error: Schema.NullOr(Schema.String),
  /** 0..1 while uploading. */
  progress: Schema.Number,
});

export type ComposerFile = typeof ComposerFile.Type;

/** A forwarded message's file, sent from the original. */
export const ForwardedFile = Schema.Struct({
  id: Schema.String,
  filename: Schema.String,
  size: Schema.Number,
});

export type ForwardedFile = typeof ForwardedFile.Type;

export const ComposerFiles = Schema.Struct({
  /** Every file still held, those removed but kept for undo included. */
  held: Schema.Array(ComposerFile),
  /** The ids the text holds: the message's files. */
  shown: Schema.Array(Schema.String),
  forwarded: Schema.Array(ForwardedFile),
  /** Files that go as download links (too large to attach), by the last delivery plan. */
  linked: Schema.Array(Schema.String),
  linkedForwarded: Schema.Array(Schema.String),
  /** What the last settled plan was for; null when none is. */
  planKey: Schema.NullOr(Schema.String),
  planError: Schema.Boolean,
  /** Handed to a send: the Worker owns them once it is sent. */
  claimed: Schema.Array(Schema.String),
  /** Closing keeps the message's finished uploads (a saved draft names them). */
  retain: Schema.Boolean,
});

export type ComposerFiles = typeof ComposerFiles.Type;

export const emptyFiles: ComposerFiles = {
  held: [],
  shown: [],
  forwarded: [],
  linked: [],
  linkedForwarded: [],
  planKey: null,
  planError: false,
  claimed: [],
  retain: true,
};

/** What a chosen file says about itself (a `File`, or a fake in a test). */
type Chosen = {
  readonly name: string;
  readonly type: string;
  readonly size: number;
};

export const uploadContentType = (file: Pick<Chosen, "type">) =>
  file.type || "application/octet-stream";

export const isInlineImage = (file: Pick<Chosen, "type">) =>
  isComposerInlineImageContentType(uploadContentType(file));

/** A chosen file as the Model first holds it: uploading, with a preview for an inline image. */
export const newFile = (
  id: string,
  file: Chosen,
  intent: FileIntent,
  preview: () => string
) => ({
  id,
  uploadId: null,
  filename: file.name || "attachment",
  contentType: uploadContentType(file),
  size: file.size,
  intent,
  contentId: intent === "inline" ? `inline-${id}@openworkspace.local` : null,
  // An image too large to send inline becomes a link; don't decode it meanwhile.
  previewUrl:
    intent === "inline" && file.size <= EMAIL_SERVICE_MAX_BYTES
      ? preview()
      : null,
  status: "uploading" as const,
  error: null,
  progress: 0,
});

/** The files the message holds, in upload order. */
export const documentFiles = (files: ComposerFiles) =>
  files.held.filter((file) => files.shown.includes(file.id));

export const limitError = (
  files: ComposerFiles,
  more: readonly { readonly size: number }[] = []
) =>
  composerAttachmentLimitError([
    ...documentFiles(files),
    ...files.forwarded,
    ...more,
  ]);

/**
 * Which of `chosen` it takes, or why none: inline images must be images,
 * all within the limits (counting `pending`, files taken but not added yet).
 */
export function admit<F extends Chosen>(
  files: ComposerFiles,
  chosen: readonly F[],
  intent: FileIntent,
  pending: readonly { readonly size: number }[] = []
) {
  const accepted =
    intent === "inline" ? chosen.filter(isInlineImage) : [...chosen];

  const typeError =
    accepted.length === chosen.length
      ? null
      : "Inline images must be PNG, JPEG, GIF, or WebP";

  if (!accepted.length) return { accepted, error: typeError };

  const limit = limitError(files, [...pending, ...accepted]);

  return limit
    ? { accepted: [], error: limit }
    : { accepted, error: typeError };
}

const patch = (
  files: ComposerFiles,
  id: string,
  change: (file: ComposerFile) => ComposerFile
) => ({
  ...files,
  held: files.held.map((file) => (file.id === id ? change(file) : file)),
});

export const took = (files: ComposerFiles, added: readonly ComposerFile[]) => ({
  ...files,
  held: [...files.held, ...added],
});

export const created = (files: ComposerFiles, id: string, uploadId: string) =>
  patch(files, id, (file) => ({ ...file, uploadId }));

export const progressed = (
  files: ComposerFiles,
  id: string,
  progress: number
) => patch(files, id, (file) => ({ ...file, progress }));

export const uploaded = (files: ComposerFiles, id: string) =>
  patch(files, id, (file) => ({
    ...file,
    status: "uploaded",
    error: null,
    progress: 1,
  }));

export const failed = (files: ComposerFiles, id: string, error: string) =>
  patch(files, id, (file) => ({ ...file, status: "error", error }));

/** Uploads it again; the failed upload is discarded first (`replaces`). */
export const retried = (files: ComposerFiles, id: string) =>
  patch(files, id, (file) => ({
    ...file,
    uploadId: null,
    status: "uploading",
    error: null,
    progress: 0,
  }));

/** Forgets a file for good (the text no longer holds it). */
export const removed = (files: ComposerFiles, id: string) => ({
  ...files,
  held: files.held.filter((file) => file.id !== id),
  linked: files.linked.filter((linked) => linked !== id),
});

export const removedForwarded = (files: ComposerFiles, id: string) => ({
  ...files,
  forwarded: files.forwarded.filter((file) => file.id !== id),
});

/** A delivery plan for `key`: which of the message's uploads go as links. */
export function planned(
  files: ComposerFiles,
  plan: {
    readonly key: string;
    readonly linkedUploadIds: readonly string[];
    readonly linkedForwardedIds: readonly string[];
  }
) {
  return {
    ...files,
    planKey: plan.key,
    planError: false,
    linked: documentFiles(files).flatMap((file) =>
      file.uploadId && plan.linkedUploadIds.includes(file.uploadId)
        ? [file.id]
        : []
    ),
    linkedForwarded: [...plan.linkedForwardedIds],
  };
}

export const planFailed = (files: ComposerFiles) => ({
  ...files,
  planKey: null,
  planError: true,
});

export const isUploading = (files: ComposerFiles) =>
  documentFiles(files).some((file) => file.status === "uploading");

export const hasFailed = (files: ComposerFiles) =>
  documentFiles(files).some((file) => file.status === "error");

/** A file as the compose API takes it; its Content-ID only when it has one. */
type SentAttachment = {
  uploadId: string;
  disposition: FileIntent;
  contentId?: string;
};

export const sentAttachment = (
  uploadId: string,
  disposition: FileIntent,
  contentId: string | null
) => {
  const attachment: SentAttachment = { uploadId, disposition };

  if (contentId) attachment.contentId = contentId;

  return attachment;
};

/** The message's finished uploads, as a draft saves them. */
export const draftAttachments = (files: ComposerFiles) =>
  documentFiles(files).flatMap((file) =>
    file.status === "uploaded" && file.uploadId
      ? [
          {
            assetId: file.id,
            ...sentAttachment(file.uploadId, file.intent, file.contentId),
          },
        ]
      : []
  );

/** The uploads closing keeps: those a send claimed, and the message's when it retains them. */
export const keptUploads = (files: ComposerFiles) =>
  files.held.flatMap((file) =>
    file.uploadId &&
    (files.claimed.includes(file.id) ||
      (files.retain &&
        file.status === "uploaded" &&
        files.shown.includes(file.id)))
      ? [file.uploadId]
      : []
  );

/** What a delivery plan is for besides the text, as a dependency: when it changes, it is fetched again. */
export const planSubject = (files: ComposerFiles) =>
  [
    ...documentFiles(files).map(
      (file) => `${file.id} ${file.uploadId ?? ""} ${file.intent}`
    ),
    ...files.forwarded.map((file) => `forwarded ${file.id}`),
  ].join("\n");

/** The message's files changed (one came, went, finished or failed): an edit to save. */
export const changedMessage = (before: ComposerFiles, after: ComposerFiles) => {
  const statuses = (files: ComposerFiles) =>
    documentFiles(files).map((file) => [file.id, file.status]);

  return (
    !Equal.equals(statuses(before), statuses(after)) ||
    before.forwarded.length !== after.forwarded.length
  );
};

/** What the editor and the uploads owner see of the files (`ShowComposerFiles`): not progress. */
export const projection = (files: ComposerFiles) => ({
  held: files.held.map(({ progress: _progress, ...file }) => file),
  linked: files.linked,
  kept: keptUploads(files),
});

export const changedProjection = (
  before: ComposerFiles,
  after: ComposerFiles
) => !Equal.equals(projection(before), projection(after));
