/**
 * Saved rich content (a signature, an auto-reply) in and out of the editor.
 * Saved HTML keeps its images as `cid:` references to objects stored under
 * an owner; the editor shows them as stored images from where they live,
 * and saving keeps them by content id (worker/mail/rich-content.ts).
 */
import { parseHtml } from "../editor/parse/html.ts";
import { sentHtml } from "../editor/serialize/html.ts";
import { plainText, sentAtomText } from "../editor/serialize/text.ts";

/** Where the app shows a signature's image (signature-routes.ts). */
export const signatureImageUrl = (ownerId: string, contentId: string) =>
  `/api/mail/signature-images/${encodeURIComponent(ownerId)}/${encodeURIComponent(contentId)}`;

/** Where the app shows an auto-reply's image (auto-reply-routes.ts). */
export const autoReplyImageUrl = (mailboxId: string, contentId: string) =>
  `/api/mail/mailboxes/${encodeURIComponent(mailboxId)}/auto-reply/images/${encodeURIComponent(contentId)}`;

const escapeAttr = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/**
 * Saved HTML made ready for the editor: each `cid:` image becomes a stored
 * image of `ownerId`, shown from `imageUrl(contentId)`. Any other image is
 * dropped (saved content holds none).
 */
export function storedImagesHtml(
  html: string,
  ownerId: string,
  imageUrl: (contentId: string) => string
) {
  return html.replaceAll(/<img\b[^>]*>/giu, (tag) => {
    const source = /\ssrc\s*=\s*"cid:([^"]*)"/iu.exec(tag)?.[1];

    if (source === undefined) return "";

    return tag.replace(
      /^<img\b/iu,
      `<img data-stored-owner="${escapeAttr(ownerId)}" data-src="${escapeAttr(imageUrl(source))}"`
    );
  });
}

const noAssets = { getAsset: () => undefined, isLinked: () => false };

/** How an image uploaded in the editor is named (mail/composer/rich-files.ts `exportRichHtml`). */
const UPLOADED = /^upload:([^:]+):(upl_[a-f0-9]{32})$/u;

/**
 * What saving the editor's HTML sends (`richContentFields` in shared/api/groups/mail-settings.ts):
 * the sent HTML, its plain text, the stored images of `ownerId` it keeps, by
 * content id, and new images by their upload (with the mailbox they were
 * uploaded through).
 */
export function richContentValue(editorHtml: string, ownerId: string) {
  const doc = parseHtml(editorHtml, { storedImageSrc: () => true });
  const sent = sentHtml(doc, noAssets);
  let uploadMailboxId: string | undefined;

  const images = sent.storedImages.flatMap((image) => {
    if (image.ownerId === ownerId) return [{ contentId: image.contentId }];
    const [, mailboxId, uploadId] = UPLOADED.exec(image.ownerId) ?? [];

    if (mailboxId === undefined || uploadId === undefined) return [];
    uploadMailboxId = mailboxId;

    return [{ contentId: image.contentId, uploadId }];
  });

  return {
    html: sent.bodyHtml,
    text: plainText(doc, sentAtomText(noAssets)),
    images,
    ...(uploadMailboxId && { uploadMailboxId }),
  };
}
