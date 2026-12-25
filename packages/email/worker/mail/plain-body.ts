import { compile } from "html-to-text";

import { linkedAttachmentTextToken } from "../../shared/mail";

/** Drafts keep upload markers for sending. Readers see the filenames in their place. */
export function readableDraftText(
  text: string | null | undefined,
  files: readonly { uploadId: string; filename: string }[] | undefined
) {
  let body = text ?? "";

  for (const file of files ?? []) {
    body = body.replaceAll(
      linkedAttachmentTextToken(file.uploadId),
      () => file.filename
    );
  }

  return body;
}

let convert: ReturnType<typeof compile> | undefined;

/** The authored text, including a readable alternative for HTML-only mail. */
export function plainBody(text?: string | null, html?: string | null) {
  if (text?.trim()) return text;

  if (!html) return "";

  convert ??= compile({
    wordwrap: false,
    selectors: [
      { selector: "img", format: "skip" },
      { selector: "style", format: "skip" },
      { selector: "a", options: { hideLinkHrefIfSameAsText: true } },
      ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
        selector,
        options: { uppercase: false },
      })),
      // Cells in a row are words apart, rows are lines.
      {
        selector: "tr",
        format: "block",
        options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
      },
      ...["td", "th"].map((selector) => ({
        selector,
        format: "inlineSurround",
        options: { suffix: " " },
      })),
    ],
  });

  return convert(html)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n");
}

/** A list's line of a message: its text in one line, without the link targets `plainBody` writes after link texts. */
export function previewLine(text: string, length: number) {
  const line = (value: string) => value.replaceAll(/\s+/gu, " ").trim();

  return (
    line(text.replaceAll(/\s*\[https?:\/\/[^\]\s]*\]/giu, "")) || line(text)
  ).slice(0, length);
}
