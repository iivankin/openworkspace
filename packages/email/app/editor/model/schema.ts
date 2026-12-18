/**
 * The composer's schema: the node and mark types Tiptap was configured with
 * (StarterKit minus code, headings, rules and strike; TableKit; the two app
 * atoms). See .effect-ui-notes/editor-spec.md §1.2.
 *
 * Content expressions are small enough to spell out as sequences of
 * `{ types, min, max }` items; `ContentMatch` walks them the way
 * ProseMirror's content automaton does, which the HTML parser needs to place
 * loose content (wrap text in a paragraph, a stray `li` in a list).
 */

export type NodeName =
  | "doc"
  | "paragraph"
  | "blockquote"
  | "bulletList"
  | "orderedList"
  | "listItem"
  | "table"
  | "tableRow"
  | "tableCell"
  | "tableHeader"
  | "text"
  | "hardBreak"
  | "composerAsset"
  | "storedImage";

export type MarkName = "link" | "bold" | "italic" | "underline";

/** Mark order, outermost first: link has priority 1000 in Tiptap. */
export const MARK_RANK: Record<MarkName, number> = {
  link: 0,
  bold: 1,
  italic: 2,
  underline: 3,
};

type ContentItem = {
  readonly types: readonly NodeName[];
  readonly min: 0 | 1;
  readonly max: 1 | number;
};

export type NodeSpec = {
  readonly name: NodeName;
  readonly group: "block" | "inline" | null;
  /** Leaf nodes (text, hard break, atoms) have no content. */
  readonly content: readonly ContentItem[] | null;
  readonly inline: boolean;
  readonly atom: boolean;
  /** Content is inline (paragraph). */
  readonly textblock: boolean;
  readonly defining: boolean;
  readonly isolating: boolean;
};

// Block group order decides what loose content is wrapped in (paragraph
// first, bulletList before orderedList), as Tiptap's extension order did.
const BLOCK: readonly NodeName[] = [
  "paragraph",
  "blockquote",
  "bulletList",
  "orderedList",
  "table",
];

const INLINE: readonly NodeName[] = [
  "text",
  "hardBreak",
  "composerAsset",
  "storedImage",
];

const INF = Number.POSITIVE_INFINITY;

const spec = (
  name: NodeName,
  group: NodeSpec["group"],
  content: readonly ContentItem[] | null,
  flags: Partial<
    Pick<NodeSpec, "atom" | "textblock" | "defining" | "isolating">
  > = {}
) => ({
  name,
  group,
  content,
  inline: group === "inline",
  atom: flags.atom ?? false,
  textblock: flags.textblock ?? false,
  defining: flags.defining ?? false,
  isolating: flags.isolating ?? false,
});

export const NODES: Record<NodeName, NodeSpec> = {
  doc: spec("doc", null, [{ types: BLOCK, min: 1, max: INF }]),
  paragraph: spec("paragraph", "block", [{ types: INLINE, min: 0, max: INF }], {
    textblock: true,
  }),
  blockquote: spec(
    "blockquote",
    "block",
    [{ types: BLOCK, min: 1, max: INF }],
    { defining: true }
  ),
  bulletList: spec("bulletList", "block", [
    { types: ["listItem"], min: 1, max: INF },
  ]),
  orderedList: spec("orderedList", "block", [
    { types: ["listItem"], min: 1, max: INF },
  ]),
  listItem: spec(
    "listItem",
    null,
    [
      { types: ["paragraph"], min: 1, max: 1 },
      { types: BLOCK, min: 0, max: INF },
    ],
    { defining: true }
  ),
  table: spec("table", "block", [{ types: ["tableRow"], min: 1, max: INF }], {
    isolating: true,
  }),
  tableRow: spec("tableRow", null, [
    { types: ["tableCell", "tableHeader"], min: 0, max: INF },
  ]),
  tableCell: spec("tableCell", null, [{ types: BLOCK, min: 1, max: INF }], {
    isolating: true,
  }),
  tableHeader: spec("tableHeader", null, [{ types: BLOCK, min: 1, max: INF }], {
    isolating: true,
  }),
  text: spec("text", "inline", null),
  hardBreak: spec("hardBreak", "inline", null),
  composerAsset: spec("composerAsset", "inline", null, { atom: true }),
  storedImage: spec("storedImage", "inline", null, { atom: true }),
};

export const isBlockName = (name: NodeName) => NODES[name].group === "block";

export const isListName = (name: NodeName) =>
  name === "bulletList" || name === "orderedList";

export const isCellName = (name: NodeName) =>
  name === "tableCell" || name === "tableHeader";

/** Default attributes per node type (every attribute the type has). */
export const DEFAULT_ATTRS: Record<
  NodeName,
  Readonly<Record<string, AttrValue>>
> = {
  doc: {},
  paragraph: {},
  blockquote: {},
  bulletList: {},
  orderedList: { start: 1, type: null },
  listItem: {},
  table: {},
  tableRow: {},
  tableCell: { colspan: 1, rowspan: 1, colwidth: null, align: null },
  tableHeader: { colspan: 1, rowspan: 1, colwidth: null, align: null },
  text: {},
  hardBreak: {},
  composerAsset: { assetId: "", intent: "attachment" },
  storedImage: { ownerId: "", contentId: "", src: "", alt: "" },
};

export type AttrValue = string | number | null | readonly number[];

export type Attrs = Readonly<Record<string, AttrValue>>;

// ---------------------------------------------------------------------------
// Content matching

/** Where `start` ends up after matching `types` in order, or null if one doesn't fit. */
function matchTypesFrom(start: ContentMatch, types: readonly NodeName[]) {
  let match: ContentMatch | null = start;

  for (const type of types) {
    match = match.matchType(type);

    if (!match) return null;
  }

  return match;
}

/**
 * A state in a node type's content expression: which item we are at and
 * how many nodes it has taken (capped, since only "reached min" and
 * "reached max" matter).
 */
export class ContentMatch {
  private constructor(
    readonly owner: NodeName,
    private readonly item: number,
    private readonly count: number
  ) {}

  static start(owner: NodeName) {
    return new ContentMatch(owner, 0, 0);
  }

  private get items() {
    return NODES[this.owner].content ?? [];
  }

  /** The state after a node of `type`, or null if it isn't allowed here. */
  matchType(type: NodeName) {
    const { items } = this;
    let { item } = this;
    let { count } = this;

    while (item < items.length) {
      const current = items[item];

      if (!current) break;

      if (count < current.max && current.types.includes(type)) {
        return new ContentMatch(this.owner, item, Math.min(count + 1, 2));
      }

      if (count < current.min) return null;
      item++;
      count = 0;
    }

    return null;
  }

  matchTypes(types: readonly NodeName[]) {
    return matchTypesFrom(this, types);
  }

  get validEnd() {
    const { items } = this;
    const current = items[this.item];

    // Past the last item: nothing more is required.
    if (!current) return true;

    if (this.count < current.min) return false;

    return !items.slice(this.item + 1).some((rest) => rest.min > 0);
  }

  /** The node types allowed next, in schema order, with the state after each. */
  get next() {
    const result: { type: NodeName; next: ContentMatch }[] = [];
    const seen = new Set<NodeName>();
    const { items } = this;
    let { item } = this;
    let { count } = this;

    while (item < items.length) {
      const current = items[item];

      if (!current) break;

      if (count < current.max) {
        for (const type of current.types) {
          if (seen.has(type)) continue;
          seen.add(type);
          result.push({
            type,
            next: new ContentMatch(this.owner, item, Math.min(count + 1, 2)),
          });
        }
      }

      if (count < current.min) break;
      item++;
      count = 0;
    }

    return result;
  }

  get key() {
    return `${this.owner}:${this.item}:${this.count}`;
  }

  /** The first type a filler can create here (paragraph for blocks). */
  get defaultType() {
    for (const { type } of this.next) {
      if (type !== "text" && NODES[type].group !== "inline") return type;
    }

    return null;
  }

  /**
   * The wrapper types that make a node of `target` fit here (`[]` if it
   * fits as is, null if nothing does). Breadth-first like ProseMirror's.
   */
  findWrapping(target: NodeName) {
    type Step = {
      match: ContentMatch;
      type: NodeName | null;
      via: Step | null;
    };

    const seen = new Set<NodeName>();
    const active: Step[] = [{ match: this, type: null, via: null }];

    for (let current = active.shift(); current; current = active.shift()) {
      if (current.match.matchType(target)) {
        const result: NodeName[] = [];

        for (
          let step: Step | null = current;
          step && step.type;
          step = step.via
        ) {
          result.push(step.type);
        }

        return result.reverse();
      }

      for (const { type, next } of current.match.next) {
        if (
          (NODES[type].content?.length ?? 0) > 0 &&
          !seen.has(type) &&
          (!current.type || next.validEnd)
        ) {
          active.push({ match: ContentMatch.start(type), type, via: current });
          seen.add(type);
        }
      }
    }

    return null;
  }

  /**
   * The node types to insert before `after` so that it matches (and, with
   * `toEnd`, so that the content is complete). Null if impossible.
   */
  fillBefore(after: readonly NodeName[], toEnd: boolean) {
    const seen = new Set<string>();

    const search = (
      match: ContentMatch,
      types: readonly NodeName[]
    ): readonly NodeName[] | null => {
      const finished = match.matchTypes(after);

      if (finished && (!toEnd || finished.validEnd)) return types;

      for (const { type, next } of match.next) {
        if (
          type === "text" ||
          NODES[type].group === "inline" ||
          seen.has(next.key)
        ) {
          continue;
        }

        seen.add(next.key);
        const found = search(next, [...types, type]);

        if (found) return found;
      }

      return null;
    };

    return search(this, []);
  }
}
