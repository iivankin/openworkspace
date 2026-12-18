/**
 * The I/O behind a composer's files (files.ts holds them in the Model):
 * the chosen `File`s (not data, so never in the Model), their uploads
 * straight to R2 through presigned URLs (with progress), and what the editor
 * reads of them (`EditorAssetSource`). One per composer, provided locally.
 *
 * The Model hands its files over with `ShowComposerFiles`. When the
 * composer goes, uploads it doesn't keep (`keptUploads`) are discarded; an
 * upload cut off midway discards itself. Discards run detached, so they
 * finish after the composer is gone.
 */
import {
  Context,
  Data,
  Effect,
  Fiber,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import { Command, UiSchema } from "effect/ui";

import { EditorSession } from "../../editor/editor-session.ts";
import type { EditorAssetSource } from "../../editor/engine.ts";
import { MailClient, toMailError } from "../api.ts";
import {
  ComposerFile,
  created,
  failed,
  FileIntent,
  newFile,
  progressed,
  projection,
  uploaded,
} from "./files.ts";
import type { ComposerFiles } from "./files.ts";

/** An upload that sends nothing for this long has stalled: it fails, and can be retried. */
const UPLOAD_STALL_MS = 60_000;

/** How an upload goes, as `UploadComposerFile` reports it. */
export const UploadEvent = UiSchema.TaggedEnum({
  CreatedUpload: { id: Schema.String, uploadId: Schema.String },
  ProgressedUpload: { id: Schema.String, progress: Schema.Number },
  FinishedUpload: { id: Schema.String },
  FailedUpload: { id: Schema.String, error: Schema.String },
});

export type UploadEvent = typeof UploadEvent.Type;

/** A file as the editor and the uploads owner see it: no progress. */
const ShownFile = ComposerFile.mapFields(
  ({ progress: _progress, ...rest }) => rest
);

class UploadFailed extends Data.TaggedError("UploadFailed")<{
  readonly message: string;
}> {}

/** PUTs a file to its presigned URL, reporting progress; fails on a stall. Interrupted, it aborts. */
const putFile = (
  url: string,
  headers: Readonly<Record<string, string>>,
  file: File,
  onProgress: (progress: number) => void
) =>
  Effect.callback<undefined, UploadFailed>((resume) => {
    const request = new XMLHttpRequest();
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;

    const watch = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        request.abort();
      }, UPLOAD_STALL_MS);
    };

    const fail = (message: string) => {
      clearTimeout(stallTimer);
      resume(Effect.fail(new UploadFailed({ message })));
    };

    request.open("PUT", url);

    for (const [name, value] of Object.entries(headers)) {
      request.setRequestHeader(name, value);
    }

    request.upload.addEventListener("progress", (event) => {
      watch();

      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        clearTimeout(stallTimer);
        onProgress(1);
        resume(Effect.succeed(undefined));
      } else {
        fail(`Attachment upload failed (${request.status})`);
      }
    });
    request.addEventListener("error", () => fail("Attachment upload failed"));
    request.addEventListener("abort", () => {
      if (stalled) fail("Attachment upload stalled");
    });
    watch();
    request.send(file);

    return Effect.sync(() => {
      clearTimeout(stallTimer);
      request.abort();
    });
  });

type Shown = {
  readonly mailboxId: string;
  readonly held: readonly (typeof ShownFile.Type)[];
  readonly linked: readonly string[];
  readonly kept: readonly string[];
};

export class ComposerUploads extends Context.Service<
  ComposerUploads,
  {
    /** What the editor reads of the files (previews, link cards, failed uploads). */
    readonly assets: EditorAssetSource;
    /** Keeps the chosen files for their uploads; the Model's first records of them. */
    readonly take: (
      files: readonly File[],
      intent: FileIntent
    ) => Effect.Effect<readonly ComposerFile[]>;
    /** The Model's files as of now: files no longer held are forgotten (their uploads discarded). */
    readonly show: (shown: Shown) => Effect.Effect<void>;
    readonly upload: (args: {
      readonly id: string;
      readonly mailboxId: string;
      readonly replaces: string | null;
    }) => Stream.Stream<UploadEvent>;
    /** The editor reports the files the text holds (`onAssetIdsChange`). */
    readonly noteShown: (ids: readonly string[]) => void;
    /** The files the text holds, now and as they change. */
    readonly shown: Stream.Stream<readonly string[]>;
  }
>()("mail/ComposerUploads") {
  static readonly layer = Layer.effect(
    ComposerUploads,
    Effect.gen(function* () {
      const client = yield* MailClient;
      const chosen = new Map<string, File>();
      const listeners = new Set<() => void>();
      const shownListeners = new Set<(ids: readonly string[]) => void>();
      let shown: readonly string[] = [];

      let current: Shown & { readonly linkedSet: ReadonlySet<string> } = {
        mailboxId: "",
        held: [],
        linked: [],
        kept: [],
        linkedSet: new Set(),
      };

      // The upload prefix expires on its own: a discard that fails is let go.
      const discard = (uploadId: string) =>
        client.compose
          .discardUpload({
            params: { id: uploadId },
            query: { mailboxId: current.mailboxId },
          })
          .pipe(Effect.ignore, Effect.forkDetach);

      const forget = (file: typeof ShownFile.Type) =>
        Effect.gen(function* () {
          chosen.delete(file.id);

          if (file.previewUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(file.previewUrl);
          }

          // One still uploading discards itself as its upload is stopped.
          if (
            file.uploadId &&
            file.status !== "uploading" &&
            !current.kept.includes(file.uploadId)
          ) {
            yield* discard(file.uploadId);
          }
        });

      yield* Effect.addFinalizer(() =>
        Effect.forEach(current.held, forget, { discard: true })
      );

      const assets: EditorAssetSource = {
        getSnapshot: () => ({
          assets: current.held,
          linkedAssetIds: current.linkedSet,
        }),
        subscribe: (listener) => {
          listeners.add(listener);

          return () => {
            listeners.delete(listener);
          };
        },
      };

      return {
        assets,
        noteShown: (ids) => {
          shown = ids;

          for (const listener of shownListeners) listener(ids);
        },
        shown: Stream.callback<readonly string[]>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const listener = (ids: readonly string[]) =>
                Queue.offerUnsafe(queue, ids);

              listener(shown);
              shownListeners.add(listener);

              return listener;
            }),
            (listener) =>
              Effect.sync(() => {
                shownListeners.delete(listener);
              })
          )
        ),
        take: (files, intent) =>
          Effect.sync(() =>
            files.map((file) => {
              const id = crypto.randomUUID();
              chosen.set(id, file);

              return newFile(id, file, intent, () => URL.createObjectURL(file));
            })
          ),
        show: (next) =>
          Effect.gen(function* () {
            const ids = new Set(next.held.map((file) => file.id));
            const gone = current.held.filter((file) => !ids.has(file.id));
            current = { ...next, linkedSet: new Set(next.linked) };
            yield* Effect.forEach(gone, forget, { discard: true });

            for (const listener of listeners) listener();
          }),
        upload: ({ id, mailboxId, replaces }) =>
          Stream.callback<UploadEvent>((queue) => {
            let uploadId: string | null = null;

            const emit = (event: UploadEvent) =>
              Queue.offerUnsafe(queue, event);

            return Effect.gen(function* () {
              // The failed upload goes first; a composer closed meanwhile uploads nothing.
              if (replaces) yield* Fiber.join(yield* discard(replaces));
              const file = chosen.get(id);

              if (!file) return yield* Queue.end(queue);

              const { upload } = yield* client.compose
                .createUpload({
                  query: { mailboxId },
                  payload: {
                    filename: file.name || "attachment",
                    contentType: file.type || "application/octet-stream",
                    size: file.size,
                  },
                })
                .pipe(
                  Effect.tap((answer) =>
                    Effect.sync(() => {
                      uploadId = answer.upload.id;
                    })
                  ),
                  Effect.uninterruptible
                );

              emit(UploadEvent.CreatedUpload({ id, uploadId: upload.id }));
              yield* putFile(
                upload.uploadUrl,
                upload.headers,
                file,
                (progress) =>
                  emit(UploadEvent.ProgressedUpload({ id, progress }))
              );
              // Finalizing is idempotent: once more, in case the answer was lost.
              yield* client.compose
                .completeUpload({
                  params: { id: upload.id },
                  query: { mailboxId },
                })
                .pipe(Effect.retry({ times: 1 }));
              emit(UploadEvent.FinishedUpload({ id }));
              yield* Queue.end(queue);
            }).pipe(
              Effect.catch((error) =>
                Effect.andThen(
                  Effect.sync(() =>
                    emit(
                      UploadEvent.FailedUpload({
                        id,
                        error:
                          error instanceof UploadFailed
                            ? error.message
                            : toMailError(error).message,
                      })
                    )
                  ),
                  Queue.end(queue)
                )
              ),
              // Stopped (removed, or the composer went): its upload is dropped.
              Effect.onInterrupt(() =>
                uploadId ? Effect.asVoid(discard(uploadId)) : Effect.void
              )
            );
          }),
      };
    })
  );
}

/** Keeps chosen files for upload: the Model's records of them, to add and upload. */
export class TakeComposerFiles extends Command.Service<TakeComposerFiles>()(
  "mail/TakeComposerFiles",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      intent: FileIntent,
      /** Where in the text they were dropped; null: the selection. */
      position: Schema.NullOr(Schema.Number),
    },
    success: Schema.Struct({
      files: Schema.Array(ComposerFile),
      position: Schema.NullOr(Schema.Number),
    }),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const uploads = yield* ComposerUploads;

      return ({ files, intent, position }) =>
        Effect.map(uploads.take(files, intent), (taken) => ({
          files: taken,
          position,
        }));
    })
  );
}

/** Uploads a taken file, reporting how it goes; stopped with `Command.interrupt` by its `id`. */
export class UploadComposerFile extends Command.Service<UploadComposerFile>()(
  "mail/UploadComposerFile",
  {
    args: {
      id: Schema.String,
      mailboxId: Schema.String,
      /** A failed upload of it, discarded first (a retry). */
      replaces: Schema.NullOr(Schema.String),
    },
    success: UploadEvent,
    stream: true,
    mode: "switch",
    group: ["id"],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const uploads = yield* ComposerUploads;

      return (args) => uploads.upload(args);
    })
  );
}

/**
 * Hands the Model's files to the editor and the uploads owner; with
 * `insert`, new files then go into the text (at `position`, or the selection).
 */
export class ShowComposerFiles extends Command.Service<ShowComposerFiles>()(
  "mail/ShowComposerFiles",
  {
    args: {
      mailboxId: Schema.String,
      held: Schema.Array(ShownFile),
      linked: Schema.Array(Schema.String),
      kept: Schema.Array(Schema.String),
      insert: Schema.Array(
        Schema.Struct({ id: Schema.String, intent: FileIntent })
      ),
      position: Schema.NullOr(Schema.Number),
    },
    mode: "queue",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const uploads = yield* ComposerUploads;
      const editor = yield* EditorSession;

      return ({ insert, position, ...shown }) =>
        Effect.andThen(
          uploads.show(shown),
          insert.length
            ? editor.insertAssets(insert, position ?? undefined)
            : Effect.void
        );
    })
  );
}

/** An upload's report, applied to the files (one removed meanwhile is left out). */
export const withUpload = (files: ComposerFiles, event: UploadEvent) =>
  UploadEvent.match(event, {
    CreatedUpload: ({ id, uploadId }) => created(files, id, uploadId),
    ProgressedUpload: ({ id, progress }) => progressed(files, id, progress),
    FinishedUpload: ({ id }) => uploaded(files, id),
    FailedUpload: ({ id, error }) => failed(files, id, error),
  });

/** Shows the Model's files to the editor and the uploads owner (`insert`: new ones go into the text). */
export const showFiles = (
  mailboxId: string,
  files: ComposerFiles,
  insert: readonly { readonly id: string; readonly intent: FileIntent }[] = [],
  position: number | null = null
) =>
  ShowComposerFiles.make({
    mailboxId,
    ...projection(files),
    insert: insert.map(({ id, intent }) => ({ id, intent })),
    position,
  });
