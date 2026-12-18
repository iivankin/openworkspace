import type { EditorAsset } from "../engine.ts";
/**
 * Model → DOM for the editable surface, and the position mapping between
 * them (spec §3.5–3.7, §4.4). Plain DOM, no framework.
 *
 * Every DOM node we create gets a descriptor (a WeakMap entry) with its
 * model range *relative to the top-level block it belongs to*, so blocks
 * that didn't change keep valid descriptors without being walked. A
 * changed block is rendered fresh and then patched into the existing
 * element (same tags → only text and attributes change), which keeps the
 * caret, spellcheck state and screen-reader position stable.
 *
 * Things that are never part of the model: placeholder `<br>`s that give
 * empty lines height (`data-ow-placeholder`), and the wrappers' `dir`.
 */
import { TextNode } from "../model/node.ts";
import type { Mark, Node } from "../model/node.ts";

export type Desc =
  | { readonly kind: "text"; readonly from: number; readonly node: Node }
  | { readonly kind: "node"; readonly from: number; readonly node: Node } // a block or leaf; content starts at from + 1
  | { readonly kind: "mark"; readonly from: number; readonly to: number }
  | { readonly kind: "atom"; readonly from: number; readonly node: Node }
  | { readonly kind: "placeholder"; readonly at: number };

export const descs = new WeakMap<globalThis.Node, Desc>();

export type AtomContext = {
  readonly asset: (id: string) => EditorAsset | undefined;
  readonly linked: (id: string) => boolean;
  readonly remove: (id: string) => void;
  readonly selectedPos: number | null;
  readonly blockStart: number;
};

const formatBytes = (size: number) =>
  size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${Math.round(size / 1024)} KB`
      : `${(size / 1024 / 1024).toFixed(1)} MB`;

/** Only our own routes and blob: previews are shown; never a remote URL. */
const safeImageSrc = (src: string | null | undefined) =>
  src &&
  (src.startsWith("blob:") ||
    src.startsWith("/api/") ||
    src.startsWith("data:image/"))
    ? src
    : null;

function markElement(doc: Document, mark: Mark) {
  switch (mark.type) {
    case "link": {
      const a = doc.createElement("a");
      a.setAttribute("href", String(mark.attrs.href ?? ""));
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer nofollow");

      return a;
    }

    case "bold": {
      return doc.createElement("strong");
    }

    case "italic": {
      return doc.createElement("em");
    }

    case "underline": {
      return doc.createElement("u");
    }

    default: {
      throw new Error(`Unknown mark ${mark.type satisfies never}`);
    }
  }
}

function placeholder(doc: Document, at: number) {
  const br = doc.createElement("br");
  br.dataset.owPlaceholder = "";
  descs.set(br, { kind: "placeholder", at });

  return br;
}

function renderAtom(doc: Document, node: Node, from: number, cx: AtomContext) {
  const selected = cx.selectedPos === cx.blockStart + from;

  if (node.type === "storedImage") {
    const img = doc.createElement("img");
    img.className = "composer-inline-image";
    img.dataset.storedOwner = String(node.attr("ownerId") ?? "");
    img.dataset.cid = String(node.attr("contentId") ?? "");
    const src = safeImageSrc(String(node.attr("src") ?? ""));

    if (src) {
      img.setAttribute("src", src);
      img.dataset.src = src;
    }

    const alt = String(node.attr("alt") ?? "");
    img.setAttribute("alt", alt);
    img.setAttribute("title", alt);
    img.draggable = true;
    img.contentEditable = "false";

    if (selected) img.dataset.selected = "";
    descs.set(img, { kind: "atom", from, node });

    return img;
  }

  const assetId = String(node.attr("assetId") ?? "");
  const intent = String(node.attr("intent") ?? "attachment");
  const wrapper = doc.createElement("span");
  wrapper.contentEditable = "false";
  wrapper.dataset.composerAsset = assetId;
  wrapper.dataset.composerAssetIntent = intent;
  wrapper.draggable = true;

  if (selected) wrapper.dataset.selected = "";
  descs.set(wrapper, { kind: "atom", from, node });
  const asset = cx.asset(assetId);

  if (!asset) {
    wrapper.hidden = true;

    return wrapper;
  }

  const linked = cx.linked(asset.id);

  const image =
    asset.intent === "inline" && !linked
      ? safeImageSrc(asset.previewUrl)
      : null;

  if (image) {
    wrapper.className = "ow-editor-image";
    const img = doc.createElement("img");
    img.className = "composer-inline-image";
    img.src = image;
    img.alt = asset.filename;
    img.title = asset.filename;
    img.draggable = false;
    wrapper.append(img);

    return wrapper;
  }

  wrapper.className = "ow-editor-card";
  wrapper.dataset.linkedAttachmentNode = "";
  wrapper.setAttribute("role", "group");
  wrapper.setAttribute("aria-label", `${asset.filename}, linked attachment`);
  const name = doc.createElement("span");
  name.className = "ow-editor-card-name";
  name.textContent = asset.filename;
  const meta = doc.createElement("span");
  meta.className = "ow-editor-card-meta";
  const status = doc.createElement("span");
  status.textContent =
    asset.status === "uploading"
      ? "Uploading"
      : asset.status === "error"
        ? "Upload failed"
        : "30-day link";
  meta.append(`${formatBytes(asset.size)} · `, status);
  const text = doc.createElement("span");
  text.className = "ow-editor-card-text";
  text.append(name, meta);
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.className = "ow-editor-card-remove";
  remove.setAttribute("aria-label", `Remove ${asset.filename}`);
  remove.dataset.owControl = "";
  remove.textContent = "×";
  remove.addEventListener("click", (event) => {
    event.preventDefault();
    cx.remove(asset.id);
  });
  wrapper.append(text, remove);

  return wrapper;
}

/** Inline content into `parent`; positions relative to the top-level block. */
function renderInline(
  doc: Document,
  parent: HTMLElement,
  node: Node,
  inlineStart: number,
  cx: AtomContext
) {
  // Open mark elements, outermost first, with the range each covers.
  const stack: { mark: Mark; el: HTMLElement; from: number }[] = [];

  const close = (keep: number, at: number) => {
    while (stack.length > keep) {
      const top = stack.pop();

      if (!top) return;
      descs.set(top.el, { kind: "mark", from: top.from, to: at });
    }
  };

  const target = () => stack.at(-1)?.el ?? parent;
  let pos = inlineStart;
  node.forEach((child) => {
    let keep = 0;

    for (;;) {
      const mark = child.marks[keep];
      const open = stack[keep];

      if (!mark || !open || !mark.eq(open.mark)) break;
      keep++;
    }

    close(keep, pos);

    for (const mark of child.marks.slice(keep)) {
      const el = markElement(doc, mark);
      target().append(el);
      stack.push({ mark, el, from: pos });
    }

    if (child instanceof TextNode) {
      const text = doc.createTextNode(child.text);
      descs.set(text, { kind: "text", from: pos, node: child });
      target().append(text);
    } else if (child.type === "hardBreak") {
      const br = doc.createElement("br");
      descs.set(br, { kind: "node", from: pos, node: child });
      target().append(br);
    } else {
      target().append(renderAtom(doc, child, pos, cx));
    }

    pos += child.nodeSize;
  });
  close(0, pos);
  const last = node.lastChild;

  // Empty lines and a trailing break or atom need a placeholder to have height and take the caret.
  if (!last || !last.isText) parent.append(placeholder(doc, pos));
}

const TAGS: Partial<Record<Node["type"], string>> = {
  paragraph: "p",
  blockquote: "blockquote",
  bulletList: "ul",
  orderedList: "ol",
  listItem: "li",
  table: "table",
  tableRow: "tr",
  tableCell: "td",
  tableHeader: "th",
};

/** Renders a block (and its content) whose position is `from` (relative to its top-level block). */
export function renderBlock(
  doc: Document,
  node: Node,
  from: number,
  cx: AtomContext
): HTMLElement {
  const el = doc.createElement(TAGS[node.type] ?? "div");
  descs.set(el, { kind: "node", from, node });

  if (node.type === "paragraph") {
    el.setAttribute("dir", "auto");
    renderInline(doc, el, node, from + 1, cx);

    return el;
  }

  if (node.type === "orderedList") {
    const start = Number(node.attr("start") ?? 1);

    if (start !== 1) el.setAttribute("start", String(start));
    const type = node.attr("type");

    if (type && type !== "1") el.setAttribute("type", String(type));
  }

  if (node.type === "tableCell" || node.type === "tableHeader") {
    const colspan = Number(node.attr("colspan") ?? 1);
    const rowspan = Number(node.attr("rowspan") ?? 1);

    if (colspan !== 1) el.setAttribute("colspan", String(colspan));

    if (rowspan !== 1) el.setAttribute("rowspan", String(rowspan));
    const align = node.attr("align");

    if (align) el.style.textAlign = String(align);
  }

  let container: HTMLElement = el;

  if (node.type === "table") {
    // tbody isn't a model node: it maps like the table itself.
    const tbody = doc.createElement("tbody");
    descs.set(tbody, {
      kind: "mark",
      from: from + 1,
      to: from + 1 + node.content.size,
    });
    el.append(tbody);
    container = tbody;
  }

  node.forEach((child, offset) =>
    container.append(renderBlock(doc, child, from + 1 + offset, cx))
  );

  return el;
}

// ---------------------------------------------------------------------------
// Patching

/** Makes `current` look like `fresh`, reusing nodes with the same tag. */
export function patch(
  current: globalThis.Node,
  fresh: globalThis.Node
): globalThis.Node {
  if (
    current.nodeType !== fresh.nodeType ||
    current.nodeName !== fresh.nodeName ||
    isAtomNode(current) ||
    isAtomNode(fresh)
  ) {
    const freshDesc = descs.get(fresh);

    if (
      isAtomNode(current) &&
      freshDesc?.kind === "atom" &&
      // SAFETY: atoms are rendered as elements (renderAtom).
      (current as Element).outerHTML === (fresh as Element).outerHTML
    ) {
      descs.set(current, freshDesc);

      return current;
    }

    current.parentNode?.replaceChild(fresh, current);

    return fresh;
  }

  const desc = descs.get(fresh);

  if (desc) descs.set(current, desc);
  else descs.delete(current);

  if (current.nodeType === 3) {
    if (current.nodeValue !== fresh.nodeValue) {
      current.nodeValue = fresh.nodeValue;
    }

    return current;
  }

  // SAFETY: render makes only elements and text nodes, and `current` has the
  // same node type as `fresh`, which isn't text here.
  const a = current as Element;
  // SAFETY: as above.
  const b = fresh as Element;

  for (const attr of Array.from(a.attributes)) {
    if (!b.hasAttribute(attr.name)) a.removeAttribute(attr.name);
  }

  for (const attr of Array.from(b.attributes)) {
    if (a.getAttribute(attr.name) !== attr.value) {
      a.setAttribute(attr.name, attr.value);
    }
  }

  const freshChildren = Array.from(b.childNodes);

  for (const [i, child] of freshChildren.entries()) {
    const existing = a.childNodes[i];

    if (existing) patch(existing, child);
    else a.append(child);
  }

  while (a.childNodes.length > freshChildren.length) a.lastChild?.remove();

  return a;
}

function isAtomNode(node: globalThis.Node) {
  return descs.get(node)?.kind === "atom";
}

// ---------------------------------------------------------------------------
// DOM → model positions (relative to the top-level block)

function descEnd(desc: Desc) {
  switch (desc.kind) {
    case "text": {
      return desc.from + desc.node.nodeSize;
    }

    case "node":
    case "atom": {
      return desc.from + desc.node.nodeSize;
    }

    case "mark": {
      return desc.to;
    }

    case "placeholder": {
      return desc.at;
    }

    default: {
      throw new Error(`Unknown descriptor ${desc satisfies never}`);
    }
  }
}

function descStart(desc: Desc) {
  return desc.kind === "placeholder" ? desc.at : desc.from;
}

/** Content start of a container element. */
function contentStart(desc: Desc) {
  return desc.kind === "node"
    ? desc.from + 1
    : desc.kind === "mark"
      ? desc.from
      : descStart(desc);
}

function contentEnd(desc: Desc) {
  return desc.kind === "node"
    ? desc.from + 1 + desc.node.content.size
    : descEnd(desc);
}

/**
 * Model position (relative to the block) of a DOM point inside a rendered
 * block. Points inside atoms go before the atom; unknown (foreign) nodes
 * resolve through their neighbours.
 */
export function posFromDom(node: globalThis.Node, offset: number) {
  // Inside an atom: before it, or after it at its end.
  for (let n: globalThis.Node | null = node; n; n = n.parentNode) {
    const desc = descs.get(n);

    if (desc?.kind === "atom") {
      return n === node && offset > 0 ? descEnd(desc) : desc.from;
    }

    if (desc && desc.kind === "node" && !desc.node.isLeaf) break;
  }

  const desc = descs.get(node);

  if (node.nodeType === 3) {
    if (desc?.kind === "text") {
      return desc.from + Math.min(offset, desc.node.nodeSize);
    }

    // A foreign text node: count from the nearest known sibling.
    return posBeside(node, offset > 0 ? 1 : -1);
  }

  if (!desc) return posBeside(node, offset > 0 ? 1 : -1);

  if (desc.kind === "placeholder") return desc.at;

  if (desc.kind === "atom") return offset > 0 ? descEnd(desc) : desc.from;

  if (desc.kind === "node" && desc.node.isLeaf) {
    return offset > 0 ? descEnd(desc) : desc.from;
  }

  const children = node.childNodes;

  // After the previous known child, or before the next one.
  for (let i = offset - 1; i >= 0; i--) {
    const child = children[i];
    const d = child && descs.get(child);

    if (d) return descEnd(d);
  }

  for (let i = offset; i < children.length; i++) {
    const child = children[i];
    const d = child && descs.get(child);

    if (d) return descStart(d);
  }

  return offset > 0 && offset >= children.length
    ? contentEnd(desc)
    : contentStart(desc);
}

function posBeside(node: globalThis.Node, dir: 1 | -1) {
  for (let n: globalThis.Node | null = node; n; n = n.parentNode) {
    for (
      let s = dir < 0 ? n.previousSibling : n.nextSibling;
      s;
      s = dir < 0 ? s.previousSibling : s.nextSibling
    ) {
      const d = descs.get(s);

      if (d) return dir < 0 ? descEnd(d) : descStart(d);
    }

    const parent = n.parentNode;
    const pd = parent ? descs.get(parent) : undefined;

    if (pd) return dir < 0 ? contentStart(pd) : contentEnd(pd);
  }

  return null;
}

/** A DOM point for a model position (relative to the block) inside a block element. */
export function domFromPos(
  el: globalThis.Node,
  pos: number
): { node: globalThis.Node; offset: number } | null {
  const children = el.childNodes;

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const d = child && descs.get(child);

    if (!child || !d) continue;

    if (d.kind === "text") {
      if (pos >= d.from && pos <= descEnd(d)) {
        return { node: child, offset: pos - d.from };
      }

      continue;
    }

    if (d.kind === "placeholder") {
      if (pos === d.at) return { node: el, offset: i };
      continue;
    }

    if (d.kind === "atom" || (d.kind === "node" && d.node.isLeaf)) {
      if (pos === d.from) return { node: el, offset: i };

      if (pos === descEnd(d)) {
        // After a leaf: at the start of a following text node if there is one.
        const next = children[i + 1];
        const nd = next ? descs.get(next) : undefined;

        if (next && nd?.kind === "text") return { node: next, offset: 0 };

        if (next && nd?.kind === "mark") continue;

        return { node: el, offset: i + 1 };
      }

      continue;
    }

    if (pos >= contentStart(d) && pos <= contentEnd(d)) {
      const inner = domFromPos(child, pos);

      if (inner) return inner;

      if (d.kind === "node" && pos === contentStart(d)) {
        return { node: child, offset: 0 };
      }
    }
  }

  const own = descs.get(el);

  if (own && pos === contentStart(own)) return { node: el, offset: 0 };

  if (own && pos === contentEnd(own)) {
    return { node: el, offset: el.childNodes.length };
  }

  return null;
}
