/**
 * `RichTextEditor`: the composer's text, for messages, signatures and
 * auto-replies. Effect UI draws the frame and the toolbar; the editable
 * surface is our own view, attached to a host element through the
 * `AttachEditor` mount (Effect UI never renders inside it). Needs an
 * `EditorSession` above it.
 *
 * Events: `Changed { html, text }` 180 ms after edits (never on load),
 * `StartedEdit` at once on each edit such a report will cover,
 * `RequestedSend` on Mod-Enter, `RequestedInsertImage` and
 * `RequestedInsert { id }` from the toolbar.
 */
import { Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AttachEditor } from "./attach-editor.ts";
import { EditorInsert, EditorToolbar } from "./editor-toolbar.ts";

import "./editor.css";

export const RichTextEditorProps = Schema.Struct({
  /** What the editor opens with; read once, when its session starts. */
  initialHtml: Schema.String,
  /** The text's accessible name ("Message body", "Reply", "Your signature"). */
  label: Schema.String,
  placeholder: Schema.String,
  readonly: Schema.Boolean,
  autofocus: Schema.Boolean,
  toolbar: Schema.Boolean,
  images: Schema.Boolean,
  inserts: Schema.Array(EditorInsert),
});

export type RichTextEditorProps = typeof RichTextEditorProps.Type;

/** Defaults for the props a caller usually leaves alone. */
export const richTextEditorProps = (
  props: Partial<RichTextEditorProps> & Pick<RichTextEditorProps, "label">
) => ({
  initialHtml: "",
  placeholder: "",
  readonly: false,
  autofocus: false,
  toolbar: true,
  images: true,
  inserts: [],
  ...props,
});

export const RichTextEditorMessage = UiSchema.TaggedEnum({
  ChangedEditorContent: { html: Schema.String, text: Schema.String },
  StartedEditorEdit: {},
  RequestedEditorSend: {},
  RequestedToolbarInsertImage: {},
  RequestedToolbarInsert: { id: Schema.String },
  /** Files are dragged over the text, or no longer. */
  ChangedFileDrag: { over: Schema.Boolean },
  DroppedFiles: {},
});

export const RichTextEditorEvents = UiSchema.TaggedEnum({
  Changed: { html: Schema.String, text: Schema.String },
  StartedEdit: {},
  RequestedSend: {},
  RequestedInsertImage: {},
  RequestedInsert: { id: Schema.String },
  DraggedFiles: { over: Schema.Boolean },
});

export const RichTextEditor = Html.component({
  name: "RichTextEditor",
  props: RichTextEditorProps,
  model: Schema.Null,
  message: RichTextEditorMessage,
  events: RichTextEditorEvents,
}).make({
  init: () => null,
  update: {
    ChangedEditorContent: ($, { html, text }) =>
      $.emit(RichTextEditorEvents.Changed({ html, text })),
    StartedEditorEdit: ($) => $.emit(RichTextEditorEvents.StartedEdit()),
    RequestedEditorSend: ($) => $.emit(RichTextEditorEvents.RequestedSend()),
    RequestedToolbarInsertImage: ($) =>
      $.emit(RichTextEditorEvents.RequestedInsertImage()),
    RequestedToolbarInsert: ($, { id }) =>
      $.emit(RichTextEditorEvents.RequestedInsert({ id })),
    ChangedFileDrag: ($, { over }) =>
      $.emit(RichTextEditorEvents.DraggedFiles({ over })),
    // The view takes them, where they fell (`EditorSession.files`).
    DroppedFiles: ($) => $.model,
  },
  view: (h) => {
    const { props } = h;

    return h.div
      .class("ow-rich-text", props.readonly && "is-readonly")
      .attr("data-ow-rich-text", "")
      .children(
        h.div
          .class("ow-editor-surface")
          .attr("data-composer-editor-surface", "")
          // A drop target of its own, or one around it would add the files too.
          .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
          .on("dragenter", () =>
            RichTextEditorMessage.ChangedFileDrag({ over: true })
          )
          .on("dragleave", () =>
            RichTextEditorMessage.ChangedFileDrag({ over: false })
          )
          .on("drop", () => RichTextEditorMessage.DroppedFiles())
          .onMount(
            AttachEditor({
              initialHtml: props.initialHtml,
              label: props.label,
              placeholder: props.placeholder,
              readonly: props.readonly,
              autofocus: props.autofocus,
            }).pipe(
              Mount.map((event) =>
                event._tag === "Changed"
                  ? RichTextEditorMessage.ChangedEditorContent({
                      html: event.html,
                      text: event.text,
                    })
                  : event._tag === "StartedEdit"
                    ? RichTextEditorMessage.StartedEditorEdit()
                    : RichTextEditorMessage.RequestedEditorSend()
              )
            )
          ),
        props.toolbar &&
          EditorToolbar(h, {
            props: {
              disabled: props.readonly,
              inserts: props.inserts,
              images: props.images,
            },
            onEmit: {
              RequestedInsertImage: () =>
                RichTextEditorMessage.RequestedToolbarInsertImage(),
              RequestedInsert: ({ id }) =>
                RichTextEditorMessage.RequestedToolbarInsert({ id }),
            },
          })
      );
  },
});
