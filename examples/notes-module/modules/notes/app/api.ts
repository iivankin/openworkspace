import { ApiFailure } from "@open-workspace/core/shared/api";
import { Context, Layer, Schema } from "effect";
import { HttpApiClient } from "effect/http-api";
import { Query, UiHttpApi } from "effect/ui";

import { NotesApi } from "../shared/api";

/** The Notes API's typed client. The app's entry provides the `HttpClient`. */
export class NotesClient extends Context.Service<
  NotesClient,
  HttpApiClient.ForApi<typeof NotesApi>
>()("notes/NotesClient") {
  static readonly layer = Layer.effect(
    NotesClient,
    HttpApiClient.make(NotesApi)
  );
}

/** Every read of notes carries this tag; every write invalidates it. */
export const NotesTag = Query.Tag("notes/notes");

/** GET /api/notes: the person's notes, in the order they chose. */
export class GetNotes extends UiHttpApi.QueryService<GetNotes>()(
  "notes/GetNotes",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "list",
    staleTime: "30 seconds",
    tags: [NotesTag],
  }
) {}

/** POST /api/notes. */
export class CreateNote extends UiHttpApi.CommandService<CreateNote>()(
  "notes/CreateNote",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "create",
    invalidates: () => [NotesTag],
  }
) {}

/** DELETE /api/notes/:id: the list drops the note at once. */
export class DeleteNote extends UiHttpApi.CommandService<DeleteNote>()(
  "notes/DeleteNote",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "delete",
    runGroup: ["params"],
    optimistic: ({ params }) => [
      GetNotes.patchAll((list) => ({
        ...list,
        notes: list.notes.filter((note) => note.id !== params.id),
      })),
    ],
  }
) {}

/** GET /api/notes/preferences. */
export class GetPreferences extends UiHttpApi.QueryService<GetPreferences>()(
  "notes/GetPreferences",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "preferences",
    staleTime: "1 minute",
    tags: [NotesTag],
  }
) {}

/** PUT /api/notes/preferences: the list's order changes with it. */
export class SavePreferences extends UiHttpApi.CommandService<SavePreferences>()(
  "notes/SavePreferences",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "savePreferences",
    invalidates: () => [NotesTag],
    optimistic: ({ payload }) => [
      GetPreferences.patchAll((preferences) => ({
        ...preferences,
        order: payload.order,
      })),
    ],
  }
) {}

/** Administration's reads: everyone's notes, and how many one person wrote. */
export const AdminNotesTag = Query.Tag("notes/admin");

/** GET /api/admin/notes: every note, newest first, with its author. */
export class GetAllNotes extends UiHttpApi.QueryService<GetAllNotes>()(
  "notes/GetAllNotes",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notesAdmin",
    endpoint: "list",
    staleTime: "30 seconds",
    tags: [AdminNotesTag],
  }
) {}

/** DELETE /api/admin/notes/:id: anyone's note. */
export class DeleteAnyNote extends UiHttpApi.CommandService<DeleteAnyNote>()(
  "notes/DeleteAnyNote",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notesAdmin",
    endpoint: "delete",
    runGroup: ["params"],
    invalidates: () => [AdminNotesTag, NotesTag],
  }
) {}

/** GET /api/admin/note-authors/:userId: how many notes a person wrote. */
export class GetAuthorNotes extends UiHttpApi.QueryService<GetAuthorNotes>()(
  "notes/GetAuthorNotes",
  {
    api: NotesApi,
    client: NotesClient,
    group: "noteAuthors",
    endpoint: "count",
    staleTime: "30 seconds",
    tags: [AdminNotesTag],
  }
) {}

/** DELETE /api/admin/note-authors/:userId: all of a person's notes. */
export class DeleteAuthorNotes extends UiHttpApi.CommandService<DeleteAuthorNotes>()(
  "notes/DeleteAuthorNotes",
  {
    api: NotesApi,
    client: NotesClient,
    group: "noteAuthors",
    endpoint: "delete",
    invalidates: () => [AdminNotesTag, NotesTag],
  }
) {}

/** The endpoints' refusals (`{ ok: false, error: { code, message } }`), as the API declares them. */
const isRefusal = Schema.is(Schema.Union(ApiFailure));

/**
 * The API's own sentence for a refused call, or what to do when it couldn't
 * be reached (a transport or decoding error, whose message is for developers).
 */
export function failureMessage(error: ApiFailure | { readonly _tag: string }) {
  return isRefusal(error)
    ? error.error.message
    : "Couldn't reach the workspace. Check your connection and try again.";
}

const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export const formatDate = (value: string) => dateFormat.format(new Date(value));
