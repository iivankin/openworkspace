import { addToast, ConfirmDialog, Icon } from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { NotebookPen, Trash2 } from "lucide";

import {
  DeleteAuthorNotes,
  failureMessage,
  GetAuthorNotes,
  NotesClient,
} from "./api";

export const PersonNotesMessage = UiSchema.TaggedEnum({
  ClickedDeleteNotes: {},
  RequestedCloseDeleteDialog: {},
  ClickedConfirmDelete: {},
  SucceededDeleteNotes: {},
  FailedDeleteNotes: { message: Schema.String },
});

/**
 * Notes' panel on a person's page under Administration → People: how many
 * notes they wrote, and deleting them. Its API asks for "Manage people" and
 * a person the caller may act on.
 */
export const PersonNotesNoDeps = Html.component({
  name: "PersonNotes",
  props: Schema.Struct({ personId: Schema.String }),
  model: Schema.Struct({ confirming: Schema.Boolean }),
  message: PersonNotesMessage,
  queries: {
    written: {
      query: GetAuthorNotes,
      args: ({ props }) => ({ params: { userId: props.personId } }),
    },
  },
  restore: () => ({ confirming: false }),
}).make({
  init: () => ({ confirming: false }),
  update: {
    ClickedDeleteNotes: ($) => $.evolve({ confirming: true }),
    RequestedCloseDeleteDialog: ($) => $.evolve({ confirming: false }),
    ClickedConfirmDelete: ($) =>
      $.evolve({ confirming: false }).run(
        DeleteAuthorNotes.make({ params: { userId: $.props.personId } }).pipe(
          Command.match({
            onSuccess: () => PersonNotesMessage.SucceededDeleteNotes(),
            onFailure: (error) =>
              PersonNotesMessage.FailedDeleteNotes({
                message: failureMessage(error),
              }),
          })
        )
      ),
    SucceededDeleteNotes: ($) =>
      $.send(ToastProvider, addToast("person-notes", "Notes deleted")),
    FailedDeleteNotes: ($, { message }) =>
      $.send(ToastProvider, addToast("person-notes", message, "error")),
  },
  view: (h, model) => {
    const { written } = h.queries;
    const count = AsyncResult.isSuccess(written) ? written.value.count : 0;
    const busy = h.isRunning(DeleteAuthorNotes);

    return h.section
      .class("card3")
      .attr("aria-label", "Notes")
      .children(
        h.header.children(
          h.span.class("ic2").children(Icon(h, NotebookPen)),
          h.div.class("grow").children(
            h.b("Notes"),
            h.small(
              AsyncResult.match(written, {
                onInitial: () => "Counting notes…",
                onFailure: () => "Couldn't count their notes.",
                onSuccess: ({ value }) =>
                  value.count === 0
                    ? "No notes yet."
                    : `${value.count} ${value.count === 1 ? "note" : "notes"}`,
              })
            )
          ),
          count > 0 &&
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(busy)
              .on("click", PersonNotesMessage.ClickedDeleteNotes())
              .children(Icon(h, Trash2), "Delete their notes")
        ),
        ConfirmDialog(h, {
          key: "delete-notes",
          open: model.confirming,
          title: "Delete this person's notes?",
          detail: "Their notes are deleted for good.",
          confirm: "Delete notes",
          danger: true,
          busy,
          onConfirm: PersonNotesMessage.ClickedConfirmDelete(),
          onCancel: PersonNotesMessage.RequestedCloseDeleteDialog(),
        })
      );
  },
});

export const PersonNotes = PersonNotesNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetAuthorNotes.layer, DeleteAuthorNotes.layer).pipe(
      Layer.provide(NotesClient.layer)
    )
  )
);
