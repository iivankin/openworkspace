import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Schema, SchemaTransformation } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";

import {
  MANAGE_NOTES_SCOPE,
  NOTE_BODY_MAX,
  NOTE_TITLE_MAX,
  NOTES_READ_SCOPE,
  NOTES_WRITE_SCOPE,
  noteOrders,
} from "./module";

/**
 * Notes' JSON API as an Effect HttpApi: the Worker implements it
 * (worker/api.ts), the browser derives its queries and Commands from it.
 * Bodies keep the workspace's wire format: `{ ok: true, ... }`, and
 * `{ ok: false, error: { code, message } }` (`ApiFailure`) on failure.
 */

const ok = { ok: Schema.Literal(true) };

export const Note = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});

export type Note = typeof Note.Type;

export const NoteOrder = Schema.Literals(noteOrders);

/** A check whose sentence follows the field's name: "Title is required". */
const plain = (message: string) => ({ message, readable: "plain" as const });

export const NoteInput = Schema.Struct({
  title: Schema.String.pipe(
    Schema.decodeTo(Schema.String, SchemaTransformation.trim())
  ).check(
    Schema.isMinLength(1, plain("is required")),
    Schema.isMaxLength(
      NOTE_TITLE_MAX,
      plain(`can be at most ${NOTE_TITLE_MAX} characters`)
    )
  ),
  body: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(
        NOTE_BODY_MAX,
        plain(`can be at most ${NOTE_BODY_MAX} characters`)
      )
    )
  ),
});

/**
 * Answers a payload that doesn't decode with a 400 BAD_REQUEST sentence, as
 * the Hono routes' zod validator did. Implemented in worker/api.ts.
 */
export class ReadableNotesInput extends HttpApiMiddleware.Service<ReadableNotesInput>()(
  "notes/ReadableNotesInput",
  { error: ApiFailure }
) {}

/**
 * The signed-in person's own notes, for the browser and, through the MCP
 * server, for apps: each endpoint names the OAuth scope a token needs.
 */
export class NotesGroup extends HttpApiGroup.make("notes")
  .add(
    HttpApiEndpoint.get("list", "/api/notes", {
      success: Schema.Struct({
        ...ok,
        order: NoteOrder,
        notes: Schema.Array(Note),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_READ_SCOPE] }),
    HttpApiEndpoint.post("create", "/api/notes", {
      payload: NoteInput,
      success: Schema.Struct({ ...ok, note: Note }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_WRITE_SCOPE] }),
    HttpApiEndpoint.get("preferences", "/api/notes/preferences", {
      success: Schema.Struct({ ...ok, order: NoteOrder }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_READ_SCOPE] }),
    HttpApiEndpoint.put("savePreferences", "/api/notes/preferences", {
      payload: Schema.Struct({ order: NoteOrder }),
      success: Schema.Struct({ ...ok, order: NoteOrder }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_WRITE_SCOPE] }),
    HttpApiEndpoint.delete("delete", "/api/notes/:id", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_WRITE_SCOPE] })
  )
  // The last middleware runs first: signed in, then the payload.
  .middleware(ReadableNotesInput)
  .middleware(Authenticated) {}

/**
 * Everyone's notes, under /api/admin/notes, for members given "Manage notes"
 * (administrators always are). Core leaves /api/admin/<section> of a module
 * to the module, so the handlers check the permission themselves.
 */
export class NotesAdminGroup extends HttpApiGroup.make("notesAdmin")
  .add(
    HttpApiEndpoint.get("list", "/api/admin/notes", {
      success: Schema.Struct({
        ...ok,
        notes: Schema.Array(
          Schema.Struct({ ...Note.fields, authorName: Schema.String })
        ),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MANAGE_NOTES_SCOPE] }),
    HttpApiEndpoint.delete("delete", "/api/admin/notes/:id", {
      params: { id: Schema.String },
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MANAGE_NOTES_SCOPE] })
  )
  .middleware(Authenticated) {}

/**
 * A person's notes, for their page under Administration → People: whoever
 * may manage people sees how many they wrote and may delete them. No OAuth
 * scope, so only the browser may call these.
 */
export class NoteAuthorsGroup extends HttpApiGroup.make("noteAuthors")
  .add(
    HttpApiEndpoint.get("count", "/api/admin/note-authors/:userId", {
      params: { userId: Schema.String },
      success: Schema.Struct({ ...ok, count: Schema.Number }),
      error: ApiFailure,
    }),
    HttpApiEndpoint.delete("delete", "/api/admin/note-authors/:userId", {
      params: { userId: Schema.String },
      success: Schema.Struct({ ...ok, deleted: Schema.Number }),
      error: ApiFailure,
    })
  )
  .middleware(Authenticated) {}

export class NotesApi extends HttpApi.make("notes")
  .add(NotesGroup)
  .add(NotesAdminGroup)
  .add(NoteAuthorsGroup) {}
