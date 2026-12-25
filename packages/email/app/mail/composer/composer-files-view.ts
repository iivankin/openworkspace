/** The composer's files as it lists them, and its footer's status line. */
import { Icon } from "@open-workspace/core/ui";
import type { Html } from "effect/ui/html";
import { File as FileIcon, ImagePlus, Paperclip, RotateCcw, X } from "lucide";

import { MAX_COMPOSER_ATTACHMENT_COUNT } from "../../../shared/mail.ts";
import { isMac } from "../../editor/view/view.ts";
import { formatBytes } from "../format.ts";
import { sending } from "./composer-model.ts";
import type { ComposerModel } from "./composer-model.ts";
import { documentFiles } from "./files.ts";

export function FilesList<M>(
  h: Html.H<M>,
  model: ComposerModel,
  messages: {
    readonly remove: (id: string) => M;
    readonly retry: (id: string) => M;
    readonly removeForwarded: (id: string) => M;
  }
) {
  // Uploaded files that go as links show as cards in the text instead.
  const { linked, linkedForwarded } = model.files;

  const files = documentFiles(model.files).filter(
    (file) => !(linked.includes(file.id) && file.status === "uploaded")
  );

  if (!files.length && !model.files.forwarded.length) return null;
  const busy = sending(model);

  return h.ul
    .class("cx-files")
    .attr("aria-label", "Attachments")
    .children(
      files.map((file) =>
        h.li
          .key(file.id)
          .class("cx-file", file.status === "error" && "is-error")
          .children(
            h.span
              .class("cx-file-icon")
              .children(
                Icon(h, file.intent === "inline" ? ImagePlus : FileIcon)
              ),
            h.span.class("cx-file-main").children(
              h.span
                .class("cx-file-name")
                .attr("title", file.filename)
                .children(file.filename),
              h.span
                .class("cx-file-meta")
                .children(
                  h.span(
                    file.status === "uploading"
                      ? `Uploading ${Math.round(file.progress * 100)}%`
                      : file.status === "error"
                        ? (file.error ?? "Upload failed")
                        : file.intent === "inline"
                          ? "Inline"
                          : "Attached"
                  ),
                  h.span.attr("aria-hidden", "true").children(" · "),
                  formatBytes(file.size)
                ),
              file.status === "uploading" &&
                h.span
                  .class("cx-progress")
                  .attrs({
                    role: "progressbar",
                    "aria-label": `Uploading ${file.filename}`,
                    "aria-valuemin": "0",
                    "aria-valuemax": "100",
                    "aria-valuenow": String(Math.round(file.progress * 100)),
                  })
                  .children(
                    h.span.style({
                      width: `${Math.round(file.progress * 100)}%`,
                    })
                  )
            ),
            file.status === "error" &&
              h.button
                .class("mx-icon-btn")
                .attrs({
                  type: "button",
                  "aria-label": `Retry ${file.filename}`,
                  title: "Retry",
                })
                .disabled(busy)
                .on("click", messages.retry(file.id))
                .children(Icon(h, RotateCcw)),
            h.button
              .class("mx-icon-btn")
              .attrs({
                type: "button",
                "aria-label": `Remove ${file.filename}`,
                title: "Remove",
              })
              .disabled(busy)
              .on("click", messages.remove(file.id))
              .children(Icon(h, X))
          )
      ),
      model.files.forwarded.map((file) =>
        h.li
          .key(`fwd-${file.id}`)
          .class("cx-file")
          .children(
            h.span.class("cx-file-icon").children(Icon(h, Paperclip)),
            h.span
              .class("cx-file-main")
              .children(
                h.span
                  .class("cx-file-name")
                  .attr("title", file.filename)
                  .children(file.filename),
                h.span
                  .class("cx-file-meta")
                  .children(
                    h.span(
                      linkedForwarded.includes(file.id)
                        ? "30-day link"
                        : "Forwarded"
                    ),
                    h.span.attr("aria-hidden", "true").children(" · "),
                    formatBytes(file.size)
                  )
              ),
            h.button
              .class("mx-icon-btn")
              .attrs({
                type: "button",
                "aria-label": `Remove ${file.filename}`,
                title: "Remove",
              })
              .disabled(busy)
              .on("click", messages.removeForwarded(file.id))
              .children(Icon(h, X))
          )
      )
    );
}

/** The footer line: an error, else the files' size, else a hint. */
export function statusLine(model: ComposerModel, reply: boolean) {
  const files = [...documentFiles(model.files), ...model.files.forwarded];

  const error =
    model.sendError ??
    model.saveError ??
    (files.length > MAX_COMPOSER_ATTACHMENT_COUNT
      ? `A message takes ${MAX_COMPOSER_ATTACHMENT_COUNT} files at most: remove ${files.length - MAX_COMPOSER_ATTACHMENT_COUNT}`
      : model.files.planError && files.length
        ? "Could not check attachment delivery"
        : null);

  if (error) return { text: error, error: true, hint: false };
  const count = files.length;

  if (count) {
    const bytes = files.reduce((sum, f) => sum + f.size, 0);

    return {
      text: `${count} file${count === 1 ? "" : "s"} · ${formatBytes(bytes)}`,
      error: false,
      hint: false,
    };
  }

  return {
    text: reply
      ? `${isMac ? "⌘" : "Ctrl"} + Enter to send`
      : "Drop files into message · up to 500 MB",
    error: false,
    hint: true,
  };
}
