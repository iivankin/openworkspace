import {
  addToast,
  AppRoute,
  ConfirmDialog,
  EmptyState,
  Icon,
  LoadFailed,
  LoadingRows,
  PageHeader,
  takeSharedContent,
} from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema, Validation } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { NotebookPen, Trash2 } from "lucide";

import type { Note } from "../shared/api";
import { NOTE_BODY_MAX, NOTE_TITLE_MAX, NOTES_PATH } from "../shared/module";
import type { NoteOrder } from "../shared/module";
import {
  CreateNote,
  DeleteNote,
  failureMessage,
  formatDate,
  GetNotes,
  NotesClient,
  NotesTag,
} from "./api";

const NoteForm = Validation.make({
  title: {
    required: "Give the note a title",
    rules: [Validation.Rule.maxLength(NOTE_TITLE_MAX)],
  },
  body: { rules: [Validation.Rule.maxLength(NOTE_BODY_MAX)] },
});

const TitleInput = Html.ref("NoteTitle", "input");

const Confirming = Schema.Struct({ id: Schema.String, title: Schema.String });

export const NotesPageMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { value: Schema.String },
  UpdatedBody: { value: Schema.String },
  SubmittedNoteForm: {},
  SucceededCreateNote: {},
  FailedCreateNote: { message: Schema.String },
  ClickedDelete: { note: Confirming },
  RequestedCloseDeleteDialog: {},
  ClickedConfirmDelete: {},
  FailedDeleteNote: { message: Schema.String },
  SucceededSaveSharedNote: {},
  FailedSaveSharedNote: { message: Schema.String },
});

type Msg = typeof NotesPageMessage.Type;

const NotesPageModel = Schema.Struct({
  form: NoteForm.State,
  submitting: Schema.Boolean,
  confirming: Schema.NullOr(Confirming),
  /** Why the last note wasn't added. */
  error: Schema.NullOr(Schema.String),
});

/**
 * Saves what the share sheet sent ("Save as note"): its title, text, link
 * and text files. The content is read once; nothing left means no note.
 */
export class SaveSharedNote extends Command.Service<SaveSharedNote>()(
  "notes/SaveSharedNote",
  { args: {}, success: NotesPageMessage, invalidates: () => [NotesTag] }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* NotesClient;

      return () =>
        Effect.gen(function* () {
          // Unreadable counts as nothing shared.
          const shared = yield* Effect.tryPromise(() =>
            takeSharedContent()
          ).pipe(Effect.orElseSucceed(() => null));

          if (shared === null) {
            return NotesPageMessage.FailedSaveSharedNote({
              message: "Nothing was shared, or it was already saved.",
            });
          }

          const files = yield* Effect.tryPromise(() =>
            Promise.all(shared.files.map((file) => file.text()))
          ).pipe(Effect.option);

          if (files._tag === "None") {
            return NotesPageMessage.FailedSaveSharedNote({
              message: "The shared files couldn't be read.",
            });
          }

          const title =
            shared.title ??
            shared.text?.split("\n")[0] ??
            shared.files[0]?.name ??
            "Shared";

          const body = [shared.text, shared.url, ...files.value]
            .filter(Boolean)
            .join("\n\n");

          return yield* client.notes
            .create({
              payload: {
                title: title.slice(0, NOTE_TITLE_MAX),
                body: body.slice(0, NOTE_BODY_MAX),
              },
            })
            .pipe(
              Effect.match({
                onSuccess: () => NotesPageMessage.SucceededSaveSharedNote(),
                onFailure: (error) =>
                  NotesPageMessage.FailedSaveSharedNote({
                    message: failureMessage(error),
                  }),
              })
            );
        });
    })
  );
}

/** The app's screen, at /notes: write a note, then the ones you wrote. */
export const NotesPageNoDeps = Html.component({
  name: "NotesPage",
  props: Schema.Struct({ shared: Schema.Boolean }),
  model: NotesPageModel,
  message: NotesPageMessage,
  queries: { notes: { query: GetNotes, args: () => ({}) } },
  restore: (model) => ({ ...model, submitting: false, confirming: null }),
}).make({
  init: ($) => {
    const model = {
      form: NoteForm.init({ title: "", body: "" }),
      submitting: false,
      confirming: null,
      error: null,
    };

    return $.props.shared ? $.set(model).run(SaveSharedNote.make({})) : model;
  },
  update: {
    UpdatedTitle: ($, { value }) =>
      $.evolve({ form: NoteForm.change("title", value) }),
    UpdatedBody: ($, { value }) =>
      $.evolve({ form: NoteForm.change("body", value) }),
    SubmittedNoteForm: ($) => {
      if ($.model.submitting) return $.model;
      const form = NoteForm.submit($.model.form);

      return Option.match(NoteForm.validate(form).value, {
        onNone: () =>
          $.evolve({ form }).run(
            HtmlCommand.focus(TitleInput, () => Component.noop)
          ),
        onSome: ({ title, body }) =>
          $.evolve({ form, submitting: true, error: null }).run(
            CreateNote.make({ payload: { title, body } }).pipe(
              Command.match({
                onSuccess: () => NotesPageMessage.SucceededCreateNote(),
                onFailure: (error) =>
                  NotesPageMessage.FailedCreateNote({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
      });
    },
    SucceededCreateNote: ($) =>
      $.evolve({
        submitting: false,
        form: NoteForm.init({ title: "", body: "" }),
      }),
    FailedCreateNote: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
    ClickedDelete: ($, { note }) => $.evolve({ confirming: note }),
    RequestedCloseDeleteDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($) => {
      const note = $.model.confirming;

      if (note === null) return $.model;

      return $.evolve({ confirming: null }).run(
        DeleteNote.make({ params: { id: note.id } }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              NotesPageMessage.FailedDeleteNote({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    FailedDeleteNote: ($, { message }) =>
      $.send(ToastProvider, addToast("note-delete", message, "error")),
    // Saved: back to /notes, so a reload doesn't look for it again.
    SucceededSaveSharedNote: ($) =>
      $.send(ToastProvider, addToast("note-shared", "Note saved")).run(
        // The app's Router knows only its own routes; a module's path is `Module`.
        Router.replace(
          AppRoute,
          AppRoute.Module({ params: { "*": NOTES_PATH.slice(1) } })
        ).pipe(Command.asNoop)
      ),
    FailedSaveSharedNote: ($, { message }) =>
      $.send(ToastProvider, addToast("note-shared", message, "error")),
  },
  view: (h, model) => {
    const { fields } = NoteForm.validate(model.form);

    const titleError =
      fields.title._tag === "Invalid" ? fields.title.errors[0] : undefined;

    const { confirming } = model;

    return h.div.class("page notes").children(
      PageHeader(h, "Notes", "Your notes are yours alone."),
      composer(h, model, titleError),
      AsyncResult.match(h.queries.notes, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "your notes"),
        onSuccess: ({ value }) => noteList(h, value),
      }),
      ConfirmDialog(h, {
        key: "delete",
        open: confirming !== null,
        title: `Delete “${confirming?.title ?? "note"}”?`,
        detail: "The note is gone for good.",
        confirm: "Delete note",
        danger: true,
        onConfirm: NotesPageMessage.ClickedConfirmDelete(),
        onCancel: NotesPageMessage.RequestedCloseDeleteDialog(),
      })
    );
  },
});

function composer(
  h: Html.H<Msg>,
  model: typeof NotesPageModel.Type,
  titleError: string | undefined
) {
  const { title, body } = model.form.values;

  return h.form
    .class("notes-composer")
    .attrs({ "aria-label": "New note", novalidate: "" })
    .on("submit", NotesPageMessage.SubmittedNoteForm())
    .children(
      h.label.class("notes-sr").attr("for", h.id("title")).children("Title"),
      h.input
        .ref(TitleInput)
        .class("notes-title")
        .attrs({
          id: h.id("title"),
          placeholder: "Title",
          maxlength: String(NOTE_TITLE_MAX),
          "aria-invalid": titleError === undefined ? undefined : "true",
          "aria-describedby": h.id("title-error"),
        })
        .value(title)
        .on("input", ({ value }) => NotesPageMessage.UpdatedTitle({ value })),
      h.label.class("notes-sr").attr("for", h.id("body")).children("Note"),
      h.textarea
        .class("notes-body")
        .attrs({
          id: h.id("body"),
          rows: "4",
          placeholder: "Write something down…",
          maxlength: String(NOTE_BODY_MAX),
        })
        .value(body)
        .on("input", ({ value }) => NotesPageMessage.UpdatedBody({ value }))
        .on(
          "keydown",
          ({ key, ctrl, meta }) =>
            key === "Enter" && (ctrl || meta)
              ? NotesPageMessage.SubmittedNoteForm()
              : undefined,
          { preventDefault: true }
        ),
      h.footer.children(
        h.span
          .class("err")
          .attrs({ id: h.id("title-error"), role: "alert" })
          .children(titleError ?? model.error ?? ""),
        h.small.class("notes-hint").children("Ctrl or ⌘ + Enter adds it"),
        h.button
          .class("btn btn-primary btn-sm")
          .attr("type", "submit")
          .disabled(model.submitting)
          .children(model.submitting ? "Adding…" : "Add note")
      )
    );
}

function noteList(
  h: Html.H<Msg>,
  value: { readonly notes: readonly Note[]; readonly order: NoteOrder }
) {
  const { notes, order } = value;

  return h.section.attr("aria-labelledby", h.id("count")).children(
    h.div.class("notes-head").children(
      h.h2
        .attr("id", h.id("count"))
        .children(notes.length === 1 ? "1 note" : `${notes.length} notes`),
      h.a
        .class("link")
        .attr("href", AppRoute.Settings.href({ params: { section: "notes" } }))
        .children(order === "title" ? "By title" : "Newest first")
    ),
    notes.length === 0
      ? h.div.class("group").children(
          EmptyState(h, {
            icon: NotebookPen,
            title: "Nothing written yet",
            detail:
              "Write your first note above. Apps you connect over MCP can read your notes too.",
          })
        )
      : h.ul
          .class("group notes-list notes-rows")
          .attr("aria-label", "Your notes")
          .children(
            notes.map((note) =>
              h.li
                .key(note.id)
                .class("row")
                .attr("id", note.id)
                .children(
                  h.div
                    .class("grow")
                    .children(
                      h.b.class("notes-item-title").children(note.title),
                      note.body !== "" &&
                        h.p.class("notes-text").children(note.body),
                      h.small(formatDate(note.createdAt))
                    ),
                  h.button
                    .class("link link-danger")
                    .attrs({
                      type: "button",
                      "aria-label": `Delete ${note.title}`,
                    })
                    .on(
                      "click",
                      NotesPageMessage.ClickedDelete({
                        note: { id: note.id, title: note.title },
                      })
                    )
                    .children(Icon(h, Trash2))
                )
            )
          )
  );
}

export const NotesPage = NotesPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetNotes.layer,
      CreateNote.layer,
      DeleteNote.layer,
      SaveSharedNote.layer,
      Router.Replace.layer
    ).pipe(Layer.provideMerge(NotesClient.layer))
  )
);
