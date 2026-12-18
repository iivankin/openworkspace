/**
 * DOM → document, following ProseMirror's DOMParser (prosemirror-model
 * from_dom.ts, MIT) for the composer's schema, so stored HTML loads exactly
 * as Tiptap loaded it (golden fixtures). The walk is an allowlist: only the
 * tags and styles below become nodes and marks; everything else contributes
 * its text at most. Nothing is ever put into a live document.
 */
import type { Node } from "../model/node.ts";
import {
  Fragment,
  Mark,
  TextNode,
  createAndFill,
  createNode,
  createText,
} from "../model/node.ts";
import { ContentMatch, NODES } from "../model/schema.ts";
import type { AttrValue, NodeName } from "../model/schema.ts";
import { isAllowedHref } from "./links.ts";

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "canvas",
  "dd",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "noscript",
  "ol",
  "output",
  "p",
  "pre",
  "section",
  "table",
  "tfoot",
  "ul",
]);

const IGNORE_TAGS = new Set([
  "head",
  "noscript",
  "object",
  "script",
  "style",
  "title",
  "template",
  "iframe",
  "svg",
  "math",
  "select",
  "textarea",
  "input",
  "button",
]);

const LIST_TAGS = new Set(["ol", "ul"]);

const INLINE_PARENTS =
  /^(a|abbr|acronym|b|cite|code|del|em|i|ins|kbd|label|output|q|ruby|s|samp|span|strong|sub|sup|time|u|tt|var)$/iu;

const OPT_PRESERVE_WS = 1;
const OPT_PRESERVE_WS_FULL = 2;

export type ParseOptions = {
  /** Clipboard rules: a block's trailing `<br>` is ignored, as prosemirror-view does. */
  readonly paste?: boolean;
  /** Allowed `data-src` prefixes for stored images (others load without a display URL). */
  readonly storedImageSrc?: (src: string) => boolean;
  /** Keep every space and newline (reading back the editor's own DOM, which is `white-space: break-spaces`). */
  readonly preserveWhitespace?: boolean;
};

type TagRule =
  | {
      readonly kind: "node";
      readonly type: NodeName;
      readonly attrs: Record<string, AttrValue> | null;
      readonly leaf: boolean;
      readonly fill?: boolean;
    }
  | { readonly kind: "mark"; readonly mark: Mark }
  | { readonly kind: "ignore" };

function styleOf(dom: Element) {
  // SAFETY: HTML and SVG elements have a `style`; on other elements, and
  // without a CSSOM, it reads as undefined, which the check below handles.
  const style = (dom as HTMLElement).style as CSSStyleDeclaration | undefined;

  return style?.getPropertyValue ? style : null;
}

function styleValue(dom: Element, prop: string) {
  const style = styleOf(dom);

  if (style) return style.getPropertyValue(prop).trim();
  // No CSSOM: read the attribute as ProseMirror's older parser did.
  const attr = dom.getAttribute("style") ?? "";
  const re = /\s*([\w-]+)\s*:\s*([^;]+)/gu;
  let found = "";

  for (let m = re.exec(attr); m; m = re.exec(attr)) {
    const [, name, value] = m;

    if (name?.toLowerCase() === prop && value) found = value.trim();
  }

  return found;
}

function hasStyle(dom: Element) {
  const style = styleOf(dom);

  return style ? style.length > 0 : Boolean(dom.getAttribute("style"));
}

const toNumber = (value: string | null, fallback: number) => {
  if (value === null || !/^[+-]?(?:\d*\.)?\d+$/u.test(value)) return fallback;

  return Number(value);
};

function listStyleType(style: string | null) {
  const value = style?.match(/list-style-type\s*:\s*([^;]+)/iu)?.[1];

  if (!value) return null;

  switch (value.trim().toLowerCase()) {
    case "upper-roman": {
      return "I";
    }

    case "lower-roman": {
      return "i";
    }

    case "upper-alpha":
    case "upper-latin": {
      return "A";
    }

    case "lower-alpha":
    case "lower-latin": {
      return "a";
    }

    default: {
      return null;
    }
  }
}

/** What `parseInt(value, 10)` reads: the leading decimal integer after whitespace, or NaN. */
function leadingInteger(value: string) {
  const digits = /^\s*([+-]?\d+)/u.exec(value)?.[1];

  return digits === undefined ? Number.NaN : Number(digits);
}

function orderedListAttrs(dom: Element) {
  const start = dom.hasAttribute("start")
    ? leadingInteger(dom.getAttribute("start") ?? "")
    : 1;

  let type: string | null = dom.getAttribute("type") || null;

  if (!type) type = listStyleType(dom.getAttribute("style"));

  if (!type) {
    const firstLi = dom.querySelector("li");

    if (firstLi) type = listStyleType(firstLi.getAttribute("style"));
  }

  return { start: Number.isNaN(start) ? 1 : start, type };
}

function cellAttrs(dom: Element) {
  const colwidthAttr = dom.getAttribute("colwidth");
  let colwidth: readonly number[] | null = null;

  if (colwidthAttr) {
    colwidth = colwidthAttr.split(",").map((w) => leadingInteger(w));
  } else {
    const row = dom.parentElement;
    const table = dom.closest("table");

    if (row && table) {
      const index = Array.from(row.children).indexOf(dom);

      const cols = table.querySelectorAll("colgroup > col");
      const width = cols[index]?.getAttribute("width");

      if (width) colwidth = [leadingInteger(width)];
    }
  }

  const align = (
    styleValue(dom, "text-align") ||
    (dom.getAttribute("align") ?? "")
  )
    .trim()
    .toLowerCase();

  return {
    colspan: toNumber(dom.getAttribute("colspan"), 1),
    rowspan: toNumber(dom.getAttribute("rowspan"), 1),
    colwidth:
      colwidth && colwidth.every((w) => Number.isFinite(w)) ? colwidth : null,
    align:
      align === "left" || align === "right" || align === "center"
        ? align
        : null,
  };
}

function isEmptyCell(dom: Element) {
  return (
    dom.children.length === 0 &&
    (dom.textContent ?? "").replaceAll(/[ \t\r\n\f]+/gu, "") === ""
  );
}

function matchTag(dom: Element, options: ParseOptions) {
  const name = dom.nodeName.toLowerCase();

  switch (name) {
    case "p": {
      return { kind: "node", type: "paragraph", attrs: null, leaf: false };
    }

    case "br": {
      if (
        options.paste &&
        !dom.nextSibling &&
        dom.parentNode &&
        !INLINE_PARENTS.test(dom.parentNode.nodeName)
      ) {
        return { kind: "ignore" };
      }

      if (dom.classList.contains("Apple-interchange-newline")) {
        return { kind: "ignore" };
      }

      return { kind: "node", type: "hardBreak", attrs: null, leaf: true };
    }

    case "blockquote": {
      return { kind: "node", type: "blockquote", attrs: null, leaf: false };
    }

    case "ul": {
      return { kind: "node", type: "bulletList", attrs: null, leaf: false };
    }

    case "ol": {
      return {
        kind: "node",
        type: "orderedList",
        attrs: orderedListAttrs(dom),
        leaf: false,
      };
    }

    case "li": {
      return { kind: "node", type: "listItem", attrs: null, leaf: false };
    }

    case "table": {
      return { kind: "node", type: "table", attrs: null, leaf: false };
    }

    case "tr": {
      return { kind: "node", type: "tableRow", attrs: null, leaf: false };
    }

    case "td": {
      return {
        kind: "node",
        type: "tableCell",
        attrs: cellAttrs(dom),
        leaf: false,
        fill: isEmptyCell(dom),
      };
    }

    case "th": {
      return {
        kind: "node",
        type: "tableHeader",
        attrs: cellAttrs(dom),
        leaf: false,
        fill: isEmptyCell(dom),
      };
    }

    case "span": {
      if (dom.hasAttribute("data-composer-asset")) {
        return {
          kind: "node",
          type: "composerAsset",
          attrs: {
            assetId: dom.getAttribute("data-composer-asset") ?? "",
            intent:
              dom.getAttribute("data-composer-asset-intent") === "inline"
                ? "inline"
                : "attachment",
          },
          leaf: true,
        };
      }

      return null;
    }

    case "img": {
      if (!dom.hasAttribute("data-stored-owner")) return null;
      const src = dom.getAttribute("data-src") ?? "";

      return {
        kind: "node",
        type: "storedImage",
        attrs: {
          ownerId: dom.getAttribute("data-stored-owner") ?? "",
          contentId:
            dom.getAttribute("data-cid") ??
            (dom.getAttribute("src") ?? "").replace(/^cid:/u, ""),
          src:
            !options.storedImageSrc || options.storedImageSrc(src) ? src : "",
          alt: dom.getAttribute("alt") ?? "",
        },
        leaf: true,
      };
    }

    case "strong": {
      return { kind: "mark", mark: Mark.bold };
    }

    case "b": {
      return styleValue(dom, "font-weight") === "normal"
        ? null
        : { kind: "mark", mark: Mark.bold };
    }

    case "em": {
      return { kind: "mark", mark: Mark.italic };
    }

    case "i": {
      return styleValue(dom, "font-style") === "normal"
        ? null
        : { kind: "mark", mark: Mark.italic };
    }

    case "u": {
      return { kind: "mark", mark: Mark.underline };
    }

    case "a": {
      const href = dom.getAttribute("href");

      if (!href || !isAllowedHref(href)) return null;

      return { kind: "mark", mark: Mark.link(href) };
    }

    default: {
      return null;
    }
  }
}

/** Style rules: font-weight, font-style, text-decoration (Bold, Italic, Underline parseHTML). */
function readStyles(dom: Element, inherited: readonly Mark[]) {
  if (!hasStyle(dom)) return inherited;
  let marks = inherited;
  const weight = styleValue(dom, "font-weight");

  if (weight) {
    if (weight === "400") marks = marks.filter((m) => m.type !== "bold");
    else if (/^(bold(er)?|[5-9]\d{2,})$/u.test(weight)) {
      marks = [...marks, Mark.bold];
    }
  }

  const fontStyle = styleValue(dom, "font-style");

  if (fontStyle) {
    if (fontStyle === "normal") {
      marks = marks.filter((m) => m.type !== "italic");
    } else if (fontStyle === "italic") marks = [...marks, Mark.italic];
  }

  const decoration = styleValue(dom, "text-decoration");

  if (decoration && decoration.includes("underline")) {
    marks = [...marks, Mark.underline];
  }

  return marks;
}

class NodeContext {
  content: Node[] = [];

  constructor(
    readonly type: NodeName,
    readonly attrs: Record<string, AttrValue> | null,
    readonly solid: boolean,
    public match: ContentMatch | null,
    public options: number
  ) {}

  findWrapping(node: NodeName) {
    return this.match ? this.match.findWrapping(node) : null;
  }

  finish(openEnd: boolean) {
    if (!(this.options & OPT_PRESERVE_WS)) {
      const last = this.content.at(-1);

      const m =
        last instanceof TextNode ? /[ \t\r\n\f]+$/u.exec(last.text) : null;

      if (last instanceof TextNode && m) {
        const text = last;

        if (text.text.length === m[0].length) this.content.pop();
        else {
          this.content[this.content.length - 1] = text.withText(
            text.text.slice(0, text.text.length - m[0].length)
          );
        }
      }
    }

    let content = Fragment.from(this.content);

    if (!openEnd && this.match) {
      const fill = this.match.fillBefore([], true);

      if (fill) {
        for (const type of fill) {
          const filled = createAndFill(type);

          if (!filled) throw new Error(`Can't fill a ${type} node`);
          content = content.addToEnd(filled);
        }
      }
    }

    return createNode(this.type, this.attrs, content);
  }

  inlineContext(dom: ChildNode) {
    if (NODES[this.type].textblock) return true;

    const [first] = this.content;

    if (first) return first.isInline;

    return Boolean(
      dom.parentNode && !BLOCK_TAGS.has(dom.parentNode.nodeName.toLowerCase())
    );
  }
}

class ParseContext {
  open = 0;
  nodes: NodeContext[];
  localPreserveWS = false;

  constructor(private readonly options: ParseOptions) {
    const top = options.preserveWhitespace
      ? OPT_PRESERVE_WS | OPT_PRESERVE_WS_FULL
      : 0;

    this.nodes = [
      new NodeContext("doc", null, true, ContentMatch.start("doc"), top),
    ];
  }

  get top() {
    return this.nodeAt(this.open);
  }

  nodeAt(depth: number) {
    const cx = this.nodes[depth];

    if (!cx) throw new Error(`No open node at depth ${depth}`);

    return cx;
  }

  addDOM(dom: ChildNode, marks: readonly Mark[]) {
    if (dom.nodeType === 3) {
      // SAFETY: nodeType 3 is a Text node.
      this.addTextNode(dom as Text, marks);
    } else if (dom.nodeType === 1) {
      // SAFETY: nodeType 1 is an Element.
      this.addElement(dom as Element, marks);
    }
  }

  addTextNode(dom: Text, marks: readonly Mark[]) {
    let value = dom.nodeValue ?? "";
    const { top } = this;

    const preserveWS: boolean | "full" =
      top.options & OPT_PRESERVE_WS_FULL
        ? "full"
        : this.localPreserveWS || (top.options & OPT_PRESERVE_WS) > 0;

    if (
      preserveWS === "full" ||
      top.inlineContext(dom) ||
      /[^ \t\r\n\f]/u.test(value)
    ) {
      if (!preserveWS) {
        value = value.replaceAll(/[ \t\r\n\f]+/gu, " ");

        if (
          /^[ \t\r\n\f]/u.test(value) &&
          this.open === this.nodes.length - 1
        ) {
          const nodeBefore = top.content.at(-1);
          const domNodeBefore = dom.previousSibling;

          if (
            !nodeBefore ||
            (domNodeBefore && domNodeBefore.nodeName === "BR") ||
            (nodeBefore instanceof TextNode &&
              /[ \t\r\n\f]$/u.test(nodeBefore.text))
          ) {
            value = value.slice(1);
          }
        }
      } else if (preserveWS === "full") {
        value = value.replaceAll(/\r\n?/gu, "\n");
      } else if (/[\r\n]/u.test(value) && this.top.findWrapping("hardBreak")) {
        // Newlines in preformatted text become hard breaks.
        const lines = value.split(/\r?\n|\r/u);

        for (let i = 0; i < lines.length; i++) {
          if (i) this.insertNode(createNode("hardBreak"), marks, true);

          const line = lines[i];

          if (line) this.insertNode(createText(line), marks, !/\S/u.test(line));
        }

        value = "";
      } else {
        value = value.replaceAll(/\r?\n|\r/gu, " ");
      }

      if (value) this.insertNode(createText(value), marks, !/\S/u.test(value));
    }
  }

  addElement(dom: Element, marks: readonly Mark[]) {
    const outerWS = this.localPreserveWS;
    let { top } = this;

    if (
      dom.nodeName === "PRE" ||
      /pre/u.test(styleOf(dom)?.whiteSpace ?? styleValue(dom, "white-space"))
    ) {
      this.localPreserveWS = true;
    }

    const name = dom.nodeName.toLowerCase();

    if (LIST_TAGS.has(name)) normalizeList(dom);
    const rule = matchTag(dom, this.options);

    if (rule ? rule.kind === "ignore" : IGNORE_TAGS.has(name)) {
      // Ignored BR nodes should at least create an inline context.
      if (
        !this.options.paste &&
        name === "br" &&
        !NODES[this.top.type].textblock
      ) {
        this.findPlace("text", marks, true);
      }
    } else if (rule) {
      this.addElementByRule(
        dom,
        // SAFETY: the branch above took every rule of kind "ignore".
        rule as Exclude<TagRule, { kind: "ignore" }>,
        readStyles(dom, marks)
      );
    } else {
      let sync = false;
      let skip = false;

      if (BLOCK_TAGS.has(name)) {
        if (top.content[0]?.isInline && this.open) {
          this.open--;
          top = this.top;
        }

        sync = true;
      } else if (!dom.firstChild) {
        skip = true;
      }

      if (!skip) {
        this.addAll(dom, readStyles(dom, marks));

        if (sync) this.sync(top);
      }
    }

    this.localPreserveWS = outerWS;
  }

  addElementByRule(
    dom: Element,
    rule: Exclude<TagRule, { kind: "ignore" }>,
    outerMarks: readonly Mark[]
  ) {
    let sync = false;
    let marks = outerMarks;

    if (rule.kind === "node") {
      if (rule.leaf) {
        this.insertNode(
          createNode(rule.type, rule.attrs),
          marks,
          dom.nodeName === "BR"
        );
      } else {
        const inner = this.enter(rule.type, rule.attrs, marks);

        if (inner) {
          sync = true;
          marks = inner;
        }
      }
    } else {
      marks = [...marks, rule.mark];
    }

    const startIn = this.top;

    if (rule.kind === "node" && rule.leaf) {
      // Leaves have no content to read.
    } else if (rule.kind === "node" && rule.fill) {
      this.insertNode(createNode("paragraph"), marks, false);
    } else {
      this.addAll(dom, marks);
    }

    if (sync && this.sync(startIn)) this.open--;
  }

  addAll(parent: Element, marks: readonly Mark[]) {
    for (let dom = parent.firstChild; dom; dom = dom.nextSibling) {
      this.addDOM(dom, marks);
    }
  }

  findPlace(node: NodeName, marks: readonly Mark[], cautious: boolean) {
    let route: readonly NodeName[] | null = null;
    let sync: NodeContext | null = null;

    for (let depth = this.open, penalty = 0; depth >= 0; depth--) {
      const cx = this.nodeAt(depth);
      const found = cx.findWrapping(node);

      if (found && (!route || route.length > found.length + penalty)) {
        route = found;
        sync = cx;

        if (!found.length) break;
      }

      if (cx.solid) {
        if (cautious) break;
        penalty += 2;
      }
    }

    if (!route || !sync) return null;
    this.sync(sync);

    let inner = marks;

    for (const type of route) inner = this.enterInner(type, null, inner, false);

    return inner;
  }

  insertNode(node: Node, marks: readonly Mark[], cautious: boolean) {
    const innerMarks = this.findPlace(node.type, marks, cautious);

    if (!innerMarks) return false;
    this.closeExtra();
    const { top } = this;

    if (top.match) top.match = top.match.matchType(node.type);
    let nodeMarks: readonly Mark[] = Mark.none;

    // Only inline content (in a paragraph) carries marks.
    if (node.isInline) {
      for (const m of [...innerMarks, ...node.marks]) {
        nodeMarks = m.addToSet(nodeMarks);
      }
    }

    top.content.push(node.mark(nodeMarks));

    return true;
  }

  enter(
    type: NodeName,
    attrs: Record<string, AttrValue> | null,
    marks: readonly Mark[]
  ) {
    const innerMarks = this.findPlace(type, marks, false);

    return innerMarks ? this.enterInner(type, attrs, marks, true) : null;
  }

  enterInner(
    type: NodeName,
    attrs: Record<string, AttrValue> | null,
    marks: readonly Mark[],
    solid: boolean
  ) {
    this.closeExtra();
    const { top } = this;
    top.match &&= top.match.matchType(type);
    this.nodes.push(
      new NodeContext(type, attrs, solid, ContentMatch.start(type), top.options)
    );
    this.open++;

    // Block nodes take no marks here: they stay pending for the inline content.
    return marks;
  }

  closeExtra(openEnd = false) {
    let i = this.nodes.length - 1;

    if (i > this.open) {
      for (; i > this.open; i--) {
        this.nodeAt(i - 1).content.push(this.nodeAt(i).finish(openEnd));
      }

      this.nodes.length = this.open + 1;
    }
  }

  finish() {
    this.open = 0;
    this.closeExtra(false);

    return this.nodeAt(0).finish(false);
  }

  sync(to: NodeContext) {
    for (let i = this.open; i >= 0; i--) {
      if (this.nodes[i] === to) {
        this.open = i;

        return true;
      } else if (this.localPreserveWS) {
        this.nodeAt(i).options |= OPT_PRESERVE_WS;
      }
    }

    return false;
  }
}

// Directly nested lists (`<ul><li>a</li><ul>…</ul></ul>`) mean the nested
// list belongs to the item above it.
function normalizeList(dom: Element) {
  for (
    let child = dom.firstChild, prevItem: ChildNode | null = null;
    child;
    child = child.nextSibling
  ) {
    const name = child.nodeType === 1 ? child.nodeName.toLowerCase() : null;

    if (name && LIST_TAGS.has(name) && prevItem) {
      prevItem.appendChild(child);
      child = prevItem;
    } else if (name === "li") {
      prevItem = child;
    } else if (name) {
      prevItem = null;
    }
  }
}

/** Parses an element's children (a `body`) into a document. */
export function parseDom(root: Element, options: ParseOptions = {}) {
  const context = new ParseContext(options);
  context.addAll(root, Mark.none);

  return context.finish();
}
