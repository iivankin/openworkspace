/**
 * Undo history (spec §2.8, §3.13). Documents are immutable and share
 * unchanged blocks, so an undo step simply keeps the state from before its
 * group (document, selection, asset bookmarks). Grouping follows
 * ProseMirror's: edits less than 500 ms apart that touch adjacent ranges
 * merge; `closeHistory`, a different kind of input, paste, drop and cut
 * start a new step. Depth 100.
 *
 * Transactions that aren't edits (asset reconciliation) aren't recorded.
 * Undoing past one restores the document without its effect, and the
 * engine's next reconciliation projects the session onto it again, which is
 * what ProseMirror's history achieved by remapping.
 */
import type { Node } from "../model/node.ts";
import type { Selection } from "../state/selection.ts";
import type {
  Bookmarks,
  EditorState,
  Transaction,
  UiEvent,
} from "../state/state.ts";

export const GROUP_DELAY = 500;
export const DEPTH = 100;

export type HistoryEntry = {
  readonly doc: Node;
  readonly selection: Selection;
  readonly bookmarks: Bookmarks;
};

const ALWAYS_NEW: ReadonlySet<UiEvent | undefined> = new Set<
  UiEvent | undefined
>(["paste", "drop", "cut", "insert"]);

export class History {
  done: HistoryEntry[] = [];
  undone: HistoryEntry[] = [];
  private lastTime = 0;
  private lastRange: { from: number; to: number } | null = null;
  private lastEvent: UiEvent | undefined;
  private closed = true;

  get canUndo() {
    return this.done.length > 0;
  }

  get canRedo() {
    return this.undone.length > 0;
  }

  /** Forces the next edit into a new step. */
  close() {
    this.closed = true;
  }

  /** Records an applied transaction (`before` is the state it started from). */
  record(before: EditorState, tr: Transaction) {
    // Attaching files changes only the bookmarks, and is a step of its own.
    if (
      (!tr.docChanged && tr.bookmarkOps.length === 0) ||
      tr.getMeta("addToHistory") === false ||
      tr.getMeta("history")
    ) {
      if (tr.docChanged && this.lastRange) {
        // Keep adjacency meaningful across non-history changes.
        this.lastRange = {
          from: tr.mapping.map(this.lastRange.from, -1),
          to: tr.mapping.map(this.lastRange.to, 1),
        };
      }

      return;
    }

    const range = changedRange(tr);
    const event = tr.getMeta("uiEvent");

    const previous = this.lastRange && {
      from: tr.mapping.map(this.lastRange.from, -1),
      to: tr.mapping.map(this.lastRange.to, 1),
    };

    const adjacent =
      previous !== null &&
      range !== null &&
      previous.to >= range.from &&
      range.to >= previous.from;

    const newGroup =
      this.closed ||
      tr.getMeta("closeHistory") === true ||
      tr.time - this.lastTime >= GROUP_DELAY ||
      !adjacent ||
      ALWAYS_NEW.has(event) ||
      event !== this.lastEvent;

    if (newGroup) {
      this.done.push({
        doc: before.doc,
        selection: before.selection,
        bookmarks: before.bookmarks,
      });

      if (this.done.length > DEPTH) this.done.shift();
    }

    this.undone = [];
    this.lastTime = tr.time;
    this.lastRange = range;
    this.lastEvent = event;
    this.closed = ALWAYS_NEW.has(event);
  }

  /** Pops a step; `current` goes on the other stack. */
  undo(current: EditorState) {
    const entry = this.done.pop();

    if (!entry) return null;
    this.undone.push(snapshot(current));
    this.closed = true;
    this.lastRange = null;

    return entry;
  }

  redo(current: EditorState) {
    const entry = this.undone.pop();

    if (!entry) return null;
    this.done.push(snapshot(current));
    this.closed = true;
    this.lastRange = null;

    return entry;
  }
}

function snapshot(state: EditorState) {
  return {
    doc: state.doc,
    selection: state.selection,
    bookmarks: state.bookmarks,
  };
}

/** The changed range in the transaction's final document. */
export function changedRange(tr: Transaction) {
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  tr.mapping.maps.forEach((map, index) => {
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      let start = newStart;
      let end = newEnd;

      for (const later of tr.mapping.maps.slice(index + 1)) {
        start = later.map(start, -1);
        end = later.map(end, 1);
      }

      from = Math.min(from, start);
      to = Math.max(to, end);
    });
  });

  // Mark-only changes have empty maps: take the selection.
  if (from === Number.POSITIVE_INFINITY) {
    return { from: tr.selection.from, to: tr.selection.to };
  }

  return { from, to };
}
