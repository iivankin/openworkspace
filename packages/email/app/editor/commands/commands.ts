/**
 * Editing commands, ProseMirror-style: `(state, dispatch?) => boolean`.
 * Without `dispatch` a command only says whether it applies (toolbar state).
 * Semantics follow what Tiptap's StarterKit, ListKeymap and Blockquote did
 * (spec §2.1, §2.2, §3.8–3.11, §3.21), with the §5.2 changes: no Markdown
 * inline rules, links not inclusive at their end.
 */
import {
  Fragment,
  Mark,
  ReplaceError,
  Slice,
  createNode,
  createText,
} from "../model/node.ts";
import type { ResolvedPos, TextNode, Node } from "../model/node.ts";
import type { MarkName, NodeName } from "../model/schema.ts";
import { ReplaceStep } from "../model/transform.ts";
import { isAllowedHref, findUrls } from "../parse/links.ts";
import {
  AllSelection,
  NodeSelection,
  TextSelection,
  caret,
  nearestTextPos,
} from "../state/selection.ts";
import type { EditorState, Transaction } from "../state/state.ts";
import {
  flattenToParagraphs,
  isList,
  item,
  list,
  rewriteBlocks,
} from "./structure.ts";

export type Dispatch = (tr: Transaction) => void;

export type Command = (state: EditorState, dispatch?: Dispatch) => boolean;

// ---------------------------------------------------------------------------
// Positions and graphemes

const segmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Length (UTF-16 units) of the grapheme cluster ending at `offset`. */
export function graphemeBefore(text: string, offset: number) {
  if (offset <= 0) return 0;

  if (segmenter) {
    let last = 0;

    for (const { index } of segmenter.segment(text.slice(0, offset))) {
      last = index;
    }

    return offset - last;
  }

  const code = text.charCodeAt(offset - 1);

  return code >= 0xdc_00 && code <= 0xdf_ff && offset > 1 ? 2 : 1;
}

/** Length of the grapheme cluster starting at `offset`. */
export function graphemeAfter(text: string, offset: number) {
  if (offset >= text.length) return 0;

  if (segmenter) {
    const first = segmenter.segment(text.slice(offset)).containing(0);

    if (first) return first.segment.length;
  }

  const code = text.charCodeAt(offset);

  return code >= 0xd8_00 && code <= 0xdb_ff && offset + 1 < text.length ? 2 : 1;
}

function textblockDepth($pos: ResolvedPos) {
  return $pos.parent.isTextblock ? $pos.depth : -1;
}

function ancestorDepth(
  $pos: ResolvedPos,
  pred: (node: Node) => boolean,
  coverTo?: number
) {
  for (let d = $pos.depth; d > 0; d--) {
    if (
      pred($pos.node(d)) &&
      (coverTo === undefined || coverTo <= $pos.end(d))
    ) {
      return d;
    }
  }

  return -1;
}

const isContainerLevel = (node: Node) =>
  node.type === "doc" ||
  node.type === "tableCell" ||
  node.type === "tableHeader";

const isCell = (node: Node) =>
  node.type === "tableCell" || node.type === "tableHeader";

// ---------------------------------------------------------------------------
// Deleting ranges

function cellRanges(doc: Node, from: number, to: number) {
  const ranges: { from: number; to: number }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      const start = pos + 1;
      const end = start + node.content.size;
      const a = Math.max(from, start);
      const b = Math.min(to, end);

      if (b > a) ranges.push({ from: a, to: b });

      return false;
    }

    return true;
  });

  return ranges;
}

/**
 * Deletes `from..to` (caret positions), joining the textblocks at its ends.
 * Across table cells only the text goes (the grid stays balanced).
 */
export function deleteRange(tr: Transaction, from: number, to: number) {
  if (from >= to) return;
  const $from = tr.doc.resolve(from);
  const $to = tr.doc.resolve(to);

  if ($from.sameParent($to)) {
    tr.delete(from, to);

    return;
  }

  const shared = $from.sharedDepth(to);

  const crossesCells = (() => {
    for (let d = $from.depth; d > shared; d--) {
      if (isCell($from.node(d))) return true;
    }

    for (let d = $to.depth; d > shared; d--) {
      if (isCell($to.node(d))) return true;
    }

    return false;
  })();

  if (crossesCells) {
    for (const range of cellRanges(tr.doc, from, to).reverse()) {
      tr.delete(range.from, range.to);
    }

    return;
  }

  // Same structure on both sides: ProseMirror's replace joins them.
  if (
    $from.depth === $to.depth &&
    tr.maybeStep(new ReplaceStep(from, to, Slice.empty))
  ) {
    return;
  }

  // Otherwise: cut both textblocks, drop what lies between, move the rest
  // of the last textblock into the first.
  const fromBlockEnd = $from.end();
  const toBlockStart = $to.start();
  const rest = $to.parent.content.cut($to.parentOffset);
  // Remove the second textblock and any ancestors it would leave empty.
  let removeFrom = $to.before();
  let removeTo = $to.after();

  for (
    let d = $to.depth - 1;
    d > shared && $to.node(d).childCount === 1 && !isCell($to.node(d));
    d--
  ) {
    removeFrom = $to.before(d);
    removeTo = $to.after(d);
  }

  // Whole nodes strictly between the two textblocks.
  const between: { from: number; to: number }[] = [];
  tr.doc.nodesBetween($from.after(), toBlockStart - 1, (node, pos) => {
    const end = pos + node.nodeSize;

    if (pos >= $from.after() && end <= removeFrom) {
      between.push({ from: pos, to: end });

      return false;
    }

    return true;
  });
  tr.delete(removeFrom, removeTo);

  for (const range of between.reverse()) {
    tr.delete(tr.mapping.map(range.from, 1), tr.mapping.map(range.to, -1));
  }

  const mappedFrom = tr.mapping.map(from, -1);
  tr.delete(mappedFrom, tr.mapping.map(fromBlockEnd, 1));

  if (rest.size) tr.insert(mappedFrom, rest);
  tr.setSelection(caret(mappedFrom));
}

/** Deletes the selection; select-all leaves one empty paragraph. */
export const deleteSelection: Command = (state, dispatch) => {
  const { selection } = state;

  if (selection.empty) return false;

  if (dispatch) {
    const { tr } = state;
    deleteSelectionIn(tr);
    dispatch(tr.setMeta("uiEvent", "delete"));
  }

  return true;
};

export function deleteSelectionIn(tr: Transaction) {
  const { selection } = tr;

  if (selection.kind === "all") {
    tr.replaceWith(0, tr.doc.content.size, createNode("paragraph"));
    tr.setSelection(caret(1));
  } else if (selection.kind === "node") {
    tr.delete(selection.from, selection.to);
    tr.setSelection(caret(nearestTextPos(tr.doc, selection.from)));
  } else if (!selection.empty) {
    const { from, to } = selection;
    deleteRange(tr, from, to);

    if (!tr.selectionSet || tr.selection.from !== tr.selection.to) {
      tr.setSelection(caret(nearestTextPos(tr.doc, tr.mapping.map(from, -1))));
    }
  }
}

// ---------------------------------------------------------------------------
// Typing

/** Inserts typed text over the selection, with stored or caret marks. */
export function insertText(text: string) {
  const command: Command = (state, dispatch) => {
    if (dispatch) {
      const { tr } = state;

      const marks =
        state.storedMarks ??
        (state.selection.empty
          ? state.doc.resolve(state.selection.from).marks()
          : null);

      if (state.selection.empty) {
        tr.insertText(
          text,
          state.selection.from,
          state.selection.from,
          marks ?? Mark.none
        );
        tr.setSelection(caret(state.selection.from + text.length));
      } else {
        const startNode =
          state.selection.kind === "text"
            ? state.doc.nodeAt(state.selection.from)
            : state.selection.kind === "node"
              ? state.doc.nodeAt(state.selection.from)
              : null;

        deleteSelectionIn(tr);

        const keep =
          startNode && startNode.isInline
            ? Mark.removeType(startNode.marks, "link")
            : Mark.none;

        const at = tr.selection.from;
        tr.insertText(text, at, at, marks ?? keep);
        tr.setSelection(caret(at + text.length));
      }

      if (/\s$/u.test(text)) autolinkBefore(tr, tr.selection.from - 1);
      dispatch(tr.setMeta("uiEvent", "input"));
    }

    return true;
  };

  return command;
}

/**
 * Turns the URL-like word ending at `pos` into a link (autolink on
 * whitespace). Text that is already linked, or runs into an atom, is left.
 */
export function autolinkBefore(tr: Transaction, pos: number) {
  const $pos = tr.doc.resolve(pos);

  if (!$pos.parent.isTextblock) return;
  let text = "";
  let start = pos;

  for (
    let index = $pos.index(), offset = $pos.textOffset;
    index >= 0;
    index--
  ) {
    const child = $pos.parent.maybeChild(index);

    if (!child) continue;

    if (!child.isText || hasMark(child.marks, "link")) break;
    // SAFETY: isText holds only for TextNode instances.
    const value = (child as TextNode).text;

    const part = offset
      ? value.slice(0, offset)
      : index === $pos.index() && !$pos.textOffset
        ? ""
        : value;

    if (index === $pos.index() && !$pos.textOffset) {
      offset = 0;
      continue;
    }

    text = part + text;
    start -= part.length;
    offset = 0;

    if (/\s/u.test(part)) break;
  }

  const word = /\S+$/u.exec(text);

  if (!word) return;
  const wordStart = start + word.index;

  for (const match of findUrls(word[0])) {
    if (/^[.,;:!?'"\u2019\u201D)\]]*$/u.test(word[0].slice(match.end))) {
      tr.addMark(
        wordStart + match.start,
        wordStart + match.end,
        Mark.link(match.href)
      );
    }
  }
}

/** Links URL-like words in plain inline content (pasted text). */
export function linkifyFragment(fragment: Fragment) {
  const mapNode = (node: Node): Node[] => {
    if (node.isText) {
      if (hasMark(node.marks, "link")) return [node];
      // SAFETY: isText holds only for TextNode instances.
      const { text } = node as TextNode;
      const urls = findUrls(text);

      if (!urls.length) return [node];
      const parts: Node[] = [];
      let at = 0;

      for (const url of urls) {
        if (url.start > at) {
          parts.push(createText(text.slice(at, url.start), node.marks));
        }

        parts.push(
          createText(
            text.slice(url.start, url.end),
            Mark.link(url.href).addToSet(node.marks)
          )
        );
        at = url.end;
      }

      if (at < text.length) parts.push(createText(text.slice(at), node.marks));

      return parts;
    }

    if (!node.content.size) return [node];
    const children: Node[] = [];
    node.forEach((child) => children.push(...mapNode(child)));

    return [node.copy(Fragment.from(children))];
  };

  const result: Node[] = [];
  fragment.forEach((node) => result.push(...mapNode(node)));

  return Fragment.from(result);
}

/** Shift-Enter: a hard break that keeps the marks. */
export const insertHardBreak: Command = (state, dispatch) => {
  if (state.selection.kind === "all" && !dispatch) return true;

  if (dispatch) {
    const { tr } = state;
    const marks = state.activeMarks;

    if (!state.selection.empty) deleteSelectionIn(tr);
    const pos = tr.selection.from;
    tr.insert(
      pos,
      createNode("hardBreak", null, null, Mark.removeType(marks, "link"))
    );
    tr.setSelection(caret(pos + 1));
    tr.setStoredMarks(Mark.removeType(marks, "link"));
    dispatch(tr.setMeta("uiEvent", "enter"));
  }

  return true;
};

// ---------------------------------------------------------------------------
// Enter

export const enter: Command = (state, dispatch) => {
  const { tr } = state;
  const marks = Mark.removeType(state.activeMarks, "link");

  if (!state.selection.empty) deleteSelectionIn(tr);
  const pos = tr.selection.from;
  const $pos = tr.doc.resolve(pos);
  const d = textblockDepth($pos);

  if (d < 0) return false;
  const { parent } = $pos;
  const container = $pos.node(d - 1);
  const empty = parent.content.size === 0;

  if (container.type === "listItem") {
    if (empty && $pos.index(d - 1) === 0 && container.childCount === 1) {
      // Empty item: leave the list (or go up one level).
      if (!dispatch) return true;
      const lifted = liftListItemIn(tr);

      if (!lifted) return false;
      dispatch(tr.setMeta("uiEvent", "enter"));

      return true;
    }

    if (!dispatch) return true;
    tr.split(pos, 2);
    tr.setSelection(caret(nearestTextPos(tr.doc, tr.mapping.map(pos, 1))));

    if (marks.length) tr.setStoredMarks(marks);
    dispatch(tr.setMeta("uiEvent", "enter"));

    return true;
  }

  if (empty && container.type === "blockquote") {
    if (!dispatch) return true;
    liftBlock(tr, $pos);
    dispatch(tr.setMeta("uiEvent", "enter"));

    return true;
  }

  // At the very start of a document that opens with a table: a paragraph before it.
  if (
    isCell(container) &&
    $pos.parentOffset === 0 &&
    pos === nearestTextPos(tr.doc, 0) &&
    tr.doc.firstChild?.type === "table"
  ) {
    if (!dispatch) return true;
    tr.insert(0, createNode("paragraph"));
    tr.setSelection(caret(1));
    dispatch(tr.setMeta("uiEvent", "enter"));

    return true;
  }

  if (!dispatch) return true;
  tr.split(pos, 1);
  tr.setSelection(caret(tr.mapping.map(pos, 1)));
  autolinkBefore(tr, tr.mapping.map(pos, -1));

  if (marks.length) tr.setStoredMarks(marks);
  dispatch(tr.setMeta("uiEvent", "enter"));

  return true;
};

/** Lifts the textblock at `$pos` out of its blockquote (splitting the quote). */
function liftBlock(tr: Transaction, $pos: ResolvedPos) {
  const range = $pos.blockRange();

  if (!range) return false;
  tr.lift(range, range.depth - 1);

  return true;
}

// ---------------------------------------------------------------------------
// Backspace and Delete

export const backspace: Command = (state, dispatch) => {
  if (!state.selection.empty) return deleteSelection(state, dispatch);
  const { from: pos } = state.selection;
  const $pos = state.doc.resolve(pos);
  const d = textblockDepth($pos);

  if (d < 0) return false;

  if ($pos.parentOffset > 0) {
    const before = $pos.nodeBefore;

    if (!before) {
      throw new Error("No node before a position inside a textblock");
    }

    const size = before.isText
      ? graphemeBefore(
          // SAFETY: isText holds only for TextNode instances.
          (before as TextNode).text,
          // SAFETY: as above.
          (before as TextNode).text.length
        )
      : 1;

    if (dispatch) {
      const tr = state.tr.delete(pos - size, pos);
      tr.setSelection(caret(pos - size));
      dispatch(tr.setMeta("uiEvent", "delete"));
    }

    return true;
  }

  return joinBackward(state, dispatch);
};

/** Backspace at the start of a textblock. */
export const joinBackward: Command = (state, dispatch) => {
  const pos = state.selection.from;
  const $pos = state.doc.resolve(pos);
  const d = $pos.depth;
  const container = $pos.node(d - 1);
  const index = $pos.index(d - 1);
  const { tr } = state;

  if (isCell(container) && index === 0) return true; // Cells are isolating.

  if (container.type === "listItem" && index === 0) {
    const listDepth = d - 2;
    const listNode = $pos.node(listDepth);
    const itemIndex = $pos.index(listDepth);

    if (itemIndex === 0) {
      // First item: lift it out (top level) or up a level.
      if (!dispatch) return true;
      liftListItemIn(tr);
      dispatch(tr.setMeta("uiEvent", "delete"));

      return true;
    }

    // Join with the previous item: our paragraph goes to the end of its
    // last textblock, our other children follow it.
    if (!dispatch) return true;
    const prev = listNode.child(itemIndex - 1);
    const itemNode = container;
    const paragraph = $pos.parent;
    const prevStart = $pos.posAtIndex(itemIndex - 1, listDepth);
    const lastText = lastTextblockEnd(prev, prevStart);
    const itemStart = $pos.before(d - 1);
    const itemEnd = $pos.after(d - 1);
    const rest: Node[] = [];
    itemNode.forEach((child, _o, i) => i > 0 && rest.push(child));
    tr.delete(itemStart, itemEnd);

    if (rest.length) tr.insert(itemStart - 1, rest);

    if (paragraph.content.size) tr.insert(lastText, paragraph.content);
    tr.setSelection(caret(lastText));
    dispatch(tr.setMeta("uiEvent", "delete"));

    return true;
  }

  if (container.type === "blockquote" && index === 0) {
    if (!dispatch) return true;
    liftBlock(tr, $pos);
    dispatch(tr.setMeta("uiEvent", "delete"));

    return true;
  }

  if (container.type === "blockquote" && index > 0) {
    // Split the quote around this paragraph and lift it (Tiptap Blockquote).
    if (!dispatch) return true;
    liftBlock(tr, $pos);
    dispatch(tr.setMeta("uiEvent", "delete"));

    return true;
  }

  if (index === 0) return false;
  const prev = container.child(index - 1);
  const blockStart = $pos.before(d);
  const prevStart = blockStart - prev.nodeSize;

  if (prev.isTextblock) {
    if (!dispatch) return true;
    tr.join(blockStart, 1);
    tr.setSelection(caret(blockStart - 1));
    dispatch(tr.setMeta("uiEvent", "delete"));

    return true;
  }

  if (prev.type === "table") {
    // Empty paragraph after a table goes; otherwise nothing happens.
    if (!dispatch) return true;

    if ($pos.parent.content.size === 0 && container.childCount > index + 1) {
      tr.delete(blockStart, $pos.after(d));
    }

    tr.setSelection(caret(nearestTextPos(tr.doc, blockStart, -1)));

    dispatch(tr);

    return true;
  }

  // A list or quote before: merge into its last textblock.
  if (!dispatch) return true;
  const target = lastTextblockEnd(prev, prevStart);
  const { content } = $pos.parent;
  tr.delete(blockStart, $pos.after(d));

  if (content.size) tr.insert(target, content);
  tr.setSelection(caret(target));
  dispatch(tr.setMeta("uiEvent", "delete"));

  return true;
};

function lastTextblockEnd(node: Node, nodePos: number) {
  const end = nodePos + node.nodeSize - 1;
  let found = -1;
  node.descendants((child, pos) => {
    if (child.isTextblock) {
      found = nodePos + 1 + pos + 1 + child.content.size;

      return false;
    }

    return true;
  });

  return found >= 0 ? found : end;
}

export const deleteForward: Command = (state, dispatch) => {
  if (!state.selection.empty) return deleteSelection(state, dispatch);
  const pos = state.selection.from;
  const $pos = state.doc.resolve(pos);
  const d = textblockDepth($pos);

  if (d < 0) return false;

  if ($pos.parentOffset < $pos.parent.content.size) {
    const after = $pos.nodeAfter;

    if (!after) throw new Error("No node after a position inside a textblock");

    // SAFETY: isText holds only for TextNode instances.
    const size = after.isText ? graphemeAfter((after as TextNode).text, 0) : 1;

    if (dispatch) {
      const tr = state.tr.delete(pos, pos + size);
      tr.setSelection(caret(pos));
      dispatch(tr.setMeta("uiEvent", "delete"));
    }

    return true;
  }

  // At the end: the next textblock in document order joins this one,
  // unless it is in another cell.
  const next = nextTextblock(state.doc, $pos.after(d));

  if (!next) return true;
  const $next = state.doc.resolve(next.start);

  for (let depth = Math.max($pos.depth, $next.depth); depth > 0; depth--) {
    const a = depth <= $pos.depth ? $pos.node(depth) : null;
    const b = depth <= $next.depth ? $next.node(depth) : null;

    if ((a && isCell(a)) || (b && isCell(b))) {
      if (a !== b) return true;
      break;
    }
  }

  if (!dispatch) return true;
  const { tr } = state;
  deleteRange(tr, pos, next.start);
  tr.setSelection(caret(tr.mapping.map(pos, -1)));
  dispatch(tr.setMeta("uiEvent", "delete"));

  return true;
};

function nextTextblock(doc: Node, after: number) {
  let found: { start: number } | undefined;
  doc.descendants((node, pos) => {
    if (found) return false;

    if (pos + node.nodeSize <= after) return false;

    if (node.isTextblock && pos >= after) {
      found = { start: pos + 1 };

      return false;
    }

    return true;
  });

  return found ?? null;
}

// ---------------------------------------------------------------------------
// Marks

/** Whether a mark set has a mark of `type` (Mark.find's result as a boolean). */
const hasMark = (set: readonly Mark[], type: MarkName) =>
  set.some((mark) => mark.type === type);

function rangeAllHasMark(doc: Node, from: number, to: number, type: MarkName) {
  let all = true;
  let any = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline) {
      any = true;

      if (!hasMark(node.marks, type)) all = false;
    }

    return all;
  });

  return any && all;
}

export function isMarkActive(state: EditorState, type: MarkName) {
  const { selection } = state;

  if (selection.empty) return Boolean(Mark.find(state.activeMarks, type));

  return rangeAllHasMark(state.doc, selection.from, selection.to, type);
}

export function toggleMark(type: Exclude<MarkName, "link">) {
  const command: Command = (state, dispatch) => {
    if (!dispatch) return true;

    const mark =
      type === "bold"
        ? Mark.bold
        : type === "italic"
          ? Mark.italic
          : Mark.underline;

    const { selection } = state;
    const { tr } = state;

    if (selection.empty) {
      const marks = state.activeMarks;
      tr.setStoredMarks(
        hasMark(marks, type)
          ? Mark.removeType(marks, type)
          : mark.addToSet(marks)
      );
    } else if (rangeAllHasMark(state.doc, selection.from, selection.to, type)) {
      tr.removeMark(selection.from, selection.to, mark);
    } else {
      tr.addMark(selection.from, selection.to, mark);
    }

    dispatch(tr.setMeta("uiEvent", "format"));

    return true;
  };

  return command;
}

/** The range of the link around a caret (or the selection), and its href. */
export function linkAround(state: EditorState) {
  const { selection } = state;
  const $pos = state.doc.resolve(selection.from);

  if (!$pos.parent.isTextblock) return null;

  const at = $pos.textOffset
    ? $pos.parent.child($pos.index())
    : ($pos.nodeAfter ?? $pos.nodeBefore);

  let link = at ? Mark.find(at.marks, "link") : undefined;

  let index = $pos.textOffset
    ? $pos.index()
    : $pos.nodeAfter && link
      ? $pos.index()
      : $pos.index() - 1;

  if (!link && $pos.nodeBefore) {
    link = Mark.find($pos.nodeBefore.marks, "link");
    index = $pos.index() - 1;
  }

  if (!link) return null;
  const { parent } = $pos;
  let startIndex = index;

  while (startIndex > 0 && link.isInSet(parent.child(startIndex - 1).marks)) {
    startIndex--;
  }

  let endIndex = index;

  while (
    endIndex + 1 < parent.childCount &&
    link.isInSet(parent.child(endIndex + 1).marks)
  ) {
    endIndex++;
  }

  const start = $pos.start();
  let from = start;

  for (let i = 0; i < startIndex; i++) from += parent.child(i).nodeSize;
  let to = from;

  for (let i = startIndex; i <= endIndex; i++) to += parent.child(i).nodeSize;

  return { from, to, href: String(link.attrs.href ?? "") };
}

/**
 * The link popover's Apply: `href` on the selection (a caret in a link
 * takes the whole link); with nothing selected the address is inserted
 * as its own label. Refuses hrefs outside the allowlist.
 */
export function setLink(href: string) {
  const command: Command = (state, dispatch) => {
    if (!isAllowedHref(href)) return false;

    if (!dispatch) return true;
    const { tr } = state;
    let { from, to } = state.selection;

    if (state.selection.empty) {
      const around = linkAround(state);

      if (around) ({ from, to } = around);
    }

    if (from === to) {
      const marks = Mark.removeType(state.activeMarks, "link");
      tr.insert(from, createText(href, Mark.link(href).addToSet(marks)));
      tr.setSelection(caret(from + href.length));
      tr.setStoredMarks(marks);
    } else {
      tr.removeMark(from, to, Mark.link(""));
      tr.addMark(from, to, Mark.link(href));
    }

    dispatch(tr.setMeta("uiEvent", "format"));

    return true;
  };

  return command;
}

export const unsetLink: Command = (state, dispatch) => {
  let { from, to } = state.selection;

  if (state.selection.empty) {
    const around = linkAround(state);

    if (!around) return false;
    ({ from, to } = around);
  }

  if (dispatch) {
    dispatch(
      state.tr.removeMark(from, to, Mark.link("")).setMeta("uiEvent", "format")
    );
  }

  return true;
};

// ---------------------------------------------------------------------------
// Lists

function listDepthFor(state: EditorState) {
  const { $from, $to } = {
    $from: state.doc.resolve(state.selection.from),
    $to: state.doc.resolve(state.selection.to),
  };

  void $to;

  return ancestorDepth($from, isList, state.selection.to);
}

export function isInList(state: EditorState, type: NodeName) {
  const d = listDepthFor(state);

  return (
    d >= 0 && state.doc.resolve(state.selection.from).node(d).type === type
  );
}

export function isInBlockquote(state: EditorState) {
  return (
    ancestorDepth(
      state.doc.resolve(state.selection.from),
      (n) => n.type === "blockquote",
      state.selection.to
    ) >= 0
  );
}

/** Indexes of the items of the list at `listDepth` the selection touches. */
function selectedItems(tr: Transaction, listDepth: number) {
  const $from = tr.doc.resolve(tr.selection.from);
  const $to = tr.doc.resolve(tr.selection.to);
  const start = $from.index(listDepth);
  const listStart = $from.start(listDepth);
  let end = start;
  const listNode = $from.node(listDepth);

  for (
    let i = start, pos = $from.posAtIndex(start, listDepth);
    i < listNode.childCount;
    i++
  ) {
    if (pos < $to.pos) end = i;
    pos += listNode.child(i).nodeSize;
  }

  void listStart;

  return { start, end };
}

/** Lifts the selected list items one level (out of the list at the top). */
export function liftListItemIn(tr: Transaction) {
  const $from = tr.doc.resolve(tr.selection.from);
  const listDepth = ancestorDepth($from, isList);

  if (listDepth < 0) return false;
  const listNode = $from.node(listDepth);
  const { start, end } = selectedItems(tr, listDepth);
  const listPos = $from.before(listDepth);
  const parent = $from.node(listDepth - 1);
  const items = listNode.content.content;
  const before = items.slice(0, start);
  const lifted = items.slice(start, end + 1);
  const after = items.slice(end + 1);

  if (parent.type === "listItem") {
    // Nested: the items move to the outer list after the parent item; the
    // items after them stay nested under the last lifted one.
    const outerDepth = listDepth - 2;
    const outer = $from.node(outerDepth);
    const parentIndex = $from.index(outerDepth);
    const parentItem = parent;
    const nestedIndex = $from.index(listDepth - 1);
    const parentChildren = parentItem.content.content.slice();
    const tail = parentChildren.splice(nestedIndex);
    tail.shift();

    if (before.length) {
      parentChildren.push(listNode.copy(Fragment.from(before)));
    }

    const newParent = parentItem.copy(Fragment.from(parentChildren));
    const moved = lifted.slice();

    if (after.length || tail.length) {
      const last = moved.at(-1);

      if (!last) throw new Error("Lifting moved no list item");
      const extra: Node[] = [];

      if (after.length) extra.push(listNode.copy(Fragment.from(after)));
      extra.push(...tail);
      moved[moved.length - 1] = last.copy(
        last.content.append(Fragment.from(extra))
      );
    }

    const outerItems = outer.content.content.slice();
    outerItems.splice(parentIndex, 1, newParent, ...moved);
    rewriteBlocks(tr, $from.before(outerDepth), $from.after(outerDepth), [
      outer.copy(Fragment.from(outerItems)),
    ]);

    return true;
  }

  const replacement: Node[] = [];

  if (before.length) replacement.push(listNode.copy(Fragment.from(before)));

  for (const li of lifted) li.forEach((child) => replacement.push(child));

  if (after.length) replacement.push(listNode.copy(Fragment.from(after)));
  rewriteBlocks(tr, listPos, listPos + listNode.nodeSize, replacement);

  return true;
}

export const liftListItem: Command = (state, dispatch) => {
  const { tr } = state;

  if (!liftListItemIn(tr)) return false;
  dispatch?.(tr.setMeta("uiEvent", "format"));

  return true;
};

/** Tab in a list: the selected items become children of the item above. */
export const sinkListItem: Command = (state, dispatch) => {
  const $from = state.doc.resolve(state.selection.from);
  const listDepth = ancestorDepth($from, isList);

  if (listDepth < 0) return false;
  const { tr } = state;
  const { start, end } = selectedItems(tr, listDepth);

  // The first item can't go deeper; the key is still consumed.
  if (start === 0) return true;

  if (!dispatch) return true;
  const listNode = $from.node(listDepth);
  const items = listNode.content.content.slice();
  const prev = items[start - 1];

  if (!prev) throw new Error("The list has no item before the selection");
  const moving = items.slice(start, end + 1);
  const last = prev.lastChild;
  let newPrev: Node;

  if (last && last.type === listNode.type) {
    newPrev = prev.copy(
      prev.content.replaceChildAt(
        prev.childCount - 1,
        last.copy(last.content.append(Fragment.from(moving)))
      )
    );
  } else {
    newPrev = prev.copy(
      prev.content.addToEnd(createNode(listNode.type, null, moving))
    );
  }

  items.splice(start - 1, end - start + 2, newPrev);
  const listPos = $from.before(listDepth);
  rewriteBlocks(tr, listPos, listPos + listNode.nodeSize, [
    listNode.copy(Fragment.from(items)),
  ]);
  dispatch(tr.setMeta("uiEvent", "format"));

  return true;
};

/**
 * Bulleted/Numbered list: in a list of this type, lift the items out; in
 * the other type, switch the innermost list; otherwise wrap the selected
 * blocks, one item per paragraph, joining a neighbouring list of the type.
 */
export function toggleList(type: "bulletList" | "orderedList") {
  const command: Command = (state, dispatch) => {
    const $from = state.doc.resolve(state.selection.from);
    const listDepth = ancestorDepth($from, isList, state.selection.to);
    const { tr } = state;

    if (listDepth >= 0) {
      const listNode = $from.node(listDepth);

      if (!dispatch) return true;

      if (listNode.type === type) {
        liftListItemIn(tr);
      } else {
        tr.setNodeType(
          $from.before(listDepth),
          type,
          type === "orderedList" ? { start: 1, type: null } : {}
        );
      }

      dispatch(tr.setMeta("uiEvent", "format"));

      return true;
    }

    const range = $from.blockRange(
      state.doc.resolve(state.selection.to),
      (node) => node.type !== "listItem"
    );

    if (!range) return false;

    if (!dispatch) return true;
    const blocks: Node[] = [];

    for (let i = range.startIndex; i < range.endIndex; i++) {
      blocks.push(range.parent.child(i));
    }

    const out: Node[] = [];
    let pending: Node[] = [];

    const flush = () => {
      if (pending.length) out.push(list(type, pending));
      pending = [];
    };

    for (const block of blocks) {
      for (const part of flattenToParagraphs(block)) {
        if (part.type === "table") {
          flush();
          out.push(part);
        } else {
          pending.push(item([part]));
        }
      }
    }

    flush();
    let from = range.start;
    let to = range.end;

    // Join with a list of the same type right before or after.
    const before =
      range.startIndex > 0 ? range.parent.child(range.startIndex - 1) : null;

    const afterNode =
      range.endIndex < range.parent.childCount
        ? range.parent.child(range.endIndex)
        : null;

    const first = out[0];

    if (before && before.type === type && first?.type === type) {
      from -= before.nodeSize;
      out[0] = before.copy(before.content.append(first.content));
    }

    const last = out.at(-1);

    if (afterNode && afterNode.type === type && last?.type === type) {
      to += afterNode.nodeSize;
      out[out.length - 1] = last.copy(last.content.append(afterNode.content));
    }

    rewriteBlocks(tr, from, to, out);
    dispatch(tr.setMeta("uiEvent", "format"));

    return true;
  };

  return command;
}

// ---------------------------------------------------------------------------
// Blockquote

export const toggleBlockquote: Command = (state, dispatch) => {
  const $from = state.doc.resolve(state.selection.from);

  const quoteDepth = ancestorDepth(
    $from,
    (n) => n.type === "blockquote",
    state.selection.to
  );

  const { tr } = state;

  if (quoteDepth >= 0) {
    if (!dispatch) return true;
    const quote = $from.node(quoteDepth);
    rewriteBlocks(
      tr,
      $from.before(quoteDepth),
      $from.after(quoteDepth),
      quote.content.content
    );
    dispatch(tr.setMeta("uiEvent", "format"));

    return true;
  }

  const range = $from.blockRange(
    state.doc.resolve(state.selection.to),
    (node) => node.type !== "listItem" && !isList(node)
  );

  if (!range) return false;

  if (!dispatch) return true;
  tr.wrap(range, [{ type: "blockquote" }]);
  dispatch(tr.setMeta("uiEvent", "format"));

  return true;
};

// ---------------------------------------------------------------------------
// Clear formatting

/** Removes marks (links too) and turns the selected blocks into top-level paragraphs. */
export const clearFormatting: Command = (state, dispatch) => {
  if (!dispatch) return true;
  const { tr } = state;
  const { from, to } = state.selection;

  if (from === to) tr.setStoredMarks(Mark.none);
  else tr.removeMark(from, to, null);
  const $from = tr.doc.resolve(from);
  const range = $from.blockRange(tr.doc.resolve(to), isContainerLevel);

  if (range) {
    const out: Node[] = [];
    let changed = false;
    let pos = range.start;

    for (let i = range.startIndex; i < range.endIndex; i++) {
      const block = range.parent.child(i);
      const parts = clearIn(block, pos, from, to);

      if (parts.length !== 1 || parts[0] !== block) changed = true;
      out.push(...parts);
      pos += block.nodeSize;
    }

    if (changed) rewriteBlocks(tr, range.start, range.end, out);
  }

  dispatch(tr.setMeta("uiEvent", "format"));

  return true;
};

function clearIn(node: Node, pos: number, from: number, to: number): Node[] {
  if (node.isTextblock || node.type === "table") return [node];

  if (node.type === "listItem") return flattenToParagraphs(node);
  const out: Node[] = [];
  let group: Node[] = [];

  const flush = () => {
    if (group.length) out.push(node.copy(Fragment.from(group)));
    group = [];
  };

  node.forEach((child, offset) => {
    const start = pos + 1 + offset;
    const end = start + child.nodeSize;

    if (end > from && start < to) {
      flush();
      out.push(...clearIn(child, start, from, to));
    } else {
      group.push(child);
    }
  });
  flush();

  return out;
}

// ---------------------------------------------------------------------------
// Select all, tables, block input rules

export const selectAll: Command = (state, dispatch) => {
  dispatch?.(state.tr.setSelection(new AllSelection(state.doc.content.size)));

  return true;
};

/** Tab/Shift-Tab in a table: next/previous cell; Tab in the last cell adds a row. */
export function goToCell(dir: 1 | -1) {
  const command: Command = (state, dispatch) => {
    const $from = state.doc.resolve(state.selection.from);
    const cellDepth = ancestorDepth($from, isCell);

    if (cellDepth < 0) return false;
    const tableDepth = cellDepth - 2;
    const table = $from.node(tableDepth);
    const tableStart = $from.start(tableDepth);
    const cells: { pos: number; node: Node }[] = [];
    table.forEach((row, rowOffset) => {
      row.forEach((cell, cellOffset) =>
        cells.push({ pos: tableStart + rowOffset + 1 + cellOffset, node: cell })
      );
    });

    const current = cells.findIndex(
      (cell) => cell.pos === $from.before(cellDepth)
    );

    const target = cells[current + dir];

    if (!dispatch) return true;
    const { tr } = state;

    if (target) {
      tr.setSelection(caret(lastTextblockEnd(target.node, target.pos)));
    } else {
      if (dir < 0) return true;
      const lastRow = table.lastChild;

      if (!lastRow) throw new Error("A table has no rows");

      const row = createNode(
        "tableRow",
        null,
        lastRow.content.content.map(() =>
          createNode("tableCell", null, [createNode("paragraph")])
        )
      );

      const insertAt = tableStart + table.content.size;
      tr.insert(insertAt, row);
      tr.setSelection(caret(insertAt + 3));
    }

    dispatch(tr);

    return true;
  };

  return command;
}

/** Typed `- `, `* `, `+ `, `1. ` or `> ` at a paragraph's start (spec §2.3, kept). */
export function blockInputRule(state: EditorState, typed: string) {
  if (typed !== " " || !state.selection.empty) return null;
  const $pos = state.doc.resolve(state.selection.from);

  if (!$pos.parent.isTextblock) return null;
  const container = $pos.node($pos.depth - 1);

  if ($pos.parentOffset < 1) return null;
  const before = $pos.parent.textBetween(0, $pos.parentOffset - 1);

  const first = $pos.parent.firstChild;

  if (first && !first.isText) return null;
  const inList = ancestorDepth($pos, isList) >= 0;

  let kind: {
    type: "bulletList" | "orderedList" | "blockquote";
    start?: number;
  } | null = null;

  if (/^[-+*]$/u.test(before) && !inList) kind = { type: "bulletList" };
  else if (/^(\d+)\.$/u.test(before) && !inList) {
    kind = { type: "orderedList", start: Math.trunc(Number(before)) };
  } else if (before === ">" && container.type !== "listItem") {
    kind = { type: "blockquote" };
  }

  if (!kind) return null;
  const { tr } = state;
  const start = $pos.start();
  tr.delete(start, $pos.pos);
  const $start = tr.doc.resolve(start);
  const range = $start.blockRange();

  if (!range) return null;

  if (kind.type === "blockquote") {
    tr.wrap(range, [{ type: "blockquote" }]);
  } else {
    tr.wrap(range, [
      {
        type: kind.type,
        attrs:
          kind.type === "orderedList"
            ? { start: kind.start ?? 1, type: null }
            : {},
      },
      { type: "listItem" },
    ]);
  }

  tr.setSelection(caret(tr.mapping.map(start, 1)));

  return tr.setMeta("uiEvent", "format");
}

/** Replace the whole document's content (select-all then type). */
export function replaceAllWithText(
  tr: Transaction,
  text: string,
  marks: readonly Mark[]
) {
  tr.replaceWith(
    0,
    tr.doc.content.size,
    createNode("paragraph", null, text ? [createText(text, marks)] : [])
  );
  tr.setSelection(caret(1 + text.length));
}

export { NodeSelection, ReplaceError, TextSelection };
