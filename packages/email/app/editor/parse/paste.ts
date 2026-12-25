/**
 * Clipboard in and out (spec §2.4, §3.12). Pasted HTML is parsed with the
 * allowlist parser, atoms are filtered (an upload survives only if it is
 * this composer's and not already in the message: cut and paste moves it,
 * copy and paste or a forged span doesn't), URLs in plain text become links,
 * and the result is fitted into the selection. Copying writes our own HTML
 * and plain text, with filenames instead of attachment tokens.
 */
import { deleteSelectionIn, linkifyFragment } from "../commands/commands.ts";
import type { Node } from "../model/node.ts";
import { Fragment, Mark, createNode, createText } from "../model/node.ts";
import { serializeFragment } from "../serialize/html.ts";
import type { SentAssets } from "../serialize/html.ts";
import { plainText, sentAtomText } from "../serialize/text.ts";
import { caret } from "../state/selection.ts";
import type { EditorState, Transaction } from "../state/state.ts";
import { parseHtml, parsePastedHtml } from "./html.ts";
import { findUrls, isAllowedHref } from "./links.ts";

export const OWN_SLICE_ATTR = "data-ow-slice";

/** Which pasted atoms may stay. */
export type AtomFilter = {
  /** Upload ids of this composer that the message doesn't hold right now. */
  readonly availableAssets: ReadonlySet<string>;
  /** Owners whose stored images this editor opened with. */
  readonly storedImageOwners: ReadonlySet<string>;
};

export function filterAtoms(fragment: Fragment, filter: AtomFilter) {
  const available = new Set(filter.availableAssets);

  const walk = (content: Fragment): Fragment => {
    const children: Node[] = [];
    content.forEach((node) => {
      if (node.type === "composerAsset") {
        if (!available.delete(String(node.attr("assetId") ?? ""))) return;
      } else if (
        node.type === "storedImage" &&
        !filter.storedImageOwners.has(String(node.attr("ownerId") ?? ""))
      ) {
        return;
      }

      children.push(node.content.size ? node.copy(walk(node.content)) : node);
    });

    return Fragment.from(children);
  };

  return walk(fragment);
}

/** Spreadsheet apps also put a picture of the range on the clipboard; that picture is ignored (§5.2). */
export function isSpreadsheetHtml(html: string) {
  if (!/<table[\s>]/iu.test(html)) return false;

  return (
    /urn:schemas-microsoft-com:office:excel/iu.test(html) ||
    /<meta[^>]+name=["']?(Generator|ProgId)["']?[^>]+(Excel|Sheet)/iu.test(
      html
    ) ||
    /google-sheets-html-origin/iu.test(html) ||
    /<meta[^>]+content=["']?Numbers/iu.test(html) ||
    /data-sheets-/iu.test(html)
  );
}

/** Pasted HTML as blocks. Our own copies are read with the load rules (they keep empty lines). */
export function blocksFromHtml(html: string, filter: AtomFilter) {
  const own = html.includes(OWN_SLICE_ATTR);
  const doc = own ? parseHtml(html) : parsePastedHtml(html);

  return filterAtoms(own ? doc.content : linkifyFragment(doc.content), filter);
}

/** Plain text as blocks: a paragraph per non-empty line, URLs linked. */
export function blocksFromText(text: string, marks: readonly Mark[]) {
  const lines = text.split(/(?:\r\n?|\n)+/u);

  const blocks = lines.map((line) =>
    createNode("paragraph", null, line ? [createText(line, marks)] : [])
  );

  return linkifyFragment(Fragment.from(blocks));
}

/** A single URL pasted over selected text links the text (Tiptap linkOnPaste). */
export function pastedUrl(text: string) {
  const trimmed = text.trim();

  if (!trimmed || /\s/u.test(trimmed)) return null;
  const [match] = findUrls(trimmed);

  return match &&
    match.start === 0 &&
    match.end === trimmed.length &&
    isAllowedHref(match.href)
    ? match.href
    : null;
}

/**
 * Puts pasted blocks at the selection. One paragraph pastes inline;
 * several split the current textblock, their first and last paragraphs
 * joining its two halves; a list pasted in a list adds its items there.
 */
export function insertBlocks(tr: Transaction, blocks: Fragment) {
  deleteSelectionIn(tr);
  const nodes = blocks.content;
  const [first] = nodes;
  const last = nodes.at(-1);

  if (!first || !last) return;
  const pos = tr.selection.from;
  const $pos = tr.doc.resolve(pos);

  if (!$pos.parent.isTextblock) return;

  if (nodes.length === 1 && first.isTextblock) {
    const inline = first.content;

    if (inline.size) tr.insert(pos, inline);
    tr.setSelection(caret(pos + inline.size));

    return;
  }

  const container = $pos.node($pos.depth - 1);

  // Items of a pasted list join the list being pasted into.
  if (
    container.type === "listItem" &&
    nodes.length === 1 &&
    (first.type === "bulletList" || first.type === "orderedList")
  ) {
    const atStart = $pos.parentOffset === 0;

    const wasEmpty =
      $pos.parent.content.size === 0 && container.childCount === 1;

    tr.split(pos, 2);
    const boundary = tr.mapping.map(pos, -1) + 2;
    const items = first.content;
    tr.insert(boundary, items);
    const afterItems = boundary + items.size;
    tr.setSelection(caret(lastTextEnd(tr.doc, boundary, afterItems)));
    // Drop an empty half left behind.
    const $after = tr.doc.resolve(afterItems + 2);

    if (
      $after.parent.content.size === 0 &&
      $after.node($after.depth - 1).childCount === 1
    ) {
      tr.delete(
        afterItems,
        afterItems + $after.node($after.depth - 1).nodeSize
      );
    }

    if (wasEmpty || atStart) {
      const $first = tr.doc.resolve(boundary - 2);
      const li = $first.node($first.depth - 1);

      if ($first.parent.content.size === 0 && li.childCount === 1) {
        tr.delete(boundary - li.nodeSize, boundary);
      }
    }

    return;
  }

  const atStart = $pos.parentOffset === 0;
  tr.split(pos, 1);
  const boundary = tr.mapping.map(pos, -1) + 1;
  const content = Fragment.from(nodes);
  tr.insert(boundary, content);
  const end = boundary + content.size;
  let caretAt: number;

  if (last.isTextblock) {
    // The last pasted paragraph takes the second half.
    tr.join(end, 1);
    caretAt = end - 1;
  } else {
    caretAt = end + 1;
  }

  const mark = tr.steps.length;

  if (first.isTextblock) {
    tr.join(boundary, 1);
  } else if (
    atStart &&
    tr.doc.resolve(boundary - 1).parent.content.size === 0
  ) {
    // An empty first half before a list or table goes.
    tr.delete(boundary - 2, boundary);
  }

  for (const map of tr.mapping.maps.slice(mark)) caretAt = map.map(caretAt, 1);

  tr.setSelection(caret(caretAt));
}

function lastTextEnd(doc: Node, from: number, to: number) {
  let found = from;
  doc.nodesBetween(from, Math.min(to, doc.content.size), (node, pos) => {
    if (node.isTextblock) {
      found = pos + 1 + node.content.size;

      return false;
    }

    return true;
  });

  return found;
}

export function pasteTransaction(state: EditorState, blocks: Fragment) {
  const { tr } = state;
  insertBlocks(tr, blocks);

  return tr.setMeta("uiEvent", "paste").setMeta("scrollIntoView", true);
}

/** The index of the first of `blocks` in the text, where it holds them all in a row; -1 when it doesn't. */
function indexOfBlocks({ doc }: EditorState, blocks: Fragment) {
  for (let from = 0; from + blocks.childCount <= doc.childCount; from += 1) {
    if (blocks.content.every((block, i) => block.eq(doc.child(from + i)))) {
      return from;
    }
  }

  return -1;
}

/** Puts blocks (a signature) below the text, on lines of their own; null when the text holds them already. */
export const appendOnceTransaction = (state: EditorState, blocks: Fragment) =>
  indexOfBlocks(state, blocks) === -1
    ? state.tr
        .insert(state.doc.content.size, blocks)
        .setMeta("uiEvent", "insert")
    : null;

/**
 * Puts `now` (another mailbox's signature, or nothing) where the text has
 * `was`; below the text when there was none. Null when it was edited or
 * taken out: what the person made of it stays.
 */
export function swapBlocksTransaction(
  state: EditorState,
  was: Fragment,
  now: Fragment
) {
  if (was.childCount === 0) {
    return now.childCount === 0 ? null : appendOnceTransaction(state, now);
  }

  const index = indexOfBlocks(state, was);

  if (index === -1) return null;
  let from = 0;

  for (let i = 0; i < index; i += 1) from += state.doc.child(i).nodeSize;

  return state.tr
    .replaceWith(from, from + was.size, now)
    .setMeta("uiEvent", "insert");
}

/** Pasting a URL over selected text: link the selection. */
export function linkSelectionTransaction(state: EditorState, href: string) {
  const { from, to } = state.selection;

  return state.tr
    .addMark(from, to, Mark.link(href))
    .setMeta("uiEvent", "paste");
}

// ---------------------------------------------------------------------------
// Copy

/** The selection as clipboard HTML and text (no attachment tokens in the text). */
export function copySelection(state: EditorState, assets: SentAssets | null) {
  const { from, to } = state.selection;

  if (from === to) return null;
  const slice = state.doc.slice(from, to);
  const $from = state.doc.resolve(from);
  const shared = $from.node($from.sharedDepth(to));
  let blocks = slice.content;
  const first = blocks.firstChild;

  if (first?.isInline) {
    blocks = Fragment.from(createNode("paragraph", null, blocks));
  } else if (first?.type === "listItem") {
    blocks = Fragment.from(
      createNode(
        shared.type === "orderedList" ? "orderedList" : "bulletList",
        null,
        blocks
      )
    );
  } else if (first?.type === "tableRow") {
    blocks = Fragment.from(createNode("table", null, blocks));
  } else if (first?.type === "tableCell" || first?.type === "tableHeader") {
    blocks = Fragment.from(
      createNode("table", null, [createNode("tableRow", null, blocks)])
    );
  }

  const doc = createNode("doc", null, blocks);
  // The marker tells a paste back into an editor to read it with the load rules.
  const html = `<div ${OWN_SLICE_ATTR}="">${serializeFragment(doc.content)}</div>`;

  return {
    html,
    text: plainText(doc, sentAtomText(assets, true), { markers: false }),
  };
}
