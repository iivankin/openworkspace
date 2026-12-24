/**
 * The editor's toolbar (spec §2.1): Bold, Italic, Underline, Link, lists,
 * Quote, Insert inline image, Undo, Redo, Clear formatting, then module
 * inserts. Pressed states come from the session as a Subscription; every
 * button runs a Command on the session, which puts the focus back in the
 * text with its selection. Buttons keep the focus in the text while pressed
 * (the view cancels their mousedown), so the phone keyboard stays up.
 */
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Popover } from "effect/ui/kit";
import type { IconNode } from "lucide";
import {
  Bold,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Plus,
  Quote,
  Redo2,
  RemoveFormatting,
  Underline,
  Undo2,
  X,
} from "lucide";

import { Icon } from "../../../core/app/components/icon.ts";
import { verbatim } from "../../../core/app/ui/text-field.ts";
import { EditorSession } from "./editor-session.ts";

export const ToolbarStateSchema = Schema.Struct({
  bold: Schema.Boolean,
  italic: Schema.Boolean,
  underline: Schema.Boolean,
  link: Schema.NullOr(Schema.String),
  bulletList: Schema.Boolean,
  orderedList: Schema.Boolean,
  blockquote: Schema.Boolean,
  canUndo: Schema.Boolean,
  canRedo: Schema.Boolean,
});

const ToolbarCommandSchema = Schema.Literals([
  "bold",
  "italic",
  "underline",
  "bulletList",
  "orderedList",
  "blockquote",
  "undo",
  "redo",
  "clearFormatting",
]);

export const EditorInsert = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export const EditorToolbarProps = Schema.Struct({
  disabled: Schema.Boolean,
  /** Module inserts (email.composerInserts): one shows as a button, several as a menu. */
  inserts: Schema.Array(EditorInsert),
  /** Show "Insert inline image" (not in editors that can't take uploads). */
  images: Schema.Boolean,
});

export const EditorToolbarMessage = UiSchema.TaggedEnum({
  ChangedEditorState: { state: ToolbarStateSchema },
  ClickedFormat: { command: ToolbarCommandSchema },
  ClickedInsertImage: {},
  ClickedInsert: { id: Schema.String },
  RequestedOpenLinkEditor: {},
  RequestedCloseLinkEditor: {},
  ClickedCloseLinkEditor: {},
  UpdatedLinkValue: { value: Schema.String },
  SubmittedLink: {},
  RequestedOpenInsertsMenu: {},
  RequestedCloseInsertsMenu: {},
});

export const EditorToolbarEvents = UiSchema.TaggedEnum({
  RequestedInsertImage: {},
  RequestedInsert: { id: Schema.String },
});

/** Runs a toolbar command on the editor and returns focus to the text. */
export class RunEditorCommand extends Command.Service<RunEditorCommand>()(
  "editor/RunEditorCommand",
  {
    args: { command: ToolbarCommandSchema },
  }
) {
  static readonly layer = this.toLayer(
    EditorSession.useSync(
      (session) =>
        ({ command }) =>
          session.run(command)
    )
  );
}

/** The link popover's Apply. */
export class ApplyEditorLink extends Command.Service<ApplyEditorLink>()(
  "editor/ApplyEditorLink",
  {
    args: { value: Schema.String },
  }
) {
  static readonly layer = this.toLayer(
    EditorSession.useSync(
      (session) =>
        ({ value }) =>
          session.applyLink(value)
    )
  );
}

const initialState = {
  bold: false,
  italic: false,
  underline: false,
  link: null,
  bulletList: false,
  orderedList: false,
  blockquote: false,
  canUndo: false,
  canRedo: false,
};

const toggle = <M>(
  h: Html.H<M>,
  label: string,
  icon: IconNode,
  pressed: boolean,
  disabled: boolean,
  onClick: M
) =>
  h.button
    .class("ow-tool", pressed && "is-pressed")
    .attrs({
      type: "button",
      "aria-label": label,
      title: label,
      "aria-pressed": pressed ? "true" : "false",
    })
    .disabled(disabled)
    .on("click", onClick)
    .children(Icon(h, icon));

const button = <M>(
  h: Html.H<M>,
  label: string,
  icon: IconNode,
  disabled: boolean,
  onClick: M
) =>
  h.button
    .class("ow-tool")
    .attrs({ type: "button", "aria-label": label, title: label })
    .disabled(disabled)
    .on("click", onClick)
    .children(Icon(h, icon));

export const EditorToolbarNoDeps = Html.component({
  name: "EditorToolbar",
  props: EditorToolbarProps,
  model: Schema.Struct({
    state: ToolbarStateSchema,
    linkOpen: Schema.Boolean,
    linkValue: Schema.String,
    insertsOpen: Schema.Boolean,
    /** Applying returns focus to the text; any other close, to the Link button. */
    linkApplied: Schema.Boolean,
  }),
  message: EditorToolbarMessage,
  events: EditorToolbarEvents,
  restore: (model) => ({ ...model, linkOpen: false, insertsOpen: false }),
}).make({
  init: () => ({
    state: initialState,
    linkOpen: false,
    linkValue: "",
    insertsOpen: false,
    linkApplied: false,
  }),
  update: {
    ChangedEditorState: ($, { state }) => $.evolve({ state }),
    ClickedFormat: ($, { command }) =>
      $.run(RunEditorCommand.make({ command })),
    ClickedInsertImage: ($) =>
      $.emit(EditorToolbarEvents.RequestedInsertImage()),
    ClickedInsert: ($, { id }) =>
      $.evolve({ insertsOpen: false }).emit(
        EditorToolbarEvents.RequestedInsert({ id })
      ),
    // Opening fills the address of the link at the caret.
    RequestedOpenLinkEditor: ($) =>
      $.evolve({
        linkOpen: true,
        linkApplied: false,
        linkValue: $.model.state.link ?? "",
      }),
    // Escape or a click outside: back to the Link button (the popover's own focus return).
    RequestedCloseLinkEditor: ($) => $.evolve({ linkOpen: false }),
    ClickedCloseLinkEditor: ($) => $.evolve({ linkOpen: false }),
    UpdatedLinkValue: ($, { value }) => $.evolve({ linkValue: value }),
    // Applying returns to the text.
    SubmittedLink: ($) =>
      $.evolve({ linkOpen: false, linkApplied: true, linkValue: "" }).run(
        ApplyEditorLink.make({ value: $.model.linkValue })
      ),
    RequestedOpenInsertsMenu: ($) => $.evolve({ insertsOpen: true }),
    RequestedCloseInsertsMenu: ($) => $.evolve({ insertsOpen: false }),
  },
  subscriptions: () => [
    Subscription.make(
      "editor-state",
      Stream.unwrap(
        EditorSession.use((session) => Effect.succeed(session.toolbar))
      ).pipe(
        Stream.map((state) =>
          EditorToolbarMessage.ChangedEditorState({ state })
        )
      )
    ),
  ],
  view: (h, model) => {
    const { disabled, inserts, images } = h.props;
    const single = inserts.length === 1 ? inserts[0] : undefined;
    const { state } = model;

    const format = (command: typeof ToolbarCommandSchema.Type) =>
      EditorToolbarMessage.ClickedFormat({ command });

    return h.div
      .class("ow-editor-toolbar")
      .attrs({
        role: "toolbar",
        "aria-label": "Formatting",
        "data-ow-editor-toolbar": "",
      })
      .children(
        toggle(h, "Bold", Bold, state.bold, disabled, format("bold")),
        toggle(h, "Italic", Italic, state.italic, disabled, format("italic")),
        toggle(
          h,
          "Underline",
          Underline,
          state.underline,
          disabled,
          format("underline")
        ),
        Popover(h, {
          props: {
            open: model.linkOpen,
            side: "top",
            align: "start",
            sideOffset: 8,
            finalFocus: !model.linkApplied,
          },
          onEmit: {
            RequestedOpen: () => EditorToolbarMessage.RequestedOpenLinkEditor(),
            RequestedClose: () =>
              EditorToolbarMessage.RequestedCloseLinkEditor(),
            Settled: () => undefined,
          },
          view: (popover) =>
            h.span.style({ display: "contents" }).children(
              popover
                .trigger({
                  element: h.button
                    .class("ow-tool", state.link !== null && "is-pressed")
                    .attrs({
                      type: "button",
                      "aria-label": "Link",
                      title: "Link",
                      "data-ow-takes-focus": "",
                    })
                    .disabled(disabled),
                })
                .children(Icon(h, Link2)),
              popover.portal(h.div)?.children(
                popover.positioner(h.div).children(
                  popover
                    .popup(
                      h.div
                        .class("ow-link-popup")
                        .attr("aria-label", "Link editor")
                    )
                    .children(
                      h.form
                        .class("ow-link-editor")
                        .on("submit", EditorToolbarMessage.SubmittedLink())
                        .children(
                          h.input
                            .class("ow-link-input")
                            .attrs({
                              type: "text",
                              "aria-label": "Link URL",
                              placeholder: "https://example.com",
                              autocomplete: "off",
                              inputmode: "url",
                              ...verbatim,
                            })
                            .disabled(disabled)
                            .value(model.linkValue)
                            .on("input", ({ value }) =>
                              EditorToolbarMessage.UpdatedLinkValue({ value })
                            ),
                          h.button
                            .class("btn btn-primary btn-sm")
                            .attr("type", "submit")
                            .disabled(disabled)
                            .children("Apply"),
                          h.button
                            .class("ow-tool")
                            .attrs({
                              type: "button",
                              "aria-label": "Close link editor",
                            })
                            .on(
                              "click",
                              EditorToolbarMessage.ClickedCloseLinkEditor()
                            )
                            .children(Icon(h, X))
                        )
                    )
                )
              )
            ),
        }),
        h.span.class("ow-tool-sep").attr("aria-hidden", "true"),
        toggle(
          h,
          "Bulleted list",
          List,
          state.bulletList,
          disabled,
          format("bulletList")
        ),
        toggle(
          h,
          "Numbered list",
          ListOrdered,
          state.orderedList,
          disabled,
          format("orderedList")
        ),
        toggle(
          h,
          "Quote",
          Quote,
          state.blockquote,
          disabled,
          format("blockquote")
        ),
        images &&
          button(
            h,
            "Insert inline image",
            ImagePlus,
            disabled,
            EditorToolbarMessage.ClickedInsertImage()
          ),
        h.span.class("ow-tool-sep").attr("aria-hidden", "true"),
        button(h, "Undo", Undo2, disabled, format("undo")),
        button(h, "Redo", Redo2, disabled, format("redo")),
        button(
          h,
          "Clear formatting",
          RemoveFormatting,
          disabled,
          format("clearFormatting")
        ),
        inserts.length > 0 &&
          h.span.class("ow-tool-sep").attr("aria-hidden", "true"),
        single !== undefined &&
          h.button
            .class("ow-tool")
            .attrs({
              type: "button",
              "aria-label": single.label,
              title: single.label,
              "data-ow-takes-focus": "",
            })
            .disabled(disabled)
            .on("click", EditorToolbarMessage.ClickedInsert({ id: single.id }))
            .children(Icon(h, Plus)),
        inserts.length > 1 &&
          Popover(h, {
            key: "inserts",
            props: {
              open: model.insertsOpen,
              side: "top",
              align: "start",
              sideOffset: 8,
            },
            onEmit: {
              RequestedOpen: () =>
                EditorToolbarMessage.RequestedOpenInsertsMenu(),
              RequestedClose: () =>
                EditorToolbarMessage.RequestedCloseInsertsMenu(),
              Settled: () => undefined,
            },
            view: (popover) =>
              h.span.style({ display: "contents" }).children(
                popover
                  .trigger({
                    element: h.button
                      .class("ow-tool")
                      .attrs({
                        type: "button",
                        "aria-label": "Insert",
                        title: "Insert",
                        "data-ow-takes-focus": "",
                      })
                      .disabled(disabled),
                  })
                  .children(Icon(h, Plus)),
                popover.portal(h.div)?.children(
                  popover.positioner(h.div).children(
                    popover
                      .popup(
                        h.div
                          .class("ow-inserts-menu")
                          .attr("aria-label", "Insert")
                      )
                      .children(
                        inserts.map((insert) =>
                          h.button
                            .key(insert.id)
                            .class("ow-inserts-item")
                            .attr("type", "button")
                            .on(
                              "click",
                              EditorToolbarMessage.ClickedInsert({
                                id: insert.id,
                              })
                            )
                            .children(insert.label)
                        )
                      )
                  )
                )
              ),
          })
      );
  },
});

export const EditorToolbar = EditorToolbarNoDeps.pipe(
  Component.provide([RunEditorCommand.layer, ApplyEditorLink.layer])
);
