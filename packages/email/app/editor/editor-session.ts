/**
 * `EditorSession`: one rich-text editor's engine as a service. Provide one
 * per composer (or settings editor) above the `RichTextEditor`, so the text
 * and the undo history outlive the editor's element (minimize, re-render)
 * and autosave can still read the content after it unmounts:
 *
 * ```ts
 * ComposerNoDeps.pipe(Component.provide(EditorSession.layer({ assets: session }), { local: true }))
 * ```
 *
 * The engine starts with the HTML the first `RichTextEditor` passes as
 * `initialHtml` (or `layer({ html })`), whichever comes first.
 */
import { Context, Effect, Layer, Queue, Stream } from "effect";

import {
  clearFormatting,
  liftListItem,
  setLink,
  sinkListItem,
  toggleBlockquote,
  toggleList,
  toggleMark,
  unsetLink,
} from "./commands/commands.ts";
import { EditorEngine } from "./engine.ts";
import type {
  ComposerContent,
  EditorAsset,
  EngineOptions,
  InsertContent,
  ToolbarState,
} from "./engine.ts";
import { hrefFromInput } from "./parse/links.ts";

export type ToolbarCommand =
  | "bold"
  | "italic"
  | "underline"
  | "bulletList"
  | "orderedList"
  | "blockquote"
  | "undo"
  | "redo"
  | "clearFormatting"
  | "indent"
  | "outdent";

export type DroppedFiles = {
  readonly files: readonly File[];
  readonly position: number | null;
};

export type EditorSessionApi = {
  /**
   * Starts the engine with `html` unless it has started already.
   * `originalBody` is a mail app's body, reported as it came until edited.
   */
  readonly start: (
    html: string,
    originalBody?: ComposerContent
  ) => EditorEngine;
  /** The engine itself, for the view and for synchronous reads (autosave on unmount). */
  readonly engine: () => EditorEngine;
  readonly html: Effect.Effect<string>;
  /** Reports a pending edit now (`changes`), before a save reads the text. */
  readonly flush: Effect.Effect<void>;
  readonly text: Effect.Effect<string>;
  /** editorHtml, bodyHtml (sent), bodyText, asset ids, stored images. */
  readonly content: Effect.Effect<ComposerContent>;
  /** No edit since the editor opened (loading and asset reconciliation don't count). */
  readonly isUntouched: Effect.Effect<boolean>;
  readonly focus: Effect.Effect<void>;
  /** The asset ids the message holds (the composer's `shown` files). */
  readonly assetIds: Effect.Effect<readonly string[]>;
  readonly insertAssets: (
    assets: readonly Pick<EditorAsset, "id" | "intent">[],
    position?: number
  ) => Effect.Effect<void>;
  readonly removeAsset: (assetId: string) => Effect.Effect<boolean>;
  readonly replaceAsset: (
    assetId: string,
    next: Pick<EditorAsset, "id" | "intent">
  ) => Effect.Effect<boolean>;
  /** Shows or hides asset nodes from the session now (run before sending). */
  readonly reconcileAssets: Effect.Effect<void>;
  /** A module insert; fails with the message to show for a bad link. */
  readonly insert: (content: InsertContent) => Effect.Effect<void, Error>;
  /** Shared text put first, as an edit. */
  readonly insertSharedText: (text: string) => Effect.Effect<void>;
  readonly run: (command: ToolbarCommand) => Effect.Effect<void>;
  /** The link popover's Apply: empty removes the link, else https:// is added when there's no scheme. */
  readonly applyLink: (value: string) => Effect.Effect<void>;
  readonly toolbarState: Effect.Effect<ToolbarState>;
  /** Pressed states, as they change. */
  readonly toolbar: Stream.Stream<ToolbarState>;
  /** Content after edits, debounced 180 ms (no report on load or reconcile). */
  readonly changes: Stream.Stream<ComposerContent>;
  /** Files pasted or dropped on the text, with the model position (null: the selection). */
  readonly files: Stream.Stream<DroppedFiles>;
};

const sameToolbar = (a: ToolbarState, b: ToolbarState) =>
  // SAFETY: a is a ToolbarState, so its own keys are ToolbarState's keys.
  (Object.keys(a) as (keyof ToolbarState)[]).every((key) => a[key] === b[key]);

/** Builds the API around a lazily started engine. */
export function makeEditorSession(options: EngineOptions = {}) {
  let engine: EditorEngine | null = null;
  const fileListeners = new Set<(files: DroppedFiles) => void>();

  const start = (html: string, originalBody?: ComposerContent) => {
    const body = options.originalBody ?? originalBody;

    const started = {
      ...options,
      html: options.html ?? html,
      onFiles: (files, position) => {
        options.onFiles?.(files, position);

        for (const listener of fileListeners) listener({ files, position });
      },
    } satisfies EngineOptions;

    engine ??= new EditorEngine(
      body ? { ...started, originalBody: body } : started
    );

    return engine;
  };

  const get = () => engine ?? start("");

  const COMMANDS = {
    bold: toggleMark("bold"),
    italic: toggleMark("italic"),
    underline: toggleMark("underline"),
    bulletList: toggleList("bulletList"),
    orderedList: toggleList("orderedList"),
    blockquote: toggleBlockquote,
    clearFormatting,
    indent: sinkListItem,
    outdent: liftListItem,
  };

  return {
    start,
    engine: get,
    html: Effect.sync(() => get().html()),
    flush: Effect.sync(() => get().flushChanges()),
    text: Effect.sync(() => get().text()),
    content: Effect.sync(() => get().content()),
    isUntouched: Effect.sync(() => get().isUntouched()),
    focus: Effect.sync(() => get().focus()),
    assetIds: Effect.sync(() => get().assetIds()),
    insertAssets: (assets, position) =>
      Effect.sync(() => get().insertAssets(assets, position)),
    removeAsset: (assetId) => Effect.sync(() => get().removeAsset(assetId)),
    replaceAsset: (assetId, next) =>
      Effect.sync(() => get().replaceAsset(assetId, next)),
    reconcileAssets: Effect.sync(() => get().reconcileAssets()),
    insert: (content) =>
      Effect.try({
        try: () => {
          get().insert(content);
          get().focus();
        },
        catch: (error) =>
          error instanceof Error ? error : new Error("Couldn't insert it"),
      }),
    insertSharedText: (text) => Effect.sync(() => get().insertSharedText(text)),
    run: (command) =>
      Effect.sync(() => {
        const e = get();

        if (command === "undo") e.undo();
        else if (command === "redo") e.redo();
        else e.exec(COMMANDS[command]);
        e.focus();
      }),
    applyLink: (value) =>
      Effect.sync(() => {
        const e = get();
        e.exec(value.trim() ? setLink(hrefFromInput(value)) : unsetLink);
        e.focus();
      }),
    toolbarState: Effect.sync(() => get().toolbarState()),
    toolbar: Stream.callback<ToolbarState>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const e = get();
          let last = e.toolbarState();
          Queue.offerUnsafe(queue, last);

          return e.subscribe(() => {
            const next = e.toolbarState();

            if (sameToolbar(last, next)) return;
            last = next;
            Queue.offerUnsafe(queue, next);
          });
        }),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
    ),
    changes: Stream.callback<ComposerContent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          get().onChange((content) => Queue.offerUnsafe(queue, content))
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
    ),
    files: Stream.callback<DroppedFiles>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (files: DroppedFiles) =>
            Queue.offerUnsafe(queue, files);

          fileListeners.add(listener);

          return () => fileListeners.delete(listener);
        }),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
    ),
    dispose: () => engine?.dispose(),
  } satisfies EditorSessionApi & { readonly dispose: () => void };
}

export class EditorSession extends Context.Service<
  EditorSession,
  EditorSessionApi
>()("email/EditorSession") {
  /** One editor's session; the engine is disposed when the Layer closes. */
  static readonly layer = (options: EngineOptions = {}) =>
    Layer.effect(
      EditorSession,
      Effect.acquireRelease(
        Effect.sync(() => makeEditorSession(options)),
        (session) => Effect.sync(() => session.dispose())
      )
    );
}
