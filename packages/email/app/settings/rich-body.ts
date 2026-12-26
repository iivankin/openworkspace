import { addToast, Icon, keepLoaded } from "@open-workspace/core/ui";
/**
 * One rich-text field of a settings form (a signature, an auto-reply
 * message): the editor with its own session, so a form can hold several.
 * Reports the editor's HTML after edits; the form turns it into what it
 * saves (`richContentValue`) when it saves.
 *
 * New images upload like the composer's (presigned R2, through a mailbox the
 * person can send from: `uploadMailboxId`, else their own); the reported
 * HTML names each finished one by its upload, which saving copies in.
 */
import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { RotateCcw, X } from "lucide";

import { MAX_RICH_IMAGE_BYTES } from "../../shared/rich-content.ts";
import { EditorSession } from "../editor/editor-session.ts";
import {
  RichTextEditor,
  richTextEditorProps,
} from "../editor/rich-text-editor.ts";
import { ListMailboxes, MailDataLayer } from "../mail/api.ts";
import {
  admit,
  ComposerFile,
  ComposerFiles,
  changedProjection,
  documentFiles,
  emptyFiles,
  removed,
  retried,
  took,
} from "../mail/composer/files.ts";
import {
  exportRichHtml,
  ReadRichHtml,
  richFilesLayer,
} from "../mail/composer/rich-files.ts";
import { RemoveComposerAsset } from "../mail/composer/session.ts";
import {
  ComposerUploads,
  showFiles,
  TakeComposerFiles,
  UploadComposerFile,
  UploadEvent,
  withUpload,
} from "../mail/composer/uploads.ts";

export const RichBodyMessage = UiSchema.TaggedEnum({
  ChangedEditor: { html: Schema.String },
  RequestedEditorSave: {},
  /** Mod-Enter: the editor's HTML as it is now, reported before the save it asks for. */
  FlushedEditor: { html: Schema.String },
  RequestedEditorImage: {},
  ChoseImages: {
    files: Schema.Array(Schema.instanceOf(File)),
    position: Schema.NullOr(Schema.Number),
  },
  TookImages: {
    files: Schema.Array(ComposerFile),
    position: Schema.NullOr(Schema.Number),
  },
  ReportedUpload: { event: UploadEvent },
  ChangedShownFiles: { ids: Schema.Array(Schema.String) },
  ClickedRetryImage: { id: Schema.String },
  ClickedRemoveImage: { id: Schema.String },
  RemovedFromText: { id: Schema.String, removed: Schema.Boolean },
});

type RichBodyMsg = typeof RichBodyMessage.Type;

export const RichBodyEvents = UiSchema.TaggedEnum({
  /**
   * `pending`: an image is still uploading (saving now would leave it out).
   * `problem`: why it can't be saved yet (an image uploading or failed).
   */
  Changed: {
    html: Schema.String,
    pending: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  },
  /** Mod-Enter. */
  RequestedSave: {},
});

const toast = (title: string) => addToast("rich-images", title, "error");

const RichBodyModel = Schema.Struct({
  uploadsFrom: Schema.NullOr(Schema.String),
  /** The text's images, as their uploads stand; none are kept once it goes. */
  files: ComposerFiles,
  /** The editor's HTML as last reported (images as their files). */
  text: Schema.NullOr(Schema.String),
});

type RichBodyModel = typeof RichBodyModel.Type;

const RichBodyProps = Schema.Struct({
  /** Read once, when the editor starts. */
  initialHtml: Schema.String,
  label: Schema.String,
  placeholder: Schema.String,
  readonly: Schema.Boolean,
  /** False for a read-only preview. */
  toolbar: Schema.Boolean,
  /** Where new images upload; by default the person's own mailbox. */
  uploadMailboxId: Schema.optional(Schema.NullOr(Schema.String)),
});

/** What it reports: with uploads, the exported HTML (images by upload). */
function changed(model: RichBodyModel) {
  if (model.text === null) return null;

  if (model.uploadsFrom === null) {
    return RichBodyEvents.Changed({
      html: model.text,
      pending: false,
      problem: null,
    });
  }

  const images = documentFiles(model.files);

  return RichBodyEvents.Changed({
    html: exportRichHtml(model.text, model.files.held, model.uploadsFrom),
    pending: images.some((image) => image.status === "uploading"),
    problem: imageProblem(images),
  });
}

/** The files the text holds, now and as they change. */
const shownFiles = Stream.unwrap(
  Effect.gen(function* () {
    const uploads = yield* ComposerUploads;

    return uploads.shown;
  })
);

/** Files pasted or dropped on the text. */
const droppedOnText = Stream.unwrap(
  Effect.gen(function* () {
    const editor = yield* EditorSession;

    return editor.files;
  })
);

export const RichBodyNoDeps = Html.component({
  name: "MailRichBody",
  props: RichBodyProps,
  model: RichBodyModel,
  message: RichBodyMessage,
  events: RichBodyEvents,
  queries: {
    mailboxes: {
      query: ListMailboxes,
      args: ({ props }) =>
        props.toolbar && !props.uploadMailboxId ? {} : undefined,
    },
  },
}).make({
  init: () => ({
    uploadsFrom: null,
    files: { ...emptyFiles, retain: false },
    text: null,
  }),
  update: {
    ChangedEditor: ($, { html }) => report($, { ...$.model, text: html }),
    RequestedEditorSave: ($) =>
      $.run(
        ReadRichHtml.make({}).pipe(
          Command.map((html) => RichBodyMessage.FlushedEditor({ html }))
        )
      ),
    FlushedEditor: ($, { html }) =>
      report($, { ...$.model, text: html }).emit(
        RichBodyEvents.RequestedSave()
      ),
    RequestedEditorImage: ($) =>
      $.run(
        HtmlFiles.pick(
          ({ files }) => RichBodyMessage.ChoseImages({ files, position: null }),
          {
            multiple: true,
            accept: ["image/png", "image/jpeg", "image/gif", "image/webp"],
          }
        )
      ),
    ChoseImages: ($, { files, position }) => {
      if (!files.length) return $.model;
      const mailboxId = uploadMailboxOf($.props, $.queries.mailboxes);

      if (!mailboxId) {
        return $.send(
          ToastProvider,
          toast("You need a mailbox you can send from to add images")
        );
      }

      const oversized = files.filter(
        (file) => file.size > MAX_RICH_IMAGE_BYTES
      );

      if (oversized.length) {
        return $.send(
          ToastProvider,
          toast(
            `Images are limited to 1 MB each: ${oversized.map((file) => file.name).join(", ")}`
          )
        );
      }

      const { accepted, error } = admit($.model.files, files, "inline");

      const step = $.evolve({ uploadsFrom: mailboxId }).run(
        ...(accepted.length
          ? [
              TakeComposerFiles.make({
                files: accepted,
                intent: "inline",
                position,
              }).pipe(
                Command.map((taken) => RichBodyMessage.TookImages(taken))
              ),
            ]
          : [])
      );

      return error ? step.send(ToastProvider, toast(error)) : step;
    },
    TookImages: ($, { files, position }) => {
      const { model } = $;
      const mailboxId = model.uploadsFrom ?? "";

      // The text with them is read at once: how the upload goes changes
      // whether it can be saved, before the editor reports its next edit.
      return report($, { ...model, files: took(model.files, files) }).run(
        showFiles(mailboxId, took(model.files, files), files, position),
        ReadRichHtml.make({}).pipe(
          Command.map((html) => RichBodyMessage.ChangedEditor({ html }))
        ),
        ...files.map((file) =>
          UploadComposerFile.make({
            id: file.id,
            mailboxId,
            replaces: null,
          }).pipe(
            Command.map((event) => RichBodyMessage.ReportedUpload({ event }))
          )
        )
      );
    },
    ReportedUpload: ($, { event }) =>
      changedFiles($, withUpload($.model.files, event)),
    ChangedShownFiles: ($, { ids }) =>
      changedFiles($, { ...$.model.files, shown: ids }),
    ClickedRetryImage: ($, { id }) => {
      const { model } = $;
      const file = model.files.held.find((held) => held.id === id);

      if (file?.status !== "error") return $.model;

      return changedFiles($, retried(model.files, id)).run(
        UploadComposerFile.make({
          id,
          mailboxId: model.uploadsFrom ?? "",
          replaces: file.uploadId,
        }).pipe(
          Command.map((event) => RichBodyMessage.ReportedUpload({ event }))
        )
      );
    },
    ClickedRemoveImage: ($, { id }) =>
      $.run(
        RemoveComposerAsset.make({ id }).pipe(
          Command.map((done) =>
            RichBodyMessage.RemovedFromText({ id, removed: done })
          )
        )
      ),
    RemovedFromText: ($, { id, removed: inText }) =>
      inText
        ? $.model
        : changedFiles($, removed($.model.files, id)).run(
            Command.interrupt(UploadComposerFile, { id })
          ),
  },
  subscriptions: ({ model, props }) => [
    model.uploadsFrom !== null &&
      Subscription.make(
        "shown-files",
        Stream.map(shownFiles, (ids) =>
          RichBodyMessage.ChangedShownFiles({ ids })
        )
      ),
    props.toolbar &&
      !props.readonly &&
      Subscription.make(
        "dropped-on-text",
        Stream.map(droppedOnText, ({ files, position }) =>
          RichBodyMessage.ChoseImages({ files, position })
        )
      ),
  ],
  view: (h, model) =>
    h.div.class("rich-body", !h.props.toolbar && "rich-preview").children(
      RichTextEditor(h, {
        props: richTextEditorProps({
          initialHtml: h.props.initialHtml,
          label: h.props.label,
          placeholder: h.props.placeholder,
          readonly: h.props.readonly,
          toolbar: h.props.toolbar,
          images:
            h.props.toolbar &&
            uploadMailboxOf(h.props, h.queries.mailboxes) !== null,
        }),
        onEmit: {
          Changed: ({ html }) => RichBodyMessage.ChangedEditor({ html }),
          RequestedSend: () => RichBodyMessage.RequestedEditorSave(),
          RequestedInsertImage: () => RichBodyMessage.RequestedEditorImage(),
          RequestedInsert: () => undefined,
          StartedEdit: () => undefined,
          DraggedFiles: () => undefined,
        },
      }),
      UnfinishedImages(h, documentFiles(model.files), h.props.readonly)
    ),
});

type RichUpdate = Component.Update<
  RichBodyModel,
  RichBodyMsg,
  typeof RichBodyEvents.Type,
  typeof RichBodyProps.Type
>;

/** Sets the Model and reports the HTML. */
function report($: RichUpdate, model: RichBodyModel) {
  const event = changed(model);

  return event ? $.set(model).emit(event) : $.set(model);
}

/** The images changed: the editor sees them; whether it can be saved may have changed. */
const changedFiles = ($: RichUpdate, files: ComposerFiles) => {
  const { model } = $;
  const step = report($, { ...model, files });

  return changedProjection(model.files, files)
    ? step.run(showFiles(model.uploadsFrom ?? "", files))
    : step;
};

/** Why the text can't be saved yet, as the form says it on Save. */
function imageProblem(images: readonly ComposerFile[]) {
  const failed = images.find((image) => image.status === "error");

  if (failed) return `Retry or remove ${failed.filename} before saving`;

  return images.some((image) => image.status === "uploading")
    ? "Wait for images to finish uploading"
    : null;
}

/** Images still uploading or failed, with Retry and Remove. */
function UnfinishedImages(
  h: Html.H<typeof RichBodyMessage.Type>,
  images: readonly ComposerFile[],
  readonly: boolean
) {
  const unfinished = images.filter((image) => image.status !== "uploaded");

  if (!unfinished.length) return null;

  return h.ul
    .class("cx-files")
    .attr("aria-label", "Images")
    .children(
      unfinished.map((image) =>
        h.li
          .key(image.id)
          .class("cx-file", image.status === "error" && "is-error")
          .children(
            h.span
              .class("cx-file-main")
              .children(
                h.span
                  .class("cx-file-name")
                  .attr("title", image.filename)
                  .children(image.filename),
                h.span
                  .class("cx-file-meta")
                  .children(
                    image.status === "uploading"
                      ? `Uploading ${Math.round(image.progress * 100)}%`
                      : (image.error ?? "Upload failed")
                  )
              ),
            image.status === "error" &&
              h.button
                .class("mx-icon-btn")
                .attrs({
                  type: "button",
                  "aria-label": `Retry ${image.filename}`,
                  title: "Retry",
                })
                .disabled(readonly)
                .on(
                  "click",
                  RichBodyMessage.ClickedRetryImage({ id: image.id })
                )
                .children(Icon(h, RotateCcw)),
            h.button
              .class("mx-icon-btn")
              .attrs({
                type: "button",
                "aria-label": `Remove ${image.filename}`,
                title: "Remove",
              })
              .disabled(readonly)
              .on("click", RichBodyMessage.ClickedRemoveImage({ id: image.id }))
              .children(Icon(h, X))
          )
      )
    );
}

/** The mailbox new images upload through: the given one, else the person's own one they can send from. */
function uploadMailboxOf(
  props: { readonly uploadMailboxId?: string | null | undefined },
  mailboxes: AsyncResult.AsyncResult<
    readonly {
      readonly id: string;
      readonly kind: string;
      readonly canSend: boolean;
    }[],
    unknown
  >
) {
  if (props.uploadMailboxId) return props.uploadMailboxId;

  const loaded = keepLoaded(mailboxes);

  return AsyncResult.isSuccess(loaded)
    ? (loaded.value.find((m) => m.kind === "personal" && m.canSend)?.id ?? null)
    : null;
}

/** Each field keeps its own editor session (text, undo and images). */
export const RichBody = RichBodyNoDeps.pipe(
  Component.provide(richFilesLayer, { local: true }),
  Component.provide(MailDataLayer)
);
