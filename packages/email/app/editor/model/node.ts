/**
 * Immutable document tree with ProseMirror's flat integer positions:
 * entering or leaving a non-leaf node costs 1, a character costs 1 per
 * UTF-16 unit, a leaf (hard break, atom) costs 1. Fragments, slices,
 * resolved positions and the structural `replace` follow ProseMirror's
 * model closely (prosemirror-model, MIT), cut down to this schema.
 */
import { ContentMatch, DEFAULT_ATTRS, MARK_RANK, NODES } from "./schema.ts";
import type { AttrValue, Attrs, MarkName, NodeName } from "./schema.ts";

// ---------------------------------------------------------------------------
// Marks

export class Mark {
  private constructor(
    readonly type: MarkName,
    readonly attrs: Attrs
  ) {}

  static create(type: MarkName, attrs: Attrs = {}) {
    return new Mark(type, attrs);
  }

  static link(href: string) {
    return new Mark("link", { href });
  }

  static readonly bold = new Mark("bold", {});
  static readonly italic = new Mark("italic", {});
  static readonly underline = new Mark("underline", {});
  static readonly none: readonly Mark[] = [];

  get rank() {
    return MARK_RANK[this.type];
  }

  eq(other: Mark) {
    return (
      this === other ||
      (this.type === other.type && attrsEqual(this.attrs, other.attrs))
    );
  }

  /** Adds this mark to a sorted set, replacing a mark of the same type. */
  addToSet(set: readonly Mark[]) {
    let placed = false;
    const result: Mark[] = [];

    for (const other of set) {
      if (this.eq(other)) return set;

      if (other.type === this.type) {
        // Same type, other attrs: this one replaces it.
        if (!placed) result.push(this);
        placed = true;
        continue;
      }

      if (!placed && other.rank > this.rank) {
        result.push(this);
        placed = true;
      }

      result.push(other);
    }

    if (!placed) result.push(this);

    return result;
  }

  removeFromSet(set: readonly Mark[]) {
    const index = set.findIndex((mark) => mark.eq(this));

    return index === -1
      ? set
      : [...set.slice(0, index), ...set.slice(index + 1)];
  }

  isInSet(set: readonly Mark[]) {
    return set.some((mark) => mark.eq(this));
  }

  static sameSet(a: readonly Mark[], b: readonly Mark[]) {
    if (a === b) return true;

    if (a.length !== b.length) return false;

    return a.every((mark, i) => {
      const other = b[i];

      return other !== undefined && mark.eq(other);
    });
  }

  static setFrom(marks: readonly Mark[] | null | undefined) {
    if (!marks || marks.length === 0) return Mark.none;
    let set: readonly Mark[] = Mark.none;

    for (const mark of marks) set = mark.addToSet(set);

    return set;
  }

  /** The mark of `type` in a set, if any. */
  static find(set: readonly Mark[], type: MarkName) {
    return set.find((mark) => mark.type === type);
  }

  static removeType(set: readonly Mark[], type: MarkName) {
    return set.some((mark) => mark.type === type)
      ? set.filter((mark) => mark.type !== type)
      : set;
  }
}

export function attrsEqual(a: Attrs, b: Attrs) {
  if (a === b) return true;
  const keys = Object.keys(a);

  if (keys.length !== Object.keys(b).length) return false;

  for (const key of keys) {
    const x = a[key];
    const y = b[key];

    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length || x.some((v, i) => v !== y[i])) return false;
    } else if (x !== y) return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Fragment

export class Fragment {
  readonly size: number;

  private constructor(
    readonly content: readonly Node[],
    size?: number
  ) {
    this.size =
      size ?? content.reduce((total, child) => total + child.nodeSize, 0);
  }

  static readonly empty = new Fragment([], 0);

  /** Builds a fragment, merging adjacent text nodes with the same marks. */
  static from(nodes: Node | readonly Node[] | Fragment | null | undefined) {
    if (!nodes) return Fragment.empty;

    if (nodes instanceof Fragment) return nodes;

    if (nodes instanceof Node) return new Fragment([nodes], nodes.nodeSize);

    if (nodes.length === 0) return Fragment.empty;
    let joined: Node[] | null = null;
    let size = 0;

    let previous: Node | undefined;

    for (const [i, node] of nodes.entries()) {
      size += node.nodeSize;

      if (isTextNode(node) && previous?.sameMarkup(node)) {
        joined ??= nodes.slice(0, i);
        // The node before was text with the same marks, so it (or what it
        // was joined into) is the text node at the end.
        const last = joined.at(-1);

        if (last && isTextNode(last)) {
          joined[joined.length - 1] = last.withText(last.text + node.text);
        }
      } else if (joined) {
        joined.push(node);
      }

      previous = node;
    }

    return new Fragment(joined ?? nodes, size);
  }

  get childCount() {
    return this.content.length;
  }

  get firstChild() {
    return this.content[0] ?? null;
  }

  get lastChild() {
    const [last] = this.content.slice(-1);

    return last ?? null;
  }

  child(index: number) {
    const found = this.content[index];

    if (!found) throw new RangeError(`Index ${index} out of range`);

    return found;
  }

  maybeChild(index: number) {
    return this.content[index] ?? null;
  }

  forEach(f: (node: Node, offset: number, index: number) => void) {
    let offset = 0;

    for (const [i, child] of this.content.entries()) {
      f(child, offset, i);
      offset += child.nodeSize;
    }
  }

  append(other: Fragment) {
    if (!other.size) return this;

    if (!this.size) return other;
    const last = this.lastChild;
    const first = other.firstChild;
    const content = this.content.slice();
    let i = 0;

    if (
      last &&
      first &&
      isTextNode(last) &&
      isTextNode(first) &&
      last.sameMarkup(first)
    ) {
      content[content.length - 1] = last.withText(last.text + first.text);
      i = 1;
    }

    content.push(...other.content.slice(i));

    return new Fragment(content, this.size + other.size);
  }

  cut(from: number, to = this.size) {
    if (from === 0 && to === this.size) return this;
    const result: Node[] = [];
    let size = 0;

    if (to > from) {
      for (let i = 0, pos = 0; pos < to; i++) {
        let child = this.content[i];

        // Positions below `to` (at most this.size) lie inside a child.
        if (!child) break;
        const end = pos + child.nodeSize;

        if (end > from) {
          if (pos < from || end > to) {
            child = isTextNode(child)
              ? child.cut(
                  Math.max(0, from - pos),
                  Math.min(child.text.length, to - pos)
                )
              : child.cut(
                  Math.max(0, from - pos - 1),
                  Math.min(child.content.size, to - pos - 1)
                );
          }

          result.push(child);
          size += child.nodeSize;
        }

        pos = end;
      }
    }

    return new Fragment(result, size);
  }

  replaceChildAt(index: number, node: Node) {
    const current = this.content[index];

    if (current === node) return this;
    const copy = this.content.slice();
    copy[index] = node;

    return new Fragment(
      copy,
      this.size + node.nodeSize - (current?.nodeSize ?? 0)
    );
  }

  addToStart(node: Node) {
    return new Fragment([node, ...this.content], this.size + node.nodeSize);
  }

  addToEnd(node: Node) {
    return new Fragment([...this.content, node], this.size + node.nodeSize);
  }

  /** The child index containing `pos` and that child's start offset. */
  findIndex(pos: number, round = -1) {
    if (pos === 0) return { index: 0, offset: 0 };

    if (pos === this.size) {
      return { index: this.content.length, offset: this.size };
    }

    if (pos > this.size || pos < 0) {
      throw new RangeError(`Position ${pos} outside of fragment`);
    }

    for (let i = 0, cur = 0; ; i++) {
      const end = cur + this.child(i).nodeSize;

      if (end >= pos) {
        if (end === pos || round > 0) return { index: i + 1, offset: end };

        return { index: i, offset: cur };
      }

      cur = end;
    }
  }

  /** Calls `f` for every descendant overlapping `[from, to)`; return false to skip children. */
  nodesBetween(
    from: number,
    to: number,
    f: (
      node: Node,
      pos: number,
      parent: Node | null,
      index: number
    ) => boolean | undefined,
    nodeStart = 0,
    parent: Node | null = null
  ) {
    for (let i = 0, pos = 0; pos < to; i++) {
      const child = this.content[i];

      if (!child) break;
      const end = pos + child.nodeSize;

      if (
        end > from &&
        f(child, nodeStart + pos, parent, i) !== false &&
        child.content.size
      ) {
        const start = pos + 1;
        child.content.nodesBetween(
          Math.max(0, from - start),
          Math.min(child.content.size, to - start),
          f,
          nodeStart + start,
          child
        );
      }

      pos = end;
    }
  }

  eq(other: Fragment) {
    if (this.content.length !== other.content.length) return false;

    for (const [i, child] of this.content.entries()) {
      const theirs = other.content[i];

      if (!theirs || !child.eq(theirs)) return false;
    }

    return true;
  }

  textBetween(from: number, to: number) {
    let text = "";
    this.nodesBetween(from, to, (node, pos) => {
      if (isTextNode(node)) {
        text += node.text.slice(Math.max(from, pos) - pos, to - pos);
      }
    });

    return text;
  }

  toString() {
    return this.content.map(String).join(", ");
  }
}

// ---------------------------------------------------------------------------
// Node

export class Node {
  constructor(
    readonly type: NodeName,
    readonly attrs: Attrs,
    readonly content: Fragment,
    readonly marks: readonly Mark[]
  ) {}

  get spec() {
    return NODES[this.type];
  }

  readonly isText: boolean = false;

  get isLeaf() {
    return NODES[this.type].content === null;
  }

  get isInline() {
    return NODES[this.type].inline;
  }

  get isBlock() {
    return !NODES[this.type].inline;
  }

  get isTextblock() {
    return NODES[this.type].textblock;
  }

  get isAtom() {
    return NODES[this.type].atom || this.isLeaf;
  }

  get nodeSize() {
    return this.isLeaf ? 1 : 2 + this.content.size;
  }

  get childCount() {
    return this.content.childCount;
  }

  get firstChild() {
    return this.content.firstChild;
  }

  get lastChild() {
    return this.content.lastChild;
  }

  child(index: number) {
    return this.content.child(index);
  }

  maybeChild(index: number) {
    return this.content.maybeChild(index);
  }

  forEach(f: (node: Node, offset: number, index: number) => void) {
    this.content.forEach(f);
  }

  attr(name: string) {
    return this.attrs[name] ?? null;
  }

  sameMarkup(other: Node) {
    return (
      this.type === other.type &&
      attrsEqual(this.attrs, other.attrs) &&
      Mark.sameSet(this.marks, other.marks)
    );
  }

  hasMarkup(type: NodeName, attrs?: Attrs, marks?: readonly Mark[]) {
    return (
      this.type === type &&
      attrsEqual(this.attrs, attrs ?? DEFAULT_ATTRS[type]) &&
      Mark.sameSet(this.marks, marks ?? Mark.none)
    );
  }

  eq(other: Node) {
    return (
      this === other ||
      (this.sameMarkup(other) && this.content.eq(other.content))
    );
  }

  copy(content: Fragment | null = null) {
    if (content === this.content) return this;

    return new Node(
      this.type,
      this.attrs,
      content ?? Fragment.empty,
      this.marks
    );
  }

  mark(marks: readonly Mark[]) {
    return Mark.sameSet(marks, this.marks)
      ? this
      : new Node(this.type, this.attrs, this.content, marks);
  }

  withAttrs(attrs: Attrs) {
    return new Node(this.type, attrs, this.content, this.marks);
  }

  cut(from: number, to = this.content.size) {
    if (from === 0 && to === this.content.size) return this;

    return this.copy(this.content.cut(from, to));
  }

  slice(from: number, to = this.content.size) {
    if (from === to) return Slice.empty;
    const $from = this.resolve(from);
    const $to = this.resolve(to);
    const depth = $from.sharedDepth(to);
    const start = $from.start(depth);
    const node = $from.node(depth);
    const content = node.content.cut($from.pos - start, $to.pos - start);

    return new Slice(content, $from.depth - depth, $to.depth - depth);
  }

  replace(from: number, to: number, slice: Slice) {
    return replace(this.resolve(from), this.resolve(to), slice);
  }

  nodeAt(pos: number) {
    return nodeAtIn(this, pos);
  }

  nodesBetween(
    from: number,
    to: number,
    f: (
      node: Node,
      pos: number,
      parent: Node | null,
      index: number
    ) => boolean | undefined
  ) {
    this.content.nodesBetween(from, to, f, 0, this);
  }

  descendants(
    f: (
      node: Node,
      pos: number,
      parent: Node | null,
      index: number
    ) => boolean | undefined
  ) {
    this.nodesBetween(0, this.content.size, f);
  }

  textBetween(from: number, to: number) {
    return this.content.textBetween(from, to);
  }

  get textContent() {
    return this.textBetween(0, this.content.size);
  }

  rangeHasMark(from: number, to: number, type: MarkName) {
    let found = false;

    if (to > from) {
      this.nodesBetween(from, to, (node) => {
        if (node.marks.some((mark) => mark.type === type)) found = true;

        return !found;
      });
    }

    return found;
  }

  resolve(pos: number) {
    return ResolvedPos.resolveCached(this, pos);
  }

  /** The content match after the child at `index`. */
  contentMatchAt(index: number) {
    let match: ContentMatch | null = ContentMatch.start(this.type);

    for (let i = 0; i < index && match; i++) {
      match = match.matchType(this.child(i).type);
    }

    return match ?? ContentMatch.start(this.type);
  }

  canReplace(from: number, to: number, replacement: Fragment = Fragment.empty) {
    let match: ContentMatch | null = ContentMatch.start(this.type);

    for (let i = 0; i < from && match; i++) {
      match = match.matchType(this.child(i).type);
    }

    for (let i = 0; i < replacement.childCount && match; i++) {
      match = match.matchType(replacement.child(i).type);
    }

    for (let i = to; i < this.childCount && match; i++) {
      match = match.matchType(this.child(i).type);
    }

    return Boolean(match && match.validEnd);
  }

  toString() {
    const marks = this.marks.length
      ? `[${this.marks.map((m) => m.type).join(",")}]`
      : "";

    return this.content.size
      ? `${this.type}${marks}(${this.content})`
      : `${this.type}${marks}`;
  }
}

/** The node that starts at `pos` inside `root`, or null. */
function nodeAtIn(root: Node, pos: number) {
  let rest = pos;

  for (let node = root; ;) {
    const { index, offset } = node.content.findIndex(rest);
    const child = node.content.maybeChild(index);

    if (!child) return null;

    if (offset === rest || child.isText) return child;
    rest -= offset + 1;
    node = child;
  }
}

/** Whether `node` is text (only TextNode sets `isText`). */
export function isTextNode(node: Node): node is TextNode {
  return node.isText;
}

export class TextNode extends Node {
  constructor(
    readonly text: string,
    marks: readonly Mark[]
  ) {
    super("text", DEFAULT_ATTRS.text, Fragment.empty, marks);

    if (!text) throw new RangeError("Empty text nodes are not allowed");
  }

  override readonly isText = true;

  override get nodeSize() {
    return this.text.length;
  }

  override get textContent() {
    return this.text;
  }

  override textBetween(from: number, to: number) {
    return this.text.slice(from, to);
  }

  override mark(marks: readonly Mark[]) {
    return Mark.sameSet(marks, this.marks)
      ? this
      : new TextNode(this.text, marks);
  }

  withText(text: string) {
    return text === this.text ? this : new TextNode(text, this.marks);
  }

  override cut(from = 0, to = this.text.length) {
    if (from === 0 && to === this.text.length) return this;

    return this.withText(this.text.slice(from, to));
  }

  override eq(other: Node) {
    return (
      this === other ||
      (other instanceof TextNode &&
        other.text === this.text &&
        Mark.sameSet(this.marks, other.marks))
    );
  }

  override toString() {
    const marks = this.marks.length
      ? `[${this.marks.map((m) => m.type).join(",")}]`
      : "";

    return `${marks}${JSON.stringify(this.text)}`;
  }
}

// ---------------------------------------------------------------------------
// Slice

export class Slice {
  constructor(
    readonly content: Fragment,
    readonly openStart: number,
    readonly openEnd: number
  ) {}

  static readonly empty = new Slice(Fragment.empty, 0, 0);

  get size() {
    return this.content.size - this.openStart - this.openEnd;
  }

  eq(other: Slice) {
    return (
      this.content.eq(other.content) &&
      this.openStart === other.openStart &&
      this.openEnd === other.openEnd
    );
  }

  /** Opens the slice as deep as possible through non-isolating first/last children. */
  static maxOpen(fragment: Fragment, openIsolating = true) {
    let openStart = 0;
    let openEnd = 0;

    const opens = (node: Node) =>
      !node.isLeaf && (openIsolating || !node.spec.isolating);

    for (let n = fragment.firstChild; n && opens(n); n = n.firstChild) {
      openStart++;
    }

    for (let n = fragment.lastChild; n && opens(n); n = n.lastChild) {
      openEnd++;
    }

    return new Slice(fragment, openStart, openEnd);
  }

  insertAt(pos: number, fragment: Fragment) {
    const content = insertInto(this.content, pos + this.openStart, fragment);

    return content && new Slice(content, this.openStart, this.openEnd);
  }

  removeBetween(from: number, to: number) {
    return new Slice(
      removeRange(this.content, from + this.openStart, to + this.openStart),
      this.openStart,
      this.openEnd
    );
  }
}

function removeRange(content: Fragment, from: number, to: number): Fragment {
  const { index, offset } = content.findIndex(from);
  const { index: indexTo, offset: offsetTo } = content.findIndex(to);

  if (offset === from || content.child(index).isText) {
    if (offsetTo !== to && !content.child(indexTo).isText) {
      throw new RangeError("Removing non-flat range");
    }

    return content.cut(0, from).append(content.cut(to));
  }

  if (index !== indexTo) throw new RangeError("Removing non-flat range");
  const child = content.child(index);

  return content.replaceChildAt(
    index,
    child.copy(removeRange(child.content, from - offset - 1, to - offset - 1))
  );
}

function insertInto(
  content: Fragment,
  dist: number,
  insert: Fragment
): Fragment | null {
  const { index, offset } = content.findIndex(dist);

  if (offset === dist || content.child(index).isText) {
    return content.cut(0, dist).append(insert).append(content.cut(dist));
  }

  const child = content.child(index);
  const inner = insertInto(child.content, dist - offset - 1, insert);

  return inner && content.replaceChildAt(index, child.copy(inner));
}

// ---------------------------------------------------------------------------
// Resolved positions

export class ResolvedPos {
  readonly depth: number;

  constructor(
    readonly pos: number,
    private readonly path: readonly (Node | number)[],
    readonly parentOffset: number
  ) {
    this.depth = path.length / 3 - 1;
  }

  private static cache = new WeakMap<Node, Map<number, ResolvedPos>>();

  static resolveCached(doc: Node, pos: number) {
    let entry = ResolvedPos.cache.get(doc);

    if (!entry) {
      entry = new Map();
      ResolvedPos.cache.set(doc, entry);
    }

    let found = entry.get(pos);

    if (!found) {
      found = ResolvedPos.resolve(doc, pos);

      if (entry.size > 64) entry.clear();
      entry.set(pos, found);
    }

    return found;
  }

  static resolve(doc: Node, pos: number) {
    if (!(pos >= 0 && pos <= doc.content.size)) {
      throw new RangeError(`Position ${pos} out of range`);
    }

    const path: (Node | number)[] = [];
    let start = 0;
    let parentOffset = pos;

    for (let node: Node = doc; ;) {
      const { index, offset } = node.content.findIndex(parentOffset);
      const rem = parentOffset - offset;
      path.push(node, index, start + offset);

      if (!rem) break;
      node = node.child(index);

      if (node.isText) break;
      parentOffset = rem - 1;
      start += offset + 1;
    }

    return new ResolvedPos(pos, path, parentOffset);
  }

  /** The node in a path slot (each depth's triple starts with it). */
  private pathNode(slot: number) {
    // SAFETY: resolve() builds the path from [node, index, offset] triples,
    // and callers only read a triple's first slot here.
    return this.path[slot] as Node;
  }

  /** The index or offset in a path slot (each depth's second and third). */
  private pathNumber(slot: number) {
    // SAFETY: resolve() builds the path from [node, index, offset] triples,
    // and callers only read a triple's second or third slot here.
    return this.path[slot] as number;
  }

  private resolveDepth(depth?: number | null) {
    if (depth == null) return this.depth;

    if (depth < 0) return this.depth + depth;

    return depth;
  }

  get parent() {
    return this.node(this.depth);
  }

  get doc() {
    return this.node(0);
  }

  node(depth?: number | null) {
    return this.pathNode(this.resolveDepth(depth) * 3);
  }

  index(depth?: number | null) {
    return this.pathNumber(this.resolveDepth(depth) * 3 + 1);
  }

  indexAfter(depth?: number | null) {
    const d = this.resolveDepth(depth);

    return this.index(d) + (d === this.depth && !this.textOffset ? 0 : 1);
  }

  start(depth?: number | null) {
    const d = this.resolveDepth(depth);

    return d === 0 ? 0 : this.pathNumber(d * 3 - 1) + 1;
  }

  end(depth?: number | null) {
    const d = this.resolveDepth(depth);

    return this.start(d) + this.node(d).content.size;
  }

  before(depth?: number | null) {
    const d = this.resolveDepth(depth);

    if (!d) {
      throw new RangeError("There is no position before the top-level node");
    }

    return d === this.depth + 1 ? this.pos : this.pathNumber(d * 3 - 1);
  }

  after(depth?: number | null) {
    const d = this.resolveDepth(depth);

    if (!d) {
      throw new RangeError("There is no position after the top-level node");
    }

    return d === this.depth + 1
      ? this.pos
      : this.pathNumber(d * 3 - 1) + this.pathNode(d * 3).nodeSize;
  }

  get textOffset() {
    return this.pos - this.pathNumber(this.path.length - 1);
  }

  get nodeAfter() {
    const { parent } = this;
    const index = this.index(this.depth);

    if (index === parent.childCount) return null;
    const dOff = this.pos - this.pathNumber(this.path.length - 1);
    const child = parent.child(index);

    return dOff ? child.cut(dOff) : child;
  }

  get nodeBefore() {
    const index = this.index(this.depth);
    const dOff = this.pos - this.pathNumber(this.path.length - 1);

    if (dOff) return this.parent.child(index).cut(0, dOff);

    return index === 0 ? null : this.parent.child(index - 1);
  }

  posAtIndex(index: number, depth?: number | null) {
    const d = this.resolveDepth(depth);
    const node = this.pathNode(d * 3);
    let pos = d === 0 ? 0 : this.pathNumber(d * 3 - 1) + 1;

    for (let i = 0; i < index; i++) pos += node.child(i).nodeSize;

    return pos;
  }

  /**
   * The marks typed text would get here: those of the text before (or after,
   * at the start), minus non-inclusive marks (links) that don't continue.
   */
  marks() {
    const { parent } = this;
    const index = this.index();

    if (parent.content.size === 0) return Mark.none;

    if (this.textOffset) return parent.child(index).marks;
    const before = parent.maybeChild(index - 1);
    const after = parent.maybeChild(index);
    // The text before, else (at the start) the text after.
    const main = before ?? after;
    const other = before ? after : null;

    // A non-empty parent has a child on at least one side.
    if (!main) return Mark.none;
    let { marks } = main;

    // The link mark is not inclusive (spec §5.2): text typed at a link's
    // edge isn't linked unless the link continues on the other side. A set
    // holds one mark per type, so removing one skips nothing.
    for (const mark of main.marks) {
      if (mark.type === "link" && (!other || !mark.isInSet(other.marks))) {
        marks = mark.removeFromSet(marks);
      }
    }

    return marks;
  }

  sharedDepth(pos: number) {
    for (let { depth } = this; depth > 0; depth--) {
      if (this.start(depth) <= pos && this.end(depth) >= pos) return depth;
    }

    return 0;
  }

  /** The range of siblings around this position and `other`, at the deepest shared level. */
  blockRange(other: ResolvedPos = this, pred?: (node: Node) => boolean) {
    // From the earlier position to the later one, whichever order they came in.
    const [$from, $to] = other.pos < this.pos ? [other, this] : [this, other];

    for (
      let d =
        $from.depth -
        ($from.parent.isTextblock || $from.pos === $to.pos ? 1 : 0);
      d >= 0;
      d--
    ) {
      if ($to.pos <= $from.end(d) && (!pred || pred($from.node(d)))) {
        return new NodeRange($from, $to, d);
      }
    }

    return null;
  }

  sameParent(other: ResolvedPos) {
    return this.pos - this.parentOffset === other.pos - other.parentOffset;
  }

  max(other: ResolvedPos) {
    return other.pos > this.pos ? other : this;
  }

  min(other: ResolvedPos) {
    return other.pos < this.pos ? other : this;
  }
}

export class NodeRange {
  constructor(
    readonly $from: ResolvedPos,
    readonly $to: ResolvedPos,
    readonly depth: number
  ) {}

  get start() {
    return this.$from.before(this.depth + 1);
  }

  get end() {
    return this.$to.after(this.depth + 1);
  }

  get parent() {
    return this.$from.node(this.depth);
  }

  get startIndex() {
    return this.$from.index(this.depth);
  }

  get endIndex() {
    return this.$to.indexAfter(this.depth);
  }
}

// ---------------------------------------------------------------------------
// Structural replace (prosemirror-model replace.ts)

export class ReplaceError extends Error {}

function replace($from: ResolvedPos, $to: ResolvedPos, slice: Slice) {
  if (slice.openStart > $from.depth) {
    throw new ReplaceError("Inserted content deeper than insertion position");
  }

  if ($from.depth - slice.openStart !== $to.depth - slice.openEnd) {
    throw new ReplaceError("Inconsistent open depths");
  }

  return replaceOuter($from, $to, slice, 0);
}

function replaceOuter(
  $from: ResolvedPos,
  $to: ResolvedPos,
  slice: Slice,
  depth: number
): Node {
  const index = $from.index(depth);
  const node = $from.node(depth);

  if (index === $to.index(depth) && depth < $from.depth - slice.openStart) {
    const inner = replaceOuter($from, $to, slice, depth + 1);

    return node.copy(node.content.replaceChildAt(index, inner));
  } else if (!slice.content.size) {
    return close(node, replaceTwoWay($from, $to, depth));
  } else if (
    !slice.openStart &&
    !slice.openEnd &&
    $from.depth === depth &&
    $to.depth === depth
  ) {
    const { parent } = $from;
    const { content } = parent;

    return close(
      parent,
      content
        .cut(0, $from.parentOffset)
        .append(slice.content)
        .append(content.cut($to.parentOffset))
    );
  }

  const { start, end } = prepareSliceForReplace(slice, $from);

  return close(node, replaceThreeWay($from, start, end, $to, depth));
}

/** Two node types can be joined when their content allows a common child type. */
export function compatibleContent(a: NodeName, b: NodeName) {
  if (a === b) return true;
  const first = new Set(ContentMatch.start(a).next.map((edge) => edge.type));

  return ContentMatch.start(b).next.some((edge) => first.has(edge.type));
}

function checkJoin(main: Node, sub: Node) {
  if (!compatibleContent(sub.type, main.type)) {
    throw new ReplaceError(`Cannot join ${sub.type} onto ${main.type}`);
  }
}

function joinable($before: ResolvedPos, $after: ResolvedPos, depth: number) {
  const node = $before.node(depth);
  checkJoin(node, $after.node(depth));

  return node;
}

function addNode(child: Node, target: Node[]) {
  const previous = target.at(-1);

  if (
    previous &&
    isTextNode(child) &&
    isTextNode(previous) &&
    child.sameMarkup(previous)
  ) {
    target[target.length - 1] = previous.withText(previous.text + child.text);
  } else {
    target.push(child);
  }
}

function addRange(
  $start: ResolvedPos | null,
  $end: ResolvedPos | null,
  depth: number,
  target: Node[]
) {
  const $edge = $end ?? $start;

  if (!$edge) throw new Error("addRange needs a start or an end position");
  const node = $edge.node(depth);
  let startIndex = 0;
  const endIndex = $end ? $end.index(depth) : node.childCount;

  if ($start) {
    startIndex = $start.index(depth);

    if ($start.depth > depth) {
      startIndex++;
    } else if ($start.textOffset) {
      // Inside a text node, so there is a node after.
      const after = $start.nodeAfter;

      if (after) addNode(after, target);
      startIndex++;
    }
  }

  for (let i = startIndex; i < endIndex; i++) addNode(node.child(i), target);

  // Inside a text node, so there is a node before.
  const before =
    $end && $end.depth === depth && $end.textOffset ? $end.nodeBefore : null;

  if (before) addNode(before, target);
}

function close(node: Node, content: Fragment) {
  return node.copy(content);
}

function replaceThreeWay(
  $from: ResolvedPos,
  $start: ResolvedPos,
  $end: ResolvedPos,
  $to: ResolvedPos,
  depth: number
) {
  const openStart = $from.depth > depth && joinable($from, $start, depth + 1);
  const openEnd = $to.depth > depth && joinable($end, $to, depth + 1);
  const content: Node[] = [];
  addRange(null, $from, depth, content);

  if (openStart && openEnd && $start.index(depth) === $end.index(depth)) {
    checkJoin(openStart, openEnd);
    addNode(
      close(openStart, replaceThreeWay($from, $start, $end, $to, depth + 1)),
      content
    );
  } else {
    if (openStart) {
      addNode(
        close(openStart, replaceTwoWay($from, $start, depth + 1)),
        content
      );
    }

    addRange($start, $end, depth, content);

    if (openEnd) {
      addNode(close(openEnd, replaceTwoWay($end, $to, depth + 1)), content);
    }
  }

  addRange($to, null, depth, content);

  return Fragment.from(content);
}

function replaceTwoWay($from: ResolvedPos, $to: ResolvedPos, depth: number) {
  const content: Node[] = [];
  addRange(null, $from, depth, content);

  if ($from.depth > depth) {
    const type = joinable($from, $to, depth + 1);
    addNode(close(type, replaceTwoWay($from, $to, depth + 1)), content);
  }

  addRange($to, null, depth, content);

  return Fragment.from(content);
}

function prepareSliceForReplace(slice: Slice, $along: ResolvedPos) {
  const extra = $along.depth - slice.openStart;
  const parent = $along.node(extra);
  let node = parent.copy(slice.content);

  for (let i = extra - 1; i >= 0; i--) {
    node = $along.node(i).copy(Fragment.from(node));
  }

  return {
    start: ResolvedPos.resolve(node, slice.openStart + extra),
    end: ResolvedPos.resolve(node, node.content.size - slice.openEnd - extra),
  };
}

// ---------------------------------------------------------------------------
// Constructors

export function createNode(
  type: NodeName,
  attrs: Partial<Record<string, AttrValue>> | null = null,
  content?: Fragment | Node | readonly Node[] | null,
  marks?: readonly Mark[]
) {
  const merged = { ...DEFAULT_ATTRS[type] };

  if (attrs) {
    for (const key of Object.keys(merged)) {
      const value = attrs[key];

      if (value !== undefined) merged[key] = value;
    }
  }

  return new Node(
    type,
    merged,
    Fragment.from(content ?? null),
    Mark.setFrom(marks)
  );
}

export function createText(text: string, marks?: readonly Mark[] | null) {
  return new TextNode(text, Mark.setFrom(marks));
}

/** A node of `type` with the minimum valid content (empty paragraphs filled in). */
export function createAndFill(
  type: NodeName,
  attrs: Partial<Record<string, AttrValue>> | null = null,
  content: readonly Node[] = []
): Node | null {
  const spec = NODES[type];

  if (spec.content === null) return createNode(type, attrs);
  const start = ContentMatch.start(type);

  const before = start.fillBefore(
    content.map((n) => n.type),
    false
  );

  if (!before) return null;
  const filledBefore = before.map((t) => filled(createAndFill(t), t));
  const match = start.matchTypes([...before, ...content.map((n) => n.type)]);
  const after = match?.fillBefore([], true);

  if (!after) return null;

  return createNode(type, attrs, [
    ...filledBefore,
    ...content,
    ...after.map((t) => filled(createAndFill(t), t)),
  ]);
}

/** A filled node of a type `fillBefore` asked for, which always has a minimum fill. */
function filled(node: Node | null, type: NodeName) {
  if (!node) throw new Error(`A ${type} has no valid minimum content`);

  return node;
}
