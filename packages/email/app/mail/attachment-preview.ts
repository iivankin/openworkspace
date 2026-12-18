import { Icon } from "@open-workspace/core/ui";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { Download, X } from "lucide";

import "../styles/mail-preview.css";

import { MessageAttachment } from "../../shared/api/mail-schemas.ts";
import { attachmentPreview } from "../../shared/attachment-preview.ts";
import { MailDataLayer } from "./api.ts";
import { formatBytes } from "./format.ts";
import { PdfViewer } from "./pdf-viewer.ts";

const query = (mailboxId: string) =>
  `?mailboxId=${encodeURIComponent(mailboxId)}`;

/** Where an attachment downloads from (Hono: a stored file). */
export function attachmentDownloadUrl(
  mailboxId: string,
  messageId: string,
  attachmentId: string
) {
  return `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}${query(mailboxId)}`;
}

/** Where an attachment's preview is served: the file itself, or an office file's PDF. */
export function attachmentPreviewUrl(
  mailboxId: string,
  messageId: string,
  attachmentId: string
) {
  return `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/preview${query(mailboxId)}`;
}

export const AttachmentPreviewProps = Schema.Struct({
  mailboxId: Schema.String,
  messageId: Schema.String,
  attachment: MessageAttachment,
  /** The workspace translates mail: a PDF can be translated page by page. */
  translationEnabled: Schema.Boolean,
});

export const AttachmentPreviewMessage = UiSchema.TaggedEnum({
  LoadedPreview: {},
  FailedPreview: {},
  RequestedCloseDialog: {},
});

export const AttachmentPreviewEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
});

/**
 * An attachment shown in a large dialog: a PDF (or an office file the
 * server turned into one) in the PDF viewer, an image, or text in a
 * sandboxed frame, with its name, size and Download. Open while mounted;
 * Esc, the backdrop and × ask the parent to close it.
 */
export const AttachmentPreviewNoDeps = Html.component({
  name: "AttachmentPreview",
  props: AttachmentPreviewProps,
  model: Schema.Struct({ loaded: Schema.Boolean, failed: Schema.Boolean }),
  message: AttachmentPreviewMessage,
  events: AttachmentPreviewEvents,
  restore: false,
}).make({
  init: () => ({ loaded: false, failed: false }),
  update: {
    LoadedPreview: ($) => $.evolve({ loaded: true }),
    FailedPreview: ($) => $.evolve({ failed: true }),
    RequestedCloseDialog: ($) =>
      $.emit(AttachmentPreviewEvents.RequestedClose()),
  },
  view: (h, model) => {
    const { mailboxId, messageId, attachment, translationEnabled } = h.props;
    const preview = attachmentPreview(attachment);
    const url = attachmentPreviewUrl(mailboxId, messageId, attachment.id);
    const status = attachment.pdfPreviewStatus;
    const unavailable = preview === null || model.failed || status === "failed";

    const content =
      status === "pending"
        ? h.div
            .class("ap-center")
            .attr("role", "status")
            .children(
              h.span.class("mx-spin").attr("aria-hidden", "true"),
              h.span("Generating preview")
            )
        : unavailable
          ? h.p
              .class("ap-center")
              .attr("role", "status")
              .children("Preview unavailable")
          : preview.kind === "pdf"
            ? PdfViewer(h, {
                key: url,
                props: {
                  url,
                  filename: attachment.filename,
                  mailboxId,
                  messageId,
                  translationEnabled,
                },
                fallback: () =>
                  h.p
                    .class("ap-center")
                    .attr("role", "status")
                    .children("Preview unavailable"),
              })
            : h.div.class("ap-stage").children(
                !model.loaded &&
                  h.div
                    .class("ap-center ap-loading")
                    .attr("role", "status")
                    .children(
                      h.span.class("mx-spin").attr("aria-hidden", "true"),
                      h.span.class("sr-only").children("Loading preview")
                    ),
                preview.kind === "image"
                  ? h.img
                      .class("ap-image")
                      .attrs({ src: url, alt: attachment.filename })
                      .on("load", AttachmentPreviewMessage.LoadedPreview())
                      .on("error", AttachmentPreviewMessage.FailedPreview())
                  : h.iframe
                      .class("ap-text")
                      .attrs({
                        src: url,
                        title: `Preview of ${attachment.filename}`,
                        sandbox: "",
                        referrerpolicy: "no-referrer",
                      })
                      .on("load", AttachmentPreviewMessage.LoadedPreview())
                      .on("error", AttachmentPreviewMessage.FailedPreview())
              );

    return Dialog(h, {
      key: "attachment-preview",
      props: { open: true },
      onEmit: {
        RequestedOpen: () => undefined,
        // The menu that opened it hands focus back to its trigger: not a reason to close.
        RequestedClose: ({ reason }) =>
          reason === "focus-out"
            ? undefined
            : AttachmentPreviewMessage.RequestedCloseDialog(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.style({ display: "contents" }).children(
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("backdrop")),
            dialog.viewport(h.div.class("viewport ap-viewport")).children(
              dialog.popup(h.div.class("ap-dialog")).children(
                h.header.class("ap-head").children(
                  h.div
                    .class("ap-title")
                    .children(
                      dialog
                        .title(h.h3)
                        .attr("title", attachment.filename)
                        .children(attachment.filename),
                      dialog
                        .description(h.p)
                        .children(formatBytes(attachment.size))
                    ),
                  h.a
                    .class("btn btn-quiet btn-sm ap-download")
                    .attrs({
                      href: attachmentDownloadUrl(
                        mailboxId,
                        messageId,
                        attachment.id
                      ),
                      download: attachment.filename,
                      // Phones show the icon alone.
                      "aria-label": "Download",
                    })
                    .children(Icon(h, Download), h.span("Download")),
                  dialog
                    .close(
                      h.button
                        .class("mx-icon-btn ap-close")
                        .attrs({ type: "button", "aria-label": "Close" })
                    )
                    .children(Icon(h, X))
                ),
                h.div.class("ap-body").children(content)
              )
            )
          )
        ),
    });
  },
});

export const AttachmentPreview = AttachmentPreviewNoDeps.pipe(
  Component.provide(MailDataLayer)
);
