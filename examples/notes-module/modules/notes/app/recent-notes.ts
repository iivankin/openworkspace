import { Icon } from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight, NotebookPen } from "lucide";

import { NOTES_PATH } from "../shared/module";
import { GetNotes, NotesClient } from "./api";

/** A panel on core's Home: the person's three latest notes. Read-only, so no messages. */
export const RecentNotesNoDeps = Html.component({
  name: "RecentNotes",
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
  queries: { notes: { query: GetNotes, args: () => ({}) } },
}).make({
  init: () => null,
  update: {},
  view: (h) =>
    h.div.class("notes-recent").children(
      h.a
        .class("notes-recent-head")
        .attr("href", NOTES_PATH)
        .children(Icon(h, NotebookPen), h.b("Notes"), Icon(h, ChevronRight)),
      AsyncResult.match(h.queries.notes, {
        onInitial: () => h.p.class("notes-hint").children("Loading notes…"),
        onFailure: () =>
          h.p.class("notes-hint").children("Couldn't load your notes."),
        onSuccess: ({ value }) =>
          value.notes.length === 0
            ? h.p.class("notes-hint").children("Nothing written yet.")
            : h.ul.children(
                value.notes
                  .slice(0, 3)
                  .map((note) =>
                    h.li
                      .key(note.id)
                      .children(
                        h.a
                          .attr("href", `${NOTES_PATH}#${note.id}`)
                          .children(note.title)
                      )
                  )
              ),
      })
    ),
});

export const RecentNotes = RecentNotesNoDeps.pipe(
  Component.provide(GetNotes.layer.pipe(Layer.provide(NotesClient.layer)))
);
