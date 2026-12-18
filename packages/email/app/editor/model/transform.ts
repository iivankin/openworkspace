/**
 * Steps, position maps and the Transform that applies them
 * (prosemirror-transform, cut down). Every document change is a list of
 * steps; each step has a StepMap so selections, asset bookmarks and drop
 * targets can be mapped through the change.
 */
import type { NodeRange } from "./node.ts";
import {
  Fragment,
  Mark,
  Node,
  ReplaceError,
  Slice,
  createNode,
  compatibleContent,
} from "./node.ts";
import type { Attrs, NodeName, ContentMatch } from "./schema.ts";

// ---------------------------------------------------------------------------
// Maps

export type Mappable = {
  map(pos: number, assoc?: number): number;
  mapResult(pos: number, assoc?: number): MapResult;
};

export class MapResult {
  constructor(
    readonly pos: number,
    /** The position's surroundings were deleted. */
    readonly deleted: boolean
  ) {}
}

/** Replaced ranges as triples `[start, oldSize, newSize]`, in document order. */
export class StepMap implements Mappable {
  constructor(readonly ranges: readonly number[]) {}

  static readonly empty = new StepMap([]);

  mapResult(pos: number, assoc = 1) {
    let diff = 0;

    for (let i = 0; i < this.ranges.length; i += 3) {
      // `ranges` holds whole triples, so i + 1 and i + 2 are in range too.
      const start = this.ranges[i] ?? 0;

      if (start > pos) break;
      const oldSize = this.ranges[i + 1] ?? 0;
      const newSize = this.ranges[i + 2] ?? 0;
      const end = start + oldSize;

      if (pos <= end) {
        const side = oldSize
          ? pos === start
            ? -1
            : pos === end
              ? 1
              : assoc
          : assoc;

        const result = start + diff + (side < 0 ? 0 : newSize);

        return new MapResult(result, pos > start && pos < end);
      }

      diff += newSize - oldSize;
    }

    return new MapResult(pos + diff, false);
  }

  map(pos: number, assoc = 1) {
    return this.mapResult(pos, assoc).pos;
  }

  /** Calls `f` with each changed range in old and new coordinates. */
  forEach(
    f: (
      oldStart: number,
      oldEnd: number,
      newStart: number,
      newEnd: number
    ) => void
  ) {
    let diff = 0;

    for (let i = 0; i < this.ranges.length; i += 3) {
      // `ranges` holds whole triples, so i + 1 and i + 2 are in range too.
      const start = this.ranges[i] ?? 0;
      const oldSize = this.ranges[i + 1] ?? 0;
      const newSize = this.ranges[i + 2] ?? 0;
      f(start, start + oldSize, start + diff, start + diff + newSize);
      diff += newSize - oldSize;
    }
  }
}

export class Mapping implements Mappable {
  constructor(readonly maps: StepMap[] = []) {}

  appendMap(map: StepMap) {
    this.maps.push(map);
  }

  mapResult(pos: number, assoc = 1) {
    let deleted = false;
    let mapped = pos;

    for (const map of this.maps) {
      const result = map.mapResult(mapped, assoc);

      if (result.deleted) deleted = true;
      mapped = result.pos;
    }

    return new MapResult(mapped, deleted);
  }

  map(pos: number, assoc = 1) {
    let mapped = pos;

    for (const map of this.maps) mapped = map.map(mapped, assoc);

    return mapped;
  }
}

// ---------------------------------------------------------------------------
// Steps

export type StepResult = { readonly doc: Node } | { readonly failed: string };

export abstract class Step {
  abstract apply(doc: Node): StepResult;
  abstract getMap(): StepMap;
}

function fromReplace(doc: Node, from: number, to: number, slice: Slice) {
  try {
    return { doc: doc.replace(from, to, slice) };
  } catch (error) {
    if (error instanceof ReplaceError || error instanceof RangeError) {
      return { failed: error.message };
    }

    throw error;
  }
}

export class ReplaceStep extends Step {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly slice: Slice
  ) {
    super();
  }

  apply(doc: Node) {
    return fromReplace(doc, this.from, this.to, this.slice);
  }

  getMap() {
    return new StepMap([this.from, this.to - this.from, this.slice.size]);
  }
}

/**
 * Replaces `from..to` with a slice into which the content of
 * `gapFrom..gapTo` is put at `insert`: wrapping and lifting without
 * replacing (and so without un-mapping) the wrapped content.
 */
export class ReplaceAroundStep extends Step {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly gapFrom: number,
    readonly gapTo: number,
    readonly slice: Slice,
    readonly insert: number
  ) {
    super();
  }

  apply(doc: Node) {
    const gap = doc.slice(this.gapFrom, this.gapTo);

    if (gap.openStart || gap.openEnd) {
      return { failed: "Gap is not a flat range" };
    }

    const inserted = this.slice.insertAt(this.insert, gap.content);

    if (!inserted) return { failed: "Content does not fit in gap" };

    return fromReplace(doc, this.from, this.to, inserted);
  }

  getMap() {
    return new StepMap([
      this.from,
      this.gapFrom - this.from,
      this.insert,
      this.gapTo,
      this.to - this.gapTo,
      this.slice.size - this.insert,
    ]);
  }
}

/** Replaces `from..to` with content of the same size: marks or attributes. Positions don't move. */
export class ReplaceInPlaceStep extends Step {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly slice: Slice
  ) {
    super();
  }

  apply(doc: Node) {
    return fromReplace(doc, this.from, this.to, this.slice);
  }

  getMap() {
    return StepMap.empty;
  }
}

function mapFragment(
  fragment: Fragment,
  f: (child: Node, parent: Node | null) => Node,
  parent: Node | null
): Fragment {
  const mapped: Node[] = [];
  fragment.forEach((child) => {
    let next = child;

    if (child.content.size) {
      next = child.copy(mapFragment(child.content, f, child));
    }

    if (child.isInline) next = f(next, parent);
    mapped.push(next);
  });

  return Fragment.from(mapped);
}

// ---------------------------------------------------------------------------
// Transform

export class Transform {
  readonly steps: Step[] = [];
  readonly docs: Node[] = [];
  readonly mapping = new Mapping();

  constructor(public doc: Node) {}

  get before() {
    return this.docs[0] ?? this.doc;
  }

  get docChanged() {
    return this.steps.length > 0;
  }

  step(step: Step) {
    const result = step.apply(this.doc);

    if ("failed" in result) {
      throw new RangeError(`Step failed: ${result.failed}`);
    }

    this.docs.push(this.doc);
    this.steps.push(step);
    this.mapping.appendMap(step.getMap());
    this.doc = result.doc;

    return this;
  }

  maybeStep(step: Step) {
    if ("failed" in step.apply(this.doc)) return false;
    this.step(step);

    return true;
  }

  replace(from: number, to = from, slice: Slice = Slice.empty) {
    if (from === to && !slice.size) return this;

    return this.step(new ReplaceStep(from, to, slice));
  }

  replaceWith(
    from: number,
    to: number,
    content: Fragment | Node | readonly Node[]
  ) {
    return this.replace(from, to, new Slice(Fragment.from(content), 0, 0));
  }

  delete(from: number, to: number) {
    return this.replace(from, to, Slice.empty);
  }

  insert(pos: number, content: Fragment | Node | readonly Node[]) {
    return this.replaceWith(pos, pos, content);
  }

  /** Maps each inline node in `from..to` (marks), keeping positions. */
  private mapInline(
    from: number,
    to: number,
    f: (node: Node, parent: Node | null) => Node
  ) {
    if (from >= to) return this;
    const slice = this.doc.slice(from, to);
    const content = mapFragment(slice.content, f, null);

    if (content.eq(slice.content)) return this;

    return this.step(
      new ReplaceInPlaceStep(
        from,
        to,
        new Slice(content, slice.openStart, slice.openEnd)
      )
    );
  }

  addMark(from: number, to: number, mark: Mark) {
    return this.mapInline(from, to, (node) =>
      node.mark(mark.addToSet(node.marks))
    );
  }

  /** Removes every mark (null) or one mark type from the inline content in range. */
  removeMark(from: number, to: number, mark: Mark | null = null) {
    return this.mapInline(from, to, (node) =>
      node.mark(
        mark === null ? Mark.none : Mark.removeType(node.marks, mark.type)
      )
    );
  }

  setNodeAttrs(pos: number, attrs: Attrs) {
    const node = this.doc.nodeAt(pos);

    if (!node) throw new RangeError(`No node at ${pos}`);
    const replacement = node.withAttrs(attrs);

    return this.step(
      new ReplaceInPlaceStep(
        pos,
        pos + node.nodeSize,
        new Slice(Fragment.from(replacement), 0, 0)
      )
    );
  }

  setNodeType(pos: number, type: NodeName, attrs: Attrs) {
    const node = this.doc.nodeAt(pos);

    if (!node) throw new RangeError(`No node at ${pos}`);
    // Same size: the content is kept, only the wrapper changes.
    const replacement = new Node(type, attrs, node.content, node.marks);

    return this.step(
      new ReplaceInPlaceStep(
        pos,
        pos + node.nodeSize,
        new Slice(Fragment.from(replacement), 0, 0)
      )
    );
  }

  /** Wraps the sibling range in nested wrapper nodes (outermost first). */
  wrap(
    range: NodeRange,
    wrappers: readonly { type: NodeName; attrs?: Attrs }[]
  ) {
    let content = Fragment.empty;

    for (const wrapper of [...wrappers].reverse()) {
      content = Fragment.from(
        createNode(wrapper.type, wrapper.attrs ?? null, content)
      );
    }

    const { start, end } = range;

    return this.step(
      new ReplaceAroundStep(
        start,
        end,
        start,
        end,
        new Slice(content, 0, 0),
        wrappers.length
      )
    );
  }

  /**
   * Lifts the sibling range out of its parent to `target` depth, splitting
   * the parent (and ancestors up to the target) around it.
   */
  lift(range: NodeRange, target: number) {
    const { $from, $to, depth } = range;
    const gapStart = $from.before(depth + 1);
    const gapEnd = $to.after(depth + 1);
    let start = gapStart;
    let end = gapEnd;
    let before = Fragment.empty;
    let openStart = 0;

    for (let d = depth, splitting = false; d > target; d--) {
      if (splitting || $from.index(d) > 0) {
        splitting = true;
        before = Fragment.from($from.node(d).copy(before));
        openStart++;
      } else {
        start--;
      }
    }

    let after = Fragment.empty;
    let openEnd = 0;

    for (let d = depth, splitting = false; d > target; d--) {
      if (splitting || $to.after(d + 1) < $to.end(d)) {
        splitting = true;
        after = Fragment.from($to.node(d).copy(after));
        openEnd++;
      } else {
        end++;
      }
    }

    return this.step(
      new ReplaceAroundStep(
        start,
        end,
        gapStart,
        gapEnd,
        new Slice(before.append(after), openStart, openEnd),
        before.size - openStart
      )
    );
  }

  /** Splits the node at `pos`, `depth` levels deep, optionally retyping the new nodes. */
  split(
    pos: number,
    depth = 1,
    typesAfter?: readonly ({ type: NodeName; attrs?: Attrs } | null)[]
  ) {
    const $pos = this.doc.resolve(pos);
    let before = Fragment.empty;
    let after = Fragment.empty;

    for (
      let d = $pos.depth, e = $pos.depth - depth, i = depth - 1;
      d > e;
      d--, i--
    ) {
      before = Fragment.from($pos.node(d).copy(before));
      const typeAfter = typesAfter?.[i];
      after = Fragment.from(
        typeAfter
          ? createNode(typeAfter.type, typeAfter.attrs ?? null, after)
          : $pos.node(d).copy(after)
      );
    }

    return this.step(
      new ReplaceStep(pos, pos, new Slice(before.append(after), depth, depth))
    );
  }

  /** Joins the blocks around `pos`, `depth` levels deep. */
  join(pos: number, depth = 1) {
    return this.step(new ReplaceStep(pos - depth, pos + depth, Slice.empty));
  }
}

/** Whether the nodes around `pos` can be joined. */
export function canJoin(doc: Node, pos: number) {
  const $pos = doc.resolve(pos);
  const index = $pos.index();
  const { parent } = $pos;
  const a = parent.maybeChild(index - 1);
  const b = parent.maybeChild(index);

  if (!a || !b || a.isLeaf || b.isLeaf || a.isText || b.isText) return false;

  if (!compatibleContent(a.type, b.type)) return false;
  let match: ContentMatch | null = a.contentMatchAt(a.childCount);

  for (let i = 0; i < b.childCount && match; i++) {
    match = match.matchType(b.child(i).type);
  }

  return Boolean(match && match.validEnd);
}

/** Whether `pos` can be split `depth` levels deep. */
export function canSplit(doc: Node, pos: number, depth = 1) {
  const $pos = doc.resolve(pos);
  const base = $pos.depth - depth;

  if (base < 0) return false;

  for (let d = $pos.depth; d > base; d--) {
    const node = $pos.node(d);

    if (node.spec.isolating || node.type === "doc") return false;
  }

  return true;
}
