import { addToast, Icon } from "@open-workspace/core/ui";
import type {
  AttachmentActionContext,
  MessageActionContext,
} from "@open-workspace/email/client";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { NotebookPen } from "lucide";

import { NotesApi } from "../shared/api";
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from "../shared/module";
import { GetNotes, NotesClient, NotesTag } from "./api";

/** An API refusal's body: `{ error: { message } }`. */
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
);

/** Writes a note as the signed-in person; fails with the API's sentence. */
const addNote = (title: string, body: string) =>
  Effect.gen(function* () {
    const client = yield* HttpApiClient.make(NotesApi);
    yield* client.notes.create({
      payload: {
        title: title.slice(0, NOTE_TITLE_MAX),
        body: body.slice(0, NOTE_BODY_MAX),
      },
    });
  }).pipe(
    Effect.mapError((error) =>
      Option.match(decodeRefusal(error), {
        onNone: () => "Couldn't save the note. Try again.",
        onSome: (refusal) => refusal.error.message,
      })
    )
  );

/** Mail's "Create note" on a message: its subject, sender and date. */
export const noteFromMessage = (context: MessageActionContext) => {
  const sender = context.from.name
    ? `${context.from.name} <${context.from.address}>`
    : context.from.address;

  return addNote(
    context.subject || "(no subject)",
    `From ${sender}, ${new Date(context.date).toLocaleString("en")}`
  ).pipe(Effect.as("Note created"));
};

/** Mail's "Save as note" on an attachment: a text file's text, else its name. */
export const noteFromAttachment = (context: AttachmentActionContext) =>
  Effect.gen(function* () {
    const { attachment } = context;

    const body = attachment.contentType.startsWith("text/")
      ? yield* context.content().pipe(
          Effect.flatMap((blob) =>
            Effect.tryPromise({
              try: () => blob.text(),
              catch: () => "The attachment couldn't be read.",
            })
          )
        )
      : `${attachment.filename} (${attachment.contentType})`;

    yield* addNote(attachment.filename, body);

    return "Note saved";
  });

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;

/** The addresses a note's text mentions. */
const mentionedAddresses = (text: string) => text.match(ADDRESS) ?? [];

/* ------------------------------------------------------------------ */
/* The card on a message that carries a note                           */
/* ------------------------------------------------------------------ */

const NoteCardMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  SucceededAdd: {},
  FailedAdd: { message: Schema.String },
});

/** Downloads the attached note and adds it to the reader's notes. */
class AddAttachedNote extends Command.Service<AddAttachedNote>()(
  "notes/AddAttachedNote",
  {
    args: { title: Schema.String, url: Schema.String },
    success: NoteCardMessage,
    invalidates: () => [NotesTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<HttpClient.HttpClient>();

      return ({ title, url }) =>
        Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient;
          const response = yield* http.get(url);

          if (response.status >= 400) {
            return yield* Effect.fail("Couldn't download the note");
          }

          yield* addNote(title, yield* response.text);
        }).pipe(
          Effect.provide(context),
          Effect.match({
            onSuccess: () => NoteCardMessage.SucceededAdd(),
            onFailure: (error) =>
              NoteCardMessage.FailedAdd({
                message: Predicate.isString(error)
                  ? error
                  : "Couldn't add the note. Try again.",
              }),
          })
        );
    })
  );
}

/** Mail's card on a message that carries a note (a Markdown file): adds it to the reader's. */
export const NoteCard = Html.component({
  name: "NoteCard",
  props: Schema.Struct({ title: Schema.String, url: Schema.String }),
  model: Schema.Struct({
    state: Schema.Literals(["idle", "adding", "added"]),
    error: Schema.NullOr(Schema.String),
  }),
  message: NoteCardMessage,
  restore: (model) => ({
    ...model,
    state: model.state === "adding" ? ("idle" as const) : model.state,
  }),
})
  .make({
    init: () => ({ state: "idle" as const, error: null }),
    update: {
      ClickedAdd: ($) =>
        $.model.state === "idle"
          ? $.evolve({ state: "adding", error: null }).run(
              AddAttachedNote.make({ title: $.props.title, url: $.props.url })
            )
          : $.model,
      SucceededAdd: ($) =>
        $.evolve({ state: "added" }).send(
          ToastProvider,
          addToast("note-card", "Note added to yours")
        ),
      FailedAdd: ($, { message }) =>
        $.evolve({ state: "idle", error: message }),
    },
    view: (h, model) =>
      h.section
        .class("notes-mail-card")
        .attr("aria-label", "Attached note")
        .children(
          Icon(h, NotebookPen),
          h.p.children(
            "A note is attached: ",
            h.b(h.props.title),
            model.error === null
              ? null
              : h.small.attr("role", "alert").children(model.error)
          ),
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(model.state !== "idle")
            .on("click", NoteCardMessage.ClickedAdd())
            .children(model.state === "added" ? "Added" : "Add to my notes")
        ),
  })
  .pipe(Component.provide(AddAttachedNote.layer));

/* ------------------------------------------------------------------ */
/* The side panel: notes that mention the sender                        */
/* ------------------------------------------------------------------ */

/** Mail's side panel: the person's notes that mention the sender. */
export const SenderNotes = Html.component({
  name: "SenderNotes",
  props: Schema.Struct({
    address: Schema.String,
    name: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
  queries: { notes: { query: GetNotes, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: {},
    view: (h) =>
      AsyncResult.match(h.queries.notes, {
        onInitial: () => h.p.class("notes-hint").children("Loading notes…"),
        onFailure: () =>
          h.p.class("notes-hint").children("Couldn't load your notes."),
        onSuccess: ({ value }) => {
          const sender = h.props.address.toLowerCase();

          const mentioning = value.notes.filter((note) =>
            mentionedAddresses(`${note.title}\n${note.body}`).some(
              (address) => address.toLowerCase() === sender
            )
          );

          return mentioning.length === 0
            ? h.p
                .class("notes-hint")
                .children(
                  `No notes mention ${h.props.name ?? h.props.address}.`
                )
            : h.ul
                .class("notes-mentions")
                .attr("aria-label", "Notes mentioning the sender")
                .children(
                  mentioning.map((note) =>
                    h.li.key(note.id).children(h.b(note.title), h.p(note.body))
                  )
                );
        },
      }),
  })
  .pipe(
    Component.provide(GetNotes.layer.pipe(Layer.provide(NotesClient.layer)))
  );

/* ------------------------------------------------------------------ */
/* The composer: attach a note, link to a note, suggest addresses       */
/* ------------------------------------------------------------------ */

const NotePickerEvents = UiSchema.TaggedEnum({
  PickedNote: { id: Schema.String, title: Schema.String, body: Schema.String },
});

/**
 * Mail's composer source ("Notes" in Add attachments) and insert ("Link to
 * a note"): the person's notes, one button each.
 */
export const NotePicker = Html.component({
  name: "NotePicker",
  model: Schema.Null,
  message: NotePickerEvents,
  events: NotePickerEvents,
  queries: { notes: { query: GetNotes, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: ($, message) => $.emit(message),
    view: (h) =>
      AsyncResult.match(h.queries.notes, {
        onInitial: () => h.p.class("notes-hint").children("Loading notes…"),
        onFailure: () =>
          h.p.class("notes-hint").children("Couldn't load your notes."),
        onSuccess: ({ value }) =>
          value.notes.length === 0
            ? h.p.class("notes-hint").children("No notes yet.")
            : h.ul
                .class("notes-pick")
                .attr("aria-label", "Your notes")
                .children(
                  value.notes.map((note) =>
                    h.li.key(note.id).children(
                      h.button
                        .attr("type", "button")
                        .on(
                          "click",
                          NotePickerEvents.PickedNote({
                            id: note.id,
                            title: note.title,
                            body: note.body,
                          })
                        )
                        .children(note.title)
                    )
                  )
                ),
      }),
  })
  .pipe(
    Component.provide(GetNotes.layer.pipe(Layer.provide(NotesClient.layer)))
  );

/** Mail's recipient source: addresses the person's notes mention. */
export const mentionedRecipients = (query: string) =>
  Effect.gen(function* () {
    const client = yield* NotesClient;
    const { notes } = yield* client.notes.list();
    const needle = query.trim().toLowerCase();
    const seen = new Set<string>();

    return notes.flatMap((note) =>
      mentionedAddresses(`${note.title}\n${note.body}`).flatMap((address) => {
        const key = address.toLowerCase();

        if (!key.includes(needle) || seen.has(key)) return [];
        seen.add(key);

        return [{ address }];
      })
    );
  }).pipe(Effect.provide(NotesClient.layer));
