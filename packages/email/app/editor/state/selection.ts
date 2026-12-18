/**
 * Selections in model positions. Every inline node lives in a paragraph, so
 * a caret is valid wherever the parent is a textblock; atoms get a
 * NodeSelection; Mod-a gives an AllSelection over the whole document.
 */
import type { Node } from "../model/node.ts";
import type { Mappable } from "../model/transform.ts";

export type Selection = TextSelection | NodeSelection | AllSelection;

export class TextSelection {
  readonly kind = "text" as const;
  constructor(
    readonly anchor: number,
    readonly head: number
  ) {}

  get from() {
    return Math.min(this.anchor, this.head);
  }

  get to() {
    return Math.max(this.anchor, this.head);
  }

  get empty() {
    return this.anchor === this.head;
  }

  map(doc: Node, mapping: Mappable) {
    const head = mapping.map(
      this.head,
      this.empty ? 1 : this.head > this.anchor ? -1 : 1
    );

    const anchor = this.empty
      ? head
      : mapping.map(this.anchor, this.anchor > this.head ? -1 : 1);

    return validTextSelection(doc, anchor, head);
  }

  eq(other: Selection) {
    return (
      other.kind === "text" &&
      other.anchor === this.anchor &&
      other.head === this.head
    );
  }

  toJSON() {
    return { kind: this.kind, anchor: this.anchor, head: this.head };
  }
}

export class NodeSelection {
  readonly kind = "node" as const;
  constructor(readonly from: number) {}

  get to() {
    return this.from + 1;
  }

  get anchor() {
    return this.from;
  }

  get head() {
    return this.to;
  }

  readonly empty = false;

  map(doc: Node, mapping: Mappable) {
    const result = mapping.mapResult(this.from, 1);
    const { pos } = result;
    const node = pos < doc.content.size ? doc.nodeAt(pos) : null;

    if (!result.deleted && node && node.isAtom && node.isInline) {
      return new NodeSelection(pos);
    }

    return validTextSelection(doc, pos, pos);
  }

  eq(other: Selection) {
    return other.kind === "node" && other.from === this.from;
  }

  toJSON() {
    return { kind: this.kind, from: this.from };
  }
}

export class AllSelection {
  readonly kind = "all" as const;
  constructor(readonly to: number) {}

  readonly from = 0;

  readonly anchor = 0;

  get head() {
    return this.to;
  }

  readonly empty = false;

  map(doc: Node) {
    return new AllSelection(doc.content.size);
  }

  eq(other: Selection) {
    return other.kind === "all" && other.to === this.to;
  }

  toJSON() {
    return { kind: this.kind };
  }
}

/** A caret position in a textblock nearest `near`, preferring direction `dir`. */
export function nearestTextPos(doc: Node, near: number, dir: 1 | -1 = 1) {
  const pos = Math.max(0, Math.min(near, doc.content.size));
  const $pos = doc.resolve(pos);

  if ($pos.parent.isTextblock) return pos;
  const forward = textblockNear(doc, pos, 1);
  const backward = textblockNear(doc, pos, -1);

  if (dir > 0) return forward ?? backward ?? 0;

  return backward ?? forward ?? 0;
}

function textblockNear(doc: Node, pos: number, dir: 1 | -1) {
  let found: number | null = null;

  if (dir > 0) {
    doc.descendants((node, p) => {
      if (found !== null) return false;

      if (p + node.nodeSize < pos) return false;

      if (node.isTextblock) {
        const start = p + 1;
        const end = start + node.content.size;

        if (end >= pos) found = Math.max(start, Math.min(pos, end));

        return false;
      }

      return true;
    });
  } else {
    doc.descendants((node, p) => {
      if (p > pos) return false;

      if (node.isTextblock) {
        const start = p + 1;
        const end = start + node.content.size;

        if (start <= pos) found = Math.min(end, Math.max(pos, start));

        return false;
      }

      return true;
    });
  }

  return found;
}

export function validTextSelection(doc: Node, anchor: number, head: number) {
  const dir = head >= anchor ? 1 : -1;
  const h = nearestTextPos(doc, head, dir);
  const a = anchor === head ? h : nearestTextPos(doc, anchor, dir > 0 ? -1 : 1);

  return new TextSelection(a, h);
}

export function caret(pos: number) {
  return new TextSelection(pos, pos);
}

export function selectionAtStart(doc: Node) {
  return caret(nearestTextPos(doc, 0, 1));
}

export function selectionAtEnd(doc: Node) {
  return caret(nearestTextPos(doc, doc.content.size, -1));
}
