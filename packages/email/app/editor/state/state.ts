/**
 * Editor state (document, selection, stored marks, asset bookmarks) and the
 * transactions that move it forward. Transactions carry their meaning as
 * meta (history grouping, whether they are edits) so the history, the
 * change reporting and the asset bookmarks can each decide what to do.
 */
import type { Node } from "../model/node.ts";
import { Fragment, Mark, createNode, createText } from "../model/node.ts";
import { Transform } from "../model/transform.ts";
import {
  AllSelection,
  TextSelection,
  caret,
  nearestTextPos,
  selectionAtStart,
} from "./selection.ts";
import type { Selection } from "./selection.ts";

export type AssetIntent = "inline" | "attachment";

/**
 * Where an asset the message holds sits (spec §1.10). Visible assets are
 * composerAsset nodes; plain attachments only have a bookmark, so undo can
 * bring them back and reconciliation can show a card where they were added.
 */
export type Bookmark = {
  readonly assetId: string;
  readonly intent: AssetIntent;
  readonly pos: number;
};

export type Bookmarks = ReadonlyMap<string, Bookmark>;

export type UiEvent =
  | "input"
  | "paste"
  | "drop"
  | "cut"
  | "composition"
  | "delete"
  | "enter"
  | "format"
  | "insert"
  | "readback";

export class EditorState {
  constructor(
    readonly doc: Node,
    readonly selection: Selection,
    readonly storedMarks: readonly Mark[] | null,
    readonly bookmarks: Bookmarks
  ) {}

  /**
   * The state an editor opens with: caret at the start, bookmarks for the
   * assets in the document plus `extraAssets` (restored plain attachments)
   * at the end.
   */
  static create(
    doc: Node,
    extraAssets: readonly {
      readonly id: string;
      readonly intent: AssetIntent;
    }[] = []
  ) {
    const bookmarks = new Map(visibleAssets(doc));

    for (const asset of extraAssets) {
      if (!bookmarks.has(asset.id)) {
        bookmarks.set(asset.id, {
          assetId: asset.id,
          intent: asset.intent,
          pos: doc.content.size,
        });
      }
    }

    return new EditorState(doc, selectionAtStart(doc), null, bookmarks);
  }

  get tr() {
    return new Transaction(this);
  }

  apply(tr: Transaction) {
    if (tr.docChanged && tr.getMeta("normalize") !== false) {
      normalize(tr, tr.getMeta("addToHistory") !== false);
    }

    const { selection } = tr;

    const storedMarks = tr.storedMarksSet
      ? tr.storedMarks
      : tr.docChanged || !selection.eq(this.selection)
        ? null
        : this.storedMarks;

    return new EditorState(
      tr.doc,
      selection,
      storedMarks,
      applyBookmarks(this, tr)
    );
  }

  /** Marks typed text would get: stored marks, or those at the caret. */
  get activeMarks() {
    if (this.storedMarks) return this.storedMarks;
    const { selection } = this;

    if (selection.kind !== "text") return Mark.none;

    return this.doc.resolve(selection.head).marks();
  }
}

export type TransactionMeta = {
  /** false: not an edit (asset reconciliation, load normalisation); not undoable. */
  addToHistory?: boolean;
  /** Start a new undo step before this transaction. */
  closeHistory?: boolean;
  uiEvent?: UiEvent;
  /** false: skip structural normalisation. */
  normalize?: boolean;
  /** Assets whose bookmarks stay though their nodes were removed. */
  preserveRemoved?: ReadonlySet<string>;
  scrollIntoView?: boolean;
  /** An undo/redo transaction. */
  history?: "undo" | "redo";
};

type BookmarkOp = {
  readonly add: boolean;
  readonly bookmark: Bookmark;
  readonly atStep: number;
};

export class Transaction extends Transform {
  private explicitSelection: Selection | null = null;
  private mappedSelection: {
    readonly steps: number;
    readonly selection: Selection;
  } | null = null;
  storedMarks: readonly Mark[] | null;
  private storedMarksWereSet = false;
  readonly bookmarkOps: BookmarkOp[] = [];
  private readonly meta: TransactionMeta = {};
  readonly time = Date.now();

  constructor(readonly startState: EditorState) {
    super(startState.doc);
    this.storedMarks = startState.storedMarks;
  }

  /** The selection: as set, or the start selection mapped through the steps. */
  get selection() {
    if (this.explicitSelection) return this.explicitSelection;

    if (!this.steps.length) return this.startState.selection;

    if (this.mappedSelection?.steps !== this.steps.length) {
      this.mappedSelection = {
        steps: this.steps.length,
        selection: this.startState.selection.map(this.doc, this.mapping),
      };
    }

    return this.mappedSelection.selection;
  }

  get selectionSet() {
    return this.explicitSelection !== null;
  }

  get storedMarksSet() {
    return this.storedMarksWereSet;
  }

  setSelection(selection: Selection) {
    this.explicitSelection = selection;

    return this;
  }

  /**
   * Steps added after `setSelection` would leave the selection behind:
   * map an explicit selection through them too.
   */
  override step(step: Parameters<Transform["step"]>[0]) {
    const before = this.explicitSelection;
    super.step(step);

    if (before) this.explicitSelection = before.map(this.doc, step.getMap());

    return this;
  }

  setStoredMarks(marks: readonly Mark[] | null) {
    this.storedMarks = marks;
    this.storedMarksWereSet = true;

    return this;
  }

  setMeta<K extends keyof TransactionMeta>(key: K, value: TransactionMeta[K]) {
    this.meta[key] = value;

    return this;
  }

  getMeta<K extends keyof TransactionMeta>(key: K) {
    return this.meta[key];
  }

  /** Bookmarks an asset at `pos` (in the current doc). */
  addBookmark(bookmark: Bookmark) {
    this.bookmarkOps.push({ add: true, bookmark, atStep: this.steps.length });

    return this;
  }

  removeBookmark(bookmark: Bookmark) {
    this.bookmarkOps.push({ add: false, bookmark, atStep: this.steps.length });

    return this;
  }

  deleteSelection() {
    const { from, to } = this.selection;

    if (from !== to) this.delete(from, to);

    return this;
  }

  /**
   * Inserts text at the selection (or at `from..to`) with the given marks,
   * or the stored marks, or the marks at the insertion point.
   */
  insertText(
    text: string,
    from?: number,
    to?: number,
    marks?: readonly Mark[]
  ) {
    const atSelection = from === undefined;
    const start = from ?? this.selection.from;
    const end = to ?? (atSelection ? this.selection.to : start);

    if (!text) {
      if (end > start) this.delete(start, end);

      return this;
    }

    const useMarks =
      marks ??
      (atSelection && this.storedMarks
        ? this.storedMarks
        : marksForReplace(this.doc, start, end));

    this.replaceWith(start, end, createText(text, useMarks));

    if (atSelection) this.setSelection(caret(start + text.length));

    return this;
  }
}

/** Marks text replacing `from..to` gets: those at `from`, or of the replaced text's start. */
export function marksForReplace(doc: Node, from: number, to: number) {
  const $from = doc.resolve(from);

  if (to === from) return $from.marks();
  const node = doc.nodeAt(from);

  if (!node || !node.isInline) return $from.marks();
  // A link carries over only if it goes on past the replaced range.
  const link = Mark.find(node.marks, "link");

  if (!link) return node.marks;
  const after = doc.resolve(to).nodeAfter;

  return after && link.isInSet(after.marks)
    ? node.marks
    : link.removeFromSet(node.marks);
}

// ---------------------------------------------------------------------------
// Bookmarks

export function visibleAssets(doc: Node) {
  const result = new Map<string, Bookmark>();
  doc.descendants((node, pos) => {
    if (node.type !== "composerAsset") return !node.isInline;
    const assetId = String(node.attr("assetId") ?? "");

    const intent: AssetIntent =
      node.attr("intent") === "inline" ? "inline" : "attachment";

    if (assetId) result.set(assetId, { assetId, intent, pos });

    return false;
  });

  return result;
}

function applyBookmarks(state: EditorState, tr: Transaction) {
  if (!tr.docChanged && tr.bookmarkOps.length === 0) return state.bookmarks;
  const next = new Map<string, Bookmark>();

  for (const bookmark of state.bookmarks.values()) {
    next.set(bookmark.assetId, {
      ...bookmark,
      pos: tr.mapping.map(bookmark.pos, 1),
    });
  }

  if (tr.docChanged) {
    const before = visibleAssets(state.doc);
    const after = visibleAssets(tr.doc);
    const preserved = tr.getMeta("preserveRemoved");

    for (const assetId of before.keys()) {
      if (!after.has(assetId) && !preserved?.has(assetId)) next.delete(assetId);
    }

    for (const bookmark of after.values()) next.set(bookmark.assetId, bookmark);
  }

  // Explicit bookmark operations win over what the document shows.
  for (const op of tr.bookmarkOps) {
    if (!op.add) {
      next.delete(op.bookmark.assetId);
      continue;
    }

    let { pos } = op.bookmark;

    for (const map of tr.mapping.maps.slice(op.atStep)) pos = map.map(pos, 1);

    next.set(op.bookmark.assetId, {
      ...op.bookmark,
      pos: Math.min(pos, tr.doc.content.size),
    });
  }

  return next;
}

// ---------------------------------------------------------------------------
// Normalisation

/**
 * Structural fixes after an edit: no empty lists, quotes, tables or rows;
 * list items start with a paragraph; cells and the doc are never empty;
 * and, for edits, a paragraph after a trailing list, quote or table
 * (Tiptap's TrailingNode) so there's always somewhere to type.
 */
export function normalize(tr: Transaction, trailing: boolean) {
  for (let pass = 0; pass < 4; pass++) {
    const fixes: (
      | { pos: number; remove: number }
      | { pos: number; remove: 0 }
    )[] = [];

    const visit = (node: Node, pos: number) => {
      const contentStart = pos + 1;

      if (
        node.type !== "doc" &&
        !node.isLeaf &&
        !node.isTextblock &&
        node.childCount === 0
      ) {
        if (
          node.type === "listItem" ||
          node.type === "tableCell" ||
          node.type === "tableHeader"
        ) {
          fixes.push({ pos: contentStart, remove: 0 });
        } else fixes.push({ pos, remove: node.nodeSize });

        return;
      }

      // Empty items returned above, so an item has a first child here.
      if (node.type === "listItem" && node.firstChild?.type !== "paragraph") {
        fixes.push({ pos: contentStart, remove: 0 });
      }

      if (node.isTextblock) return;
      node.forEach((child, offset) => {
        if (!child.isInline) visit(child, contentStart + offset);
      });
    };

    visit(tr.doc, -1);

    if (!fixes.length) break;

    for (const fix of fixes.sort((a, b) => b.pos - a.pos)) {
      if (fix.remove) tr.delete(fix.pos, fix.pos + fix.remove);
      else tr.insert(fix.pos, createNode("paragraph"));
    }
  }

  if (tr.doc.childCount === 0) tr.insert(0, createNode("paragraph"));

  if (trailing) {
    const last = tr.doc.lastChild;

    if (last && last.type !== "paragraph") {
      tr.insert(tr.doc.content.size, createNode("paragraph"));
    }
  }

  // Keep the selection valid after structural fixes.
  const { selection } = tr;
  const { size } = tr.doc.content;

  if (selection.kind === "all") {
    if (selection.to !== size) tr.setSelection(new AllSelection(size));
  } else if (selection.kind === "node") {
    const node = selection.from < size ? tr.doc.nodeAt(selection.from) : null;

    if (!node || !node.isAtom || !node.isInline) {
      tr.setSelection(caret(nearestTextPos(tr.doc, selection.from)));
    }
  } else {
    const head = Math.min(selection.head, size);
    const anchor = Math.min(selection.anchor, size);
    const validHead = tr.doc.resolve(head).parent.isTextblock;
    const validAnchor = tr.doc.resolve(anchor).parent.isTextblock;

    if (
      !validHead ||
      !validAnchor ||
      head !== selection.head ||
      anchor !== selection.anchor
    ) {
      const h = nearestTextPos(tr.doc, head);
      tr.setSelection(
        selection.empty
          ? caret(h)
          : new TextSelection(nearestTextPos(tr.doc, anchor), h)
      );
    }
  }
}

export { Fragment };
