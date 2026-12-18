/**
 * The editor engine: one per composer. It owns the state, the undo history,
 * the asset bookmarks and the change reporting, and outlives any view of it
 * (minimize, re-render), so text and history survive and autosave can read
 * `content()` after the view is gone (spec §4.2). Plain TypeScript; the
 * Effect UI side reaches it through the `EditorSession` service.
 */
import {
  backspace,
  blockInputRule,
  insertText,
  isInBlockquote,
  isInList,
  isMarkActive,
  linkAround,
  replaceAllWithText,
} from "./commands/commands.ts";
import type { Command } from "./commands/commands.ts";
import { History } from "./history/history.ts";
import { Fragment, Mark, createNode, createText } from "./model/node.ts";
import type { Node } from "./model/node.ts";
import { parseHtml } from "./parse/html.ts";
import { insertableHref } from "./parse/links.ts";
import { editorHtml, sentHtml } from "./serialize/html.ts";
import type { SentAssets, StoredImageRef } from "./serialize/html.ts";
import { plainText, sentAtomText } from "./serialize/text.ts";
import { NodeSelection, caret, nearestTextPos } from "./state/selection.ts";
import { EditorState, visibleAssets } from "./state/state.ts";
import type { AssetIntent, Bookmark, Transaction } from "./state/state.ts";

/** An upload as the editor sees it (a composer's file, files.ts). */
export type EditorAsset = {
  readonly id: string;
  readonly uploadId: string | null;
  readonly filename: string;
  readonly size: number;
  readonly intent: AssetIntent;
  readonly contentId: string | null;
  readonly previewUrl: string | null;
  readonly status: "uploading" | "uploaded" | "error";
};

/** The composer's files as `ComposerUploads` (uploads.ts) shows them to the editor. */
export type EditorAssetSource = {
  readonly getSnapshot: () => {
    readonly assets: readonly EditorAsset[];
    readonly linkedAssetIds: ReadonlySet<string>;
  };
  readonly subscribe: (listener: () => void) => () => void;
};

/** What the composer saves and sends (composer-editor-document.ts ComposerContent). */
export type ComposerContent = {
  readonly bodyHtml: string;
  /** Null while the body still comes untouched from a mail app. */
  readonly editorHtml: string | null;
  readonly bodyText: string;
  readonly inlineAssetIds: readonly string[];
  readonly linkedAssetIds: readonly string[];
  readonly storedImages: readonly StoredImageRef[];
};

/** A module insert (email.composerInserts). */
export type InsertContent =
  | { readonly text: string }
  | { readonly link: { readonly url: string; readonly text: string } };

export type EngineOptions = {
  /** What the editor opens with (draft editor HTML, signature, settings HTML). */
  readonly html?: string;
  /** A mail app's original body, reported unchanged until the first edit (spec §1.6). */
  readonly originalBody?: ComposerContent;
  readonly assets?: EditorAssetSource;
  /** The asset ids the message holds changed (`ComposerUploads.noteShown`). */
  readonly onAssetIdsChange?: (assetIds: readonly string[]) => void;
  /** Files pasted or dropped on the text, with the model position (null: at the selection). */
  readonly onFiles?: (files: readonly File[], position: number | null) => void;
  /** Change reporting delay (the old editor's 180 ms). */
  readonly reportDelay?: number;
};

export type ToolbarState = {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly link: string | null;
  readonly bulletList: boolean;
  readonly orderedList: boolean;
  readonly blockquote: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
};

export type EngineListener = (
  state: EditorState,
  tr: Transaction | null
) => void;

/** What an attached view does for the engine. */
export type EngineView = {
  readonly focus: () => void;
  readonly flush: () => void;
  readonly composing: () => boolean;
  readonly scrollIntoView: () => void;
};

const NO_ASSETS: EditorAssetSource = {
  getSnapshot: () => ({ assets: [], linkedAssetIds: new Set() }),
  subscribe: () => () => {},
};

export class EditorEngine {
  state: EditorState;
  readonly history = new History();
  readonly assets: EditorAssetSource;
  private unedited: ComposerContent | undefined;
  private edited = false;
  private readonly listeners = new Set<EngineListener>();
  private readonly changeListeners = new Set<
    (content: ComposerContent) => void
  >();
  private readonly pendingListeners = new Set<() => void>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private view: EngineView | null = null;
  private pendingFocus = false;
  private reconcileQueued = false;
  private lastAssetSignature = "";
  private unsubscribeAssets: (() => void) | null = null;
  private readonly storedImageOwners: ReadonlySet<string>;
  /** The typed input rule just applied, undone by an immediate Backspace. */
  private inputRule: {
    readonly after: EditorState;
    readonly revert: EditorState;
  } | null = null;

  constructor(readonly options: EngineOptions = {}) {
    this.assets = options.assets ?? NO_ASSETS;
    const doc = parseHtml(options.html ?? "");

    const restored = this.assets
      .getSnapshot()
      .assets.map((asset) => ({ id: asset.id, intent: asset.intent }));

    this.state = EditorState.create(doc, restored);
    this.unedited = options.originalBody;
    const owners = new Set<string>();
    doc.descendants((node) => {
      if (node.type === "storedImage") {
        owners.add(String(node.attr("ownerId") ?? ""));
      }

      return true;
    });
    this.storedImageOwners = owners;
    this.unsubscribeAssets = this.assets.subscribe(() => this.queueReconcile());
    this.notifyAssetIds();
    this.queueReconcile();
  }

  dispose() {
    this.unsubscribeAssets?.();
    this.unsubscribeAssets = null;

    if (this.changeTimer) clearTimeout(this.changeTimer);
  }

  // -------------------------------------------------------------------------
  // Transactions

  dispatch = (tr: Transaction) => {
    const before = this.state;
    const isEdit = tr.docChanged && tr.getMeta("addToHistory") !== false;

    if (isEdit) {
      this.unedited = undefined;
      this.edited = true;
    }

    this.history.record(before, tr);
    this.state = before.apply(tr);

    if (this.inputRule && this.inputRule.after !== this.state) {
      this.inputRule = null;
    }

    for (const listener of this.listeners) listener(this.state, tr);

    // An attachment is a bookmark only: adding or removing one changes the message too.
    if (tr.docChanged || tr.bookmarkOps.length > 0) {
      if (this.notifyAssetIds()) this.queueReconcile();
      this.scheduleChange();
    }
  };

  /** Runs a command against the current state. */
  exec(command: Command) {
    this.view?.flush();

    return command(this.state, this.dispatch);
  }

  /** Typed text, with the block input rules (`- `, `1. `, `> `). */
  typeText(text: string) {
    this.view?.flush();

    if (!insertText(text)(this.state, this.dispatch)) return;
    const rule = blockInputRule(this.state, text);

    if (rule) {
      const revert = this.state;
      this.dispatch(rule);
      this.inputRule = { after: this.state, revert };
    }
  }

  /** Backspace, undoing an input rule applied just before. */
  backspace() {
    this.view?.flush();

    if (this.inputRule && this.inputRule.after === this.state) {
      const { revert } = this.inputRule;
      this.inputRule = null;
      this.restore(revert.doc, revert.selection, revert.bookmarks, "undo");

      return;
    }

    backspace(this.state, this.dispatch);
  }

  /** Replaces everything with typed text (select-all then type). */
  replaceAll(text: string) {
    const { tr } = this.state;
    replaceAllWithText(tr, text, Mark.none);
    this.dispatch(tr.setMeta("uiEvent", "input"));
  }

  undo() {
    this.view?.flush();
    const entry = this.history.undo(this.state);

    if (!entry) return false;
    this.restore(entry.doc, entry.selection, entry.bookmarks, "undo");

    return true;
  }

  redo() {
    this.view?.flush();
    const entry = this.history.redo(this.state);

    if (!entry) return false;
    this.restore(entry.doc, entry.selection, entry.bookmarks, "redo");

    return true;
  }

  private restore(
    doc: Node,
    selection: EditorState["selection"],
    bookmarks: EditorState["bookmarks"],
    kind: "undo" | "redo"
  ) {
    const { tr } = this.state;
    tr.replaceWith(0, this.state.doc.content.size, doc.content);
    tr.setSelection(selection);
    tr.setMeta("history", kind)
      .setMeta("normalize", false)
      .setMeta("scrollIntoView", true);

    // Bookmarks come back as they were.
    for (const bookmark of this.state.bookmarks.values()) {
      tr.removeBookmark(bookmark);
    }

    for (const bookmark of bookmarks.values()) {
      tr.addBookmark({
        ...bookmark,
        pos: Math.min(bookmark.pos, doc.content.size),
      });
    }

    this.dispatch(tr);
  }

  subscribe(listener: EngineListener) {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  // -------------------------------------------------------------------------
  // Reading

  html() {
    this.view?.flush();

    return editorHtml(this.state.doc);
  }

  text() {
    this.view?.flush();

    return plainText(this.state.doc, sentAtomText(this.sentAssets()));
  }

  sentAssets() {
    const snapshot = this.assets.getSnapshot();

    return {
      getAsset: (id) => snapshot.assets.find((asset) => asset.id === id),
      isLinked: (id) => snapshot.linkedAssetIds.has(id),
    } satisfies SentAssets;
  }

  /** Everything the composer saves and sends, read now (also after the view is gone). */
  content() {
    this.view?.flush();

    if (this.unedited) return this.unedited;
    const sent = sentHtml(this.state.doc, this.sentAssets());

    return {
      bodyHtml: sent.bodyHtml,
      editorHtml: editorHtml(this.state.doc),
      bodyText: plainText(this.state.doc, sentAtomText(this.sentAssets())),
      inlineAssetIds: sent.inlineAssetIds,
      linkedAssetIds: sent.linkedAssetIds,
      storedImages: sent.storedImages,
    };
  }

  /** No edit has happened since the editor opened (loading and reconciling don't count). */
  isUntouched() {
    return !this.edited;
  }

  /** Change reports, debounced like the old editor's onChange (180 ms). */
  onChange(listener: (content: ComposerContent) => void) {
    this.changeListeners.add(listener);

    return () => this.changeListeners.delete(listener);
  }

  /**
   * Called at once on each edit whose change report `onChange` delivers
   * later, so a caller can treat the text as changed before then (leaving
   * right after typing still saves, and a save that finishes meanwhile
   * knows it didn't cover the latest edit).
   */
  onPendingChange(listener: () => void) {
    this.pendingListeners.add(listener);

    return () => this.pendingListeners.delete(listener);
  }

  private scheduleChange() {
    if (!this.changeListeners.size) return;

    if (this.changeTimer) clearTimeout(this.changeTimer);

    for (const listener of this.pendingListeners) listener();
    this.changeTimer = setTimeout(
      () => this.reportChange(),
      this.options.reportDelay ?? 180
    );
  }

  private reportChange() {
    this.changeTimer = null;
    const content = this.content();

    for (const listener of this.changeListeners) listener(content);
  }

  /**
   * Reports a pending change now rather than after the delay (with what the
   * view still holds read back first): the text leaves focus, or is about
   * to be saved or sent.
   */
  flushChanges() {
    this.view?.flush();

    if (!this.changeTimer) return;
    clearTimeout(this.changeTimer);
    this.reportChange();
  }

  toolbarState() {
    const { state } = this;

    return {
      bold: isMarkActive(state, "bold"),
      italic: isMarkActive(state, "italic"),
      underline: isMarkActive(state, "underline"),
      link: linkAround(state)?.href ?? null,
      bulletList: isInList(state, "bulletList"),
      orderedList: isInList(state, "orderedList"),
      blockquote: isInBlockquote(state),
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
    };
  }

  // -------------------------------------------------------------------------
  // View

  attachView(view: EngineView) {
    this.view = view;

    if (this.pendingFocus) {
      this.pendingFocus = false;
      view.focus();
    }

    return () => {
      if (this.view === view) this.view = null;
    };
  }

  focus() {
    if (this.view) this.view.focus();
    else this.pendingFocus = true;
  }

  get availablePastedAssets() {
    const { assets } = this.assets.getSnapshot();

    return new Set(
      assets
        .filter((asset) => !this.state.bookmarks.has(asset.id))
        .map((asset) => asset.id)
    );
  }

  get openedStoredImageOwners() {
    return this.storedImageOwners;
  }

  files(files: readonly File[], position: number | null) {
    this.options.onFiles?.(files, position);
  }

  // -------------------------------------------------------------------------
  // Assets (spec §1.10)

  assetIds() {
    return [...this.state.bookmarks.keys()];
  }

  private notifyAssetIds() {
    const signature = [...this.state.bookmarks.keys()].sort().join("\0");

    if (signature === this.lastAssetSignature) return false;
    this.lastAssetSignature = signature;
    this.options.onAssetIdsChange?.([...this.state.bookmarks.keys()]);

    return true;
  }

  /**
   * Inserts uploads at `position` (or the selection) as one undo step:
   * inline images as atoms, attachments as bookmarks only. With an inline
   * image the caret goes right after the inserted atoms.
   */
  insertAssets(
    assets: readonly Pick<EditorAsset, "id" | "intent">[],
    position?: number
  ) {
    if (!assets.length) return;
    this.view?.flush();
    const { tr } = this.state;

    let at = Math.min(
      position ?? this.state.selection.from,
      tr.doc.content.size
    );

    at = nearestTextPos(tr.doc, at);

    for (const asset of assets) {
      if (asset.intent === "inline") {
        tr.insert(
          at,
          createNode("composerAsset", {
            assetId: asset.id,
            intent: asset.intent,
          })
        );
        tr.addBookmark({ assetId: asset.id, intent: asset.intent, pos: at });
        at += 1;
      } else {
        tr.addBookmark({ assetId: asset.id, intent: asset.intent, pos: at });
      }
    }

    if (assets.some((asset) => asset.intent === "inline")) {
      tr.setSelection(caret(at));
    }

    tr.setMeta("closeHistory", true)
      .setMeta("uiEvent", "insert")
      .setMeta("scrollIntoView", true);
    this.history.close();
    this.dispatch(tr);
    this.history.close();
    this.focus();
  }

  /** Removes an asset's node or bookmark in its own undo step. */
  removeAsset(assetId: string) {
    this.view?.flush();
    const visible = visibleAssets(this.state.doc).get(assetId);
    const { tr } = this.state;

    if (visible) {
      tr.delete(visible.pos, visible.pos + 1);
    } else {
      const bookmark = this.state.bookmarks.get(assetId);

      if (!bookmark) return false;
      tr.removeBookmark(bookmark);
    }

    this.history.close();
    this.dispatch(
      tr.setMeta("closeHistory", true).setMeta("uiEvent", "insert")
    );
    this.history.close();

    return true;
  }

  /** Replaces an asset's reference with another (e.g. a re-upload), in place. */
  replaceAsset(assetId: string, next: Pick<EditorAsset, "id" | "intent">) {
    const visible = visibleAssets(this.state.doc).get(assetId);
    const bookmark = this.state.bookmarks.get(assetId);

    if (!visible && !bookmark) return false;
    const { tr } = this.state;

    if (visible) {
      const node = this.state.doc.nodeAt(visible.pos);

      if (!node) throw new Error("A visible asset has no node at its position");
      tr.replaceWith(
        visible.pos,
        visible.pos + 1,
        createNode(
          "composerAsset",
          { assetId: next.id, intent: next.intent },
          null,
          node.marks
        )
      );
    } else if (bookmark) {
      tr.removeBookmark(bookmark);
      tr.addBookmark({
        assetId: next.id,
        intent: next.intent,
        pos: bookmark.pos,
      });
    }

    this.dispatch(tr.setMeta("addToHistory", false));

    return true;
  }

  private queueReconcile() {
    if (this.reconcileQueued) return;
    this.reconcileQueued = true;
    queueMicrotask(() => {
      this.reconcileQueued = false;

      // Never under an IME composition: retried when it ends.
      if (this.view?.composing()) return;
      this.reconcileAssets();
    });
  }

  /** Called by the view when a composition ends. */
  compositionEnded() {
    this.queueReconcile();
  }

  /**
   * Shows the asset nodes the session says should show (inline images,
   * linked or failed attachments) at their bookmarks, hides those that
   * shouldn't (keeping their bookmarks), removes nodes whose upload is gone.
   * Not an edit: it doesn't count as writing, nor go into undo.
   */
  reconcileAssets() {
    const snapshot = this.assets.getSnapshot();
    const assets = new Map(snapshot.assets.map((asset) => [asset.id, asset]));
    const visible = visibleAssets(this.state.doc);
    const { bookmarks } = this.state;
    const hide: { assetId: string; from: number }[] = [];
    const show: { bookmark: Bookmark; asset: EditorAsset }[] = [];

    for (const node of visible.values()) {
      if (!bookmarks.has(node.assetId)) {
        hide.push({ assetId: node.assetId, from: node.pos });
      }
    }

    for (const bookmark of bookmarks.values()) {
      const asset = assets.get(bookmark.assetId);
      const node = visible.get(bookmark.assetId);

      if (!asset) {
        if (node) hide.push({ assetId: bookmark.assetId, from: node.pos });
        continue;
      }

      const shouldShow =
        asset.intent === "inline" ||
        asset.status === "error" ||
        snapshot.linkedAssetIds.has(asset.id);

      if (shouldShow && !node) show.push({ bookmark, asset });

      if (!shouldShow && node) {
        hide.push({ assetId: bookmark.assetId, from: node.pos });
      }
    }

    if (!hide.length && !show.length) return;
    const { tr } = this.state;
    const preserved = new Set<string>();

    for (const range of hide.sort((a, b) => b.from - a.from)) {
      tr.delete(range.from, range.from + 1);
      preserved.add(range.assetId);
    }

    for (const { bookmark, asset } of show) {
      const pos = nearestTextPos(
        tr.doc,
        Math.min(tr.doc.content.size, tr.mapping.map(bookmark.pos, 1))
      );

      tr.insert(
        pos,
        createNode("composerAsset", { assetId: asset.id, intent: asset.intent })
      );
    }

    if (!tr.docChanged) return;
    tr.setMeta("preserveRemoved", preserved)
      .setMeta("addToHistory", false)
      .setMeta("normalize", false);

    if (this.state.selection.kind === "node") {
      tr.setSelection(caret(nearestTextPos(tr.doc, tr.selection.from)));
    }

    this.dispatch(tr);
  }

  // -------------------------------------------------------------------------
  // Inserting content

  /**
   * A module insert, at the selection, replacing it: text with its line
   * breaks, or a web/mail link. Throws with a message for a bad link.
   */
  insert(content: InsertContent) {
    this.view?.flush();
    const { tr } = this.state;
    const marks = Mark.removeType(this.state.activeMarks, "link");
    let nodes: Node[];

    if ("text" in content) {
      nodes = textNodes(content.text, marks);
    } else {
      const href = insertableHref(content.link.url);

      if (!href) {
        throw new Error(
          isUrl(content.link.url)
            ? "Only web and mail addresses can be linked"
            : "The link's address isn't valid"
        );
      }

      nodes = [
        createText(
          content.link.text.trim() || href,
          Mark.link(href).addToSet(marks)
        ),
      ];
    }

    const { from, to } = this.state.selection;
    tr.replaceWith(from, to, Fragment.from(nodes));
    const end = from + Fragment.from(nodes).size;
    tr.setSelection(caret(end)).setStoredMarks(marks);
    this.dispatch(
      tr.setMeta("uiEvent", "insert").setMeta("scrollIntoView", true)
    );
  }

  /** Text shared from another app, put first as an edit (spec §1.6 share target). */
  insertSharedText(text: string) {
    if (!text) return;
    const { tr } = this.state;
    const at = nearestTextPos(tr.doc, 0);
    tr.insert(at, Fragment.from(textNodes(text, Mark.none)));
    tr.setSelection(caret(at));
    this.dispatch(tr.setMeta("uiEvent", "insert"));
  }

  /** Selects the atom at `pos` (a click on an image or card). */
  selectNode(pos: number) {
    this.dispatch(this.state.tr.setSelection(new NodeSelection(pos)));
  }
}

function isUrl(value: string) {
  try {
    return Boolean(new URL(value));
  } catch {
    return false;
  }
}

/** Text as inline nodes, its line breaks as hard breaks (composer-inserts.tsx textNodes). */
export function textNodes(text: string, marks: readonly Mark[]) {
  return text
    .split(/\r?\n/u)
    .flatMap((line, index) => [
      ...(index ? [createNode("hardBreak", null, null, marks)] : []),
      ...(line ? [createText(line, marks)] : []),
    ]);
}
