import {
  addToast,
  ConfirmDialog,
  EmptyState,
  Icon,
  LoadFailed,
  LoadingRows,
  PageHeader,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ScrollText, Trash2 } from "lucide";

import {
  DeleteAnyNote,
  failureMessage,
  formatDate,
  GetAllNotes,
  NotesClient,
} from "./api";

const Confirming = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  authorName: Schema.String,
});

export const NotesAdminMessage = UiSchema.TaggedEnum({
  ClickedDelete: { note: Confirming },
  RequestedCloseDeleteDialog: {},
  ClickedConfirmDelete: {},
  SucceededDeleteNote: {},
  FailedDeleteNote: { message: Schema.String },
});

/**
 * Administration → Notes: every note, for members given "Manage notes".
 * Core lists the section only for them, and the API checks it again.
 */
export const NotesAdminNoDeps = Html.component({
  name: "NotesAdmin",
  model: Schema.Struct({ confirming: Schema.NullOr(Confirming) }),
  message: NotesAdminMessage,
  queries: { notes: { query: GetAllNotes, args: () => ({}) } },
  restore: () => ({ confirming: null }),
}).make({
  init: () => ({ confirming: null }),
  update: {
    ClickedDelete: ($, { note }) => $.evolve({ confirming: note }),
    RequestedCloseDeleteDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($) => {
      const note = $.model.confirming;

      if (note === null) return $.model;

      return $.evolve({ confirming: null }).run(
        DeleteAnyNote.make({ params: { id: note.id } }).pipe(
          Command.match({
            onSuccess: () => NotesAdminMessage.SucceededDeleteNote(),
            onFailure: (error) =>
              NotesAdminMessage.FailedDeleteNote({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededDeleteNote: ($) =>
      $.send(ToastProvider, addToast("notes-admin", "Note deleted")),
    FailedDeleteNote: ($, { message }) =>
      $.send(ToastProvider, addToast("notes-admin", message, "error")),
  },
  view: (h, model) => {
    const { confirming } = model;

    return h.div.class("settings-section").children(
      PageHeader(h, "Notes", "Every note in the workspace, newest first."),
      AsyncResult.match(h.queries.notes, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "the workspace's notes"),
        onSuccess: ({ value }) =>
          value.notes.length === 0
            ? h.div.class("group").children(
                EmptyState(h, {
                  icon: ScrollText,
                  title: "No notes yet",
                  detail:
                    "Notes people write in the Notes app are listed here.",
                })
              )
            : h.ul
                .class("group notes-rows")
                .attr("aria-label", "Notes")
                .children(
                  value.notes.map((note) =>
                    h.li
                      .key(note.id)
                      .class("row")
                      .children(
                        h.div
                          .class("grow")
                          .children(
                            h.b(note.title),
                            h.small(
                              `${note.authorName}, ${formatDate(note.createdAt)}`
                            )
                          ),
                        h.button
                          .class("link link-danger")
                          .attrs({
                            type: "button",
                            "aria-label": `Delete ${note.title}`,
                          })
                          .disabled(
                            h.isRunning(DeleteAnyNote, {
                              params: { id: note.id },
                            })
                          )
                          .on(
                            "click",
                            NotesAdminMessage.ClickedDelete({
                              note: {
                                id: note.id,
                                title: note.title,
                                authorName: note.authorName,
                              },
                            })
                          )
                          .children(Icon(h, Trash2))
                      )
                  )
                ),
      }),
      ConfirmDialog(h, {
        key: "delete",
        open: confirming !== null,
        title: `Delete “${confirming?.title ?? "note"}”?`,
        detail: `${confirming?.authorName ?? "Its author"} loses this note for good.`,
        confirm: "Delete note",
        danger: true,
        onConfirm: NotesAdminMessage.ClickedConfirmDelete(),
        onCancel: NotesAdminMessage.RequestedCloseDeleteDialog(),
      })
    );
  },
});

export const NotesAdmin = NotesAdminNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetAllNotes.layer, DeleteAnyNote.layer).pipe(
      Layer.provide(NotesClient.layer)
    )
  )
);
