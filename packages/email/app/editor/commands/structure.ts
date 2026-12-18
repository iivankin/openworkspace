/**
 * Helpers for structural rewrites (lists, quotes, clear formatting): a
 * range of sibling blocks is replaced by a rebuilt fragment holding the
 * same textblocks in the same order, and the selection is carried over by
 * "which textblock, which offset" rather than by step maps, which would
 * collapse it to the edges of the replaced range.
 */
import type { Node } from "../model/node.ts";
import { Fragment, createNode } from "../model/node.ts";
import type { NodeName } from "../model/schema.ts";
import {
  AllSelection,
  NodeSelection,
  TextSelection,
} from "../state/selection.ts";
import type { Selection } from "../state/selection.ts";
import type { Transaction } from "../state/state.ts";

type TextPoint = { readonly block: number; readonly offset: number };

/** The textblock index and offset of a caret position. */
export function textPoint(doc: Node, pos: number) {
  let block = -1;
  let found: TextPoint | null = null;
  doc.descendants((node, p) => {
    if (found) return false;

    if (node.isTextblock) {
      block++;

      if (pos >= p + 1 && pos <= p + 1 + node.content.size) {
        found = { block, offset: pos - p - 1 };
      }

      return false;
    }

    return true;
  });

  return found;
}

export function posOfTextPoint(doc: Node, point: TextPoint) {
  let block = -1;
  let found: number | null = null;
  doc.descendants((node, p) => {
    if (found !== null) return false;

    if (node.isTextblock) {
      block++;

      if (block === point.block) {
        found = p + 1 + Math.min(point.offset, node.content.size);
      }

      return false;
    }

    return true;
  });

  return found;
}

/** Replaces `from..to` (sibling blocks) with `content`, keeping the selection on the same text. */
export function rewriteBlocks(
  tr: Transaction,
  from: number,
  to: number,
  content: Fragment | readonly Node[]
) {
  const { selection } = tr;

  const anchor =
    selection.kind === "text" ? textPoint(tr.doc, selection.anchor) : null;

  const head =
    selection.kind === "text" ? textPoint(tr.doc, selection.head) : null;

  tr.replaceWith(from, to, Fragment.from(content));
  restore(tr, selection, anchor, head);
}

function restore(
  tr: Transaction,
  selection: Selection,
  anchor: TextPoint | null,
  head: TextPoint | null
) {
  if (selection.kind === "all") {
    tr.setSelection(new AllSelection(tr.doc.content.size));

    return;
  }

  if (selection.kind === "node") {
    tr.setSelection(
      new NodeSelection(Math.min(selection.from, tr.doc.content.size - 1))
    );

    return;
  }

  const h = head && posOfTextPoint(tr.doc, head);
  const a = anchor && posOfTextPoint(tr.doc, anchor);

  if (h !== null && a !== null) tr.setSelection(new TextSelection(a, h));
}

/** The textblocks of a block, depth first (blocks flattened, as clear formatting does). */
export function flattenToParagraphs(node: Node): Node[] {
  if (node.isTextblock) return [node];

  if (node.type === "table") return [node];
  const result: Node[] = [];
  node.forEach((child) => result.push(...flattenToParagraphs(child)));

  return result;
}

export function list(
  type: NodeName,
  items: readonly Node[],
  attrs: Node["attrs"] | null = null
) {
  return createNode(type, attrs, items);
}

export function item(content: readonly Node[]) {
  return createNode("listItem", null, content);
}

export const isList = (node: Node | null | undefined): node is Node =>
  Boolean(node && (node.type === "bulletList" || node.type === "orderedList"));
