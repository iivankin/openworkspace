import {
  can,
  createDb,
  createId,
  deferWebhookTask,
  fail,
  queueWebhookEvent,
  run,
  userTargetRefusal,
  WorkerRequest,
} from "@open-workspace/core/module";
import type { MountedApi } from "@open-workspace/core/module";
import { users } from "@open-workspace/core/schema";
import { required } from "@open-workspace/core/shared";
import { CurrentUser } from "@open-workspace/core/shared/api";
import { and, asc, count, desc, eq } from "drizzle-orm";
import type { SchemaIssue } from "effect";
import { Effect, Layer, Predicate } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { NotesApi, ReadableNotesInput } from "../shared/api";
import { MANAGE_NOTES, NOTE_CREATED_EVENT } from "../shared/module";
import { notePreferences, notes } from "./schema";

function publicNote(note: typeof notes.$inferSelect) {
  return {
    id: note.id,
    title: note.title,
    body: note.body,
    createdAt: note.createdAt.toISOString(),
  };
}

/** The person's own notes; `Authenticated` has checked the session or the token's scope. */
const NotesHandlers = HttpApiBuilder.group(NotesApi, "notes", (handlers) =>
  handlers
    .handle("list", () =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;
        const db = createDb(c.env.DB);

        const [preferences] = yield* run(() =>
          db
            .select()
            .from(notePreferences)
            .where(eq(notePreferences.userId, user.id))
        );

        const order = preferences?.order ?? "newest";

        const rows = yield* run(() =>
          db
            .select()
            .from(notes)
            .where(eq(notes.authorUserId, user.id))
            .orderBy(
              order === "title" ? asc(notes.title) : desc(notes.createdAt)
            )
        );

        return { ok: true as const, order, notes: rows.map(publicNote) };
      })
    )
    .handle("create", ({ payload }) =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;

        const [note] = yield* run(() =>
          createDb(c.env.DB)
            .insert(notes)
            .values({
              id: createId("note"),
              authorUserId: user.id,
              title: payload.title,
              body: payload.body ?? "",
            })
            .returning()
        );

        const created = publicNote(
          required(note, "the insert returns the note it wrote")
        );

        // Webhooks go out from the queue; a failure to queue never fails the request.
        deferWebhookTask((eventId) =>
          queueWebhookEvent(c.env, {
            eventId,
            eventType: NOTE_CREATED_EVENT,
            occurredAt: Date.now(),
            source: {
              kind: "data",
              data: { note: created, author: { id: user.id, name: user.name } },
            },
          })
        );

        return { ok: true as const, note: created };
      })
    )
    .handle("preferences", () =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;

        const [row] = yield* run(() =>
          createDb(c.env.DB)
            .select()
            .from(notePreferences)
            .where(eq(notePreferences.userId, user.id))
        );

        return { ok: true as const, order: row?.order ?? "newest" };
      })
    )
    .handle("savePreferences", ({ payload: { order } }) =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;
        yield* run(() =>
          createDb(c.env.DB)
            .insert(notePreferences)
            .values({ userId: user.id, order })
            .onConflictDoUpdate({
              target: notePreferences.userId,
              set: { order },
            })
        );

        return { ok: true as const, order };
      })
    )
    .handle("delete", ({ params }) =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;

        const deleted = yield* run(() =>
          createDb(c.env.DB)
            .delete(notes)
            .where(
              and(eq(notes.id, params.id), eq(notes.authorUserId, user.id))
            )
            .returning({ id: notes.id })
        );

        if (!deleted.length) return yield* fail("NOT_FOUND", "Note not found");

        return { ok: true as const };
      })
    )
);

/** "Manage notes", which administrators always hold. */
const requireManageNotes = Effect.gen(function* () {
  const c = yield* WorkerRequest;

  if (!can(c, MANAGE_NOTES)) {
    return yield* fail(
      "FORBIDDEN",
      "You do not have permission to manage this"
    );
  }
});

const NotesAdminHandlers = HttpApiBuilder.group(
  NotesApi,
  "notesAdmin",
  (handlers) =>
    handlers
      .handle("list", () =>
        Effect.gen(function* () {
          yield* requireManageNotes;
          const c = yield* WorkerRequest;

          const rows = yield* run(() =>
            createDb(c.env.DB)
              .select({ note: notes, authorName: users.name })
              .from(notes)
              .innerJoin(users, eq(users.id, notes.authorUserId))
              .orderBy(desc(notes.createdAt))
          );

          return {
            ok: true as const,
            notes: rows.map((row) => ({
              ...publicNote(row.note),
              authorName: row.authorName,
            })),
          };
        })
      )
      .handle("delete", ({ params }) =>
        Effect.gen(function* () {
          yield* requireManageNotes;
          const c = yield* WorkerRequest;

          const deleted = yield* run(() =>
            createDb(c.env.DB)
              .delete(notes)
              .where(eq(notes.id, params.id))
              .returning({ id: notes.id })
          );

          if (!deleted.length) {
            return yield* fail("NOT_FOUND", "Note not found");
          }

          return { ok: true as const };
        })
      )
);

/** "Manage people", and a person the caller may act on (an administrator only by one). */
const requireManageable = (userId: string) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    if (!can(c, "manage_people")) {
      return yield* fail(
        "FORBIDDEN",
        "You do not have permission to manage this"
      );
    }

    const refusal = yield* run(() =>
      userTargetRefusal(c, createDb(c.env.DB), [userId])
    );

    if (refusal) return yield* fail(refusal.code, refusal.message);
  });

const NoteAuthorsHandlers = HttpApiBuilder.group(
  NotesApi,
  "noteAuthors",
  (handlers) =>
    handlers
      .handle("count", ({ params }) =>
        Effect.gen(function* () {
          yield* requireManageable(params.userId);
          const c = yield* WorkerRequest;

          const [row] = yield* run(() =>
            createDb(c.env.DB)
              .select({ count: count() })
              .from(notes)
              .where(eq(notes.authorUserId, params.userId))
          );

          return { ok: true as const, count: row?.count ?? 0 };
        })
      )
      .handle("delete", ({ params }) =>
        Effect.gen(function* () {
          yield* requireManageable(params.userId);
          const c = yield* WorkerRequest;

          const deleted = yield* run(() =>
            createDb(c.env.DB)
              .delete(notes)
              .where(eq(notes.authorUserId, params.userId))
              .returning({ id: notes.id })
          );

          return { ok: true as const, deleted: deleted.length };
        })
      )
);

/** The first failure's sentence: "Title is required", "Order: Invalid input". */
function inputMessage(
  issue: SchemaIssue.Issue,
  path: readonly PropertyKey[] = []
): string | null {
  const label = (message: string, plain: boolean) => {
    const field = path.findLast(Predicate.isString);

    if (field === undefined) return message;
    const name = `${field.charAt(0).toUpperCase()}${field.slice(1)}`;

    return plain ? `${name} ${message}` : `${name}: ${message}`;
  };

  switch (issue._tag) {
    case "Filter": {
      const { message, readable } = issue.filter.annotations ?? {};

      return Predicate.isString(message)
        ? label(message, readable === "plain")
        : inputMessage(issue.issue, path);
    }

    case "Encoding": {
      return inputMessage(issue.issue, path);
    }

    case "Pointer": {
      return inputMessage(issue.issue, [...path, ...issue.path]);
    }

    case "Composite":
    case "AnyOf": {
      for (const inner of issue.issues) {
        const found = inputMessage(inner, path);

        if (found) return found;
      }

      return issue._tag === "AnyOf" ? label("Invalid input", false) : null;
    }

    case "MissingKey": {
      return label("is required", true);
    }

    default: {
      return label("Invalid input", false);
    }
  }
}

/** Params, a query or a payload that didn't decode, as a 400 with a sentence. */
const readableInput = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is E & HttpApiError.HttpApiSchemaError =>
      HttpApiError.HttpApiSchemaError.is(error) &&
      error.kind !== "Body" &&
      error.kind !== "ResponseHeaders",
    (error) =>
      fail(
        "BAD_REQUEST",
        inputMessage(error.cause.issue) ?? "The request is not valid"
      )
  );

const ReadableNotesInputLive = Layer.succeed(ReadableNotesInput)(
  ReadableNotesInput.of((httpEffect) => readableInput(httpEffect))
);

/** The API and its handlers, for `WorkspaceModule.httpApi`: core serves it under /api and to MCP tools. */
export const notesHttpApi: MountedApi = {
  // SAFETY: MountedApi takes any HttpApi; its group map doesn't infer
  // through the type, and core only serves it with these handlers.
  api: NotesApi as never,
  handlers: Layer.mergeAll(
    NotesHandlers,
    NotesAdminHandlers,
    NoteAuthorsHandlers
  ).pipe(Layer.provide(ReadableNotesInputLive)),
};
