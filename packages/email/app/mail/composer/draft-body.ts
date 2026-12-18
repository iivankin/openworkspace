/**
 * What a save of a draft writes: its fields, body and files, as the save
 * API takes them.
 */
import { Schema } from "effect";

import { StoredImageRef } from "../../../shared/api/groups/compose.ts";
import { replyActionModes } from "../../../shared/mail.ts";

/** The fields a draft saves besides its body and files. */
export const DraftFields = Schema.Struct({
  kind: Schema.Literals(["compose", "reply", "forward"]),
  sourceEmailId: Schema.NullOr(Schema.String),
  forwardedAttachmentIds: Schema.NullOr(Schema.Array(Schema.String)),
  conversationId: Schema.NullOr(Schema.String),
  replyMode: Schema.NullOr(Schema.Literals(replyActionModes)),
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  replyTo: Schema.NullOr(Schema.String),
  subject: Schema.String,
});

export type DraftFields = typeof DraftFields.Type;

/** What a save of the draft writes (the save API's payload, its limits checked by the composer). */
export const DraftBody = Schema.Struct({
  ...DraftFields.fields,
  /** Filled in by the write: the version the server holds. */
  expectedVersion: Schema.Number,
  bodyText: Schema.String,
  bodyHtml: Schema.NullOr(Schema.String),
  editorHtml: Schema.NullOr(Schema.String),
  attachments: Schema.Array(
    Schema.Struct({
      assetId: Schema.String,
      uploadId: Schema.String,
      disposition: Schema.Literals(["attachment", "inline"]),
      contentId: Schema.optionalKey(Schema.String),
    })
  ),
  storedImages: Schema.Array(StoredImageRef),
});

export type DraftBody = typeof DraftBody.Type;

export const DRAFT_CHANGED =
  "This draft was changed in another window, so it is no longer saved here";
