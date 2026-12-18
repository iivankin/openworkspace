/**
 * Saved rich content (a signature, an auto-reply) with new images: a
 * settings editor's own uploads and editor, images uploaded through a
 * mailbox and exported as stored images of their uploads.
 */
import { Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { EditorSession } from "../../editor/editor-session.ts";
import { MailClient } from "../api.ts";
import type { ComposerFile } from "./files.ts";
import { EditorOnFiles, RemoveComposerAsset } from "./session.ts";
import {
  ComposerUploads,
  ShowComposerFiles,
  TakeComposerFiles,
  UploadComposerFile,
} from "./uploads.ts";

/** Marks an image uploaded for saved rich content: `richContentValue` sends it by upload id. */
export const UPLOADED_IMAGE_OWNER = "upload:";

const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

/**
 * The editor's HTML with each uploaded image as a stored image of
 * `upload:<mailbox>:<upload id>`, so the settings forms save it like the
 * images they already hold (`richContentValue`). Images still uploading are
 * left out until they finish.
 */
export function exportRichHtml(
  editorHtml: string,
  files: readonly ComposerFile[],
  mailboxId: string
) {
  return editorHtml.replaceAll(
    /<span\b[^>]*data-composer-asset="([^"]+)"[^>]*>(?:<\/span>)?/gu,
    (_tag, assetId: string) => {
      const asset = files.find((file) => file.id === assetId);

      if (
        !asset ||
        asset.status !== "uploaded" ||
        !asset.uploadId ||
        !asset.contentId
      ) {
        return "";
      }

      return `<img data-stored-owner="${escapeAttribute(`${UPLOADED_IMAGE_OWNER}${mailboxId}:${asset.uploadId}`)}" data-cid="${escapeAttribute(asset.contentId)}" data-src="${escapeAttribute(asset.previewUrl ?? "")}" alt="${escapeAttribute(asset.filename)}">`;
    }
  );
}

/** Mod-Enter in a settings editor: its last edit reported, its HTML as of now. */
export class ReadRichHtml extends Command.Service<ReadRichHtml>()(
  "mail/ReadRichHtml",
  { args: {}, success: Schema.String }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return () =>
        Effect.andThen(
          editor.flush,
          Effect.sync(() => {
            const content = editor.engine().content();

            return content.editorHtml ?? content.bodyHtml;
          })
        );
    })
  );
}

/** A settings editor's session: its own uploads and editor, images uploaded through a mailbox. */
export const richFilesLayer = Layer.mergeAll(
  ReadRichHtml.layer,
  TakeComposerFiles.layer,
  UploadComposerFile.layer,
  ShowComposerFiles.layer,
  RemoveComposerAsset.layer
).pipe(
  Layer.provideMerge(EditorOnFiles),
  Layer.provideMerge(ComposerUploads.layer),
  Layer.provide(MailClient.layer)
);
