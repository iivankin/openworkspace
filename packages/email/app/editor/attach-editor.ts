/**
 * The mount that puts the editable surface on a host element. The body
 * starts the session's engine (with `initialHtml`, once), creates an
 * `EditorView` inside the host and reports what the view does as a stream;
 * args changes (label, placeholder, readonly) reach the live view. Closing
 * the mount destroys only the view: the engine, its text and its history
 * stay in the `EditorSession`.
 */
import { Effect, Queue, Schema, Stream } from "effect";
import type { Cause } from "effect";
import { Mount } from "effect/ui";

import { EditorSession } from "./editor-session.ts";
import type { EditorEngine } from "./engine.ts";
import { EditorView } from "./view/view.ts";

export type AttachEditorEvent =
  | { readonly _tag: "Changed"; readonly html: string; readonly text: string }
  | { readonly _tag: "StartedEdit" }
  | { readonly _tag: "RequestedSend" };

/** Mod-Enter: the last edit is reported first, so what is sent or saved has it. */
const submit = (
  engine: EditorEngine,
  queue: Queue.Queue<AttachEditorEvent, Cause.Done>
) => {
  engine.flushChanges();
  Queue.offerUnsafe(queue, { _tag: "RequestedSend" });
};

export const AttachEditor = Mount.makeStream(
  "AttachEditor",
  {
    args: {
      initialHtml: Schema.String,
      label: Schema.String,
      placeholder: Schema.String,
      readonly: Schema.Boolean,
      autofocus: Schema.Boolean,
    },
  },
  (node: HTMLElement, args, changes) =>
    Stream.callback<AttachEditorEvent, never, EditorSession>(
      Effect.fnUntraced(function* (queue) {
        const session = yield* EditorSession;
        const engine = session.start(args.initialHtml);

        const view = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new EditorView(node, engine, {
                label: args.label,
                placeholder: args.placeholder,
                readonly: args.readonly,
                onSubmit: () => submit(engine, queue),
              })
          ),
          (created) => Effect.sync(() => created.destroy())
        );

        if (args.autofocus) view.focus();

        const unsubscribe = engine.onChange((content) =>
          Queue.offerUnsafe(queue, {
            _tag: "Changed",
            html: content.editorHtml ?? content.bodyHtml,
            text: content.bodyText,
          })
        );

        const unsubscribePending = engine.onPendingChange(() =>
          Queue.offerUnsafe(queue, { _tag: "StartedEdit" })
        );

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubscribe();
            unsubscribePending();
          })
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() =>
            view.setOptions({
              label: next.label,
              placeholder: next.placeholder,
              readonly: next.readonly,
              onSubmit: () => submit(engine, queue),
            })
          )
        ).pipe(Effect.forkScoped);
      })
    )
);
