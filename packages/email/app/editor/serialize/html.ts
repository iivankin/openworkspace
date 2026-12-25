/**
 * Document → HTML strings, byte for byte what Tiptap's `getHTML()`
 * (ProseMirror's DOMSerializer + innerHTML) produced for this schema
 * (spec §1.12), without touching a DOM. Marks open outermost-first (link,
 * bold, italic, underline) and adjacent inline nodes sharing a mark share
 * one element. `sentHtml` is the same walk with the atoms replaced the way
 * `composerContent` did (spec §1.3), and with what the editor
 * shows by its stylesheet or by `dir="auto"` written out: a mail program has
 * neither.
 */
import type { Fragment, Mark, Node, TextNode } from "../model/node.ts";

export const escapeText = (text: string) =>
  text.replaceAll(/[&<> ]/gu, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&nbsp;"
  );

export const escapeAttr = (value: string) =>
  value.replaceAll(/[&" ]/gu, (c) =>
    c === "&" ? "&amp;" : c === '"' ? "&quot;" : "&nbsp;"
  );

const attrs = (
  list: readonly (readonly [string, string | null | undefined])[]
) =>
  list
    .map(([name, value]) =>
      value === null || value === undefined
        ? ""
        : ` ${name}="${escapeAttr(value)}"`
    )
    .join("");

/** How atoms render; the editor HTML keeps their references, the sent HTML resolves them. */
export type AtomRenderer = (node: Node) => string;

/** Inline styles for what only the editor's stylesheet (editor.css) draws. */
type Looks = {
  readonly table: string;
  readonly cell: string;
  /** In a list item or a table's cell. */
  readonly innerParagraph: string | null;
  /**
   * Whether a paragraph says what the editor shows of it: an empty one's
   * line, spaces typed in a row, and that it reads from the right.
   */
  readonly asShown: boolean;
};

const NO_LOOKS: Looks = {
  table: "",
  cell: "",
  innerParagraph: null,
  asShown: false,
};

const SENT_LOOKS: Looks = {
  table: "border-collapse: collapse; ",
  cell: "border: 1px solid #d5d9e2; padding: 4px 8px; vertical-align: top;",
  innerParagraph: "margin: 0;",
  asShown: true,
};

/** A picture no wider than the message, as in the editor. */
const IMAGE = "max-width: 100%; height: auto;";

const FIRST_LETTER = /\p{L}/u;

const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Whether the text reads from the right, by its first letter, as `dir="auto"` in the editor tells. */
const fromRight = (text: string) =>
  RIGHT_TO_LEFT.test(FIRST_LETTER.exec(text)?.[0] ?? "");

export const editorAtom: AtomRenderer = (node) => {
  if (node.type === "composerAsset") {
    return `<span${attrs([
      ["data-composer-asset", String(node.attr("assetId") ?? "")],
      [
        "data-composer-asset-intent",
        String(node.attr("intent") ?? "attachment"),
      ],
    ])}></span>`;
  }

  const alt = String(node.attr("alt") ?? "");

  return `<img${attrs([
    ["data-cid", String(node.attr("contentId") ?? "")],
    ["alt", alt],
    ["title", alt],
    ["data-stored-owner", String(node.attr("ownerId") ?? "")],
  ])}>`;
};

function markOpen(mark: Mark) {
  switch (mark.type) {
    case "link": {
      return `<a target="_blank" rel="noopener noreferrer nofollow" href="${escapeAttr(String(mark.attrs.href ?? ""))}">`;
    }

    case "bold": {
      return "<strong>";
    }

    case "italic": {
      return "<em>";
    }

    case "underline": {
      return "<u>";
    }

    default: {
      const unknown: never = mark.type;

      throw new Error(`Unknown mark: ${String(unknown)}`);
    }
  }
}

const MARK_CLOSE = {
  link: "</a>",
  bold: "</strong>",
  italic: "</em>",
  underline: "</u>",
} as const;

/** Tiptap's table colgroup and width style (createColGroup, cellMinWidth 25). */
function tableOpen(node: Node, looks: Looks) {
  const row = node.firstChild;
  let total = 0;
  let fixed = true;
  const cols: string[] = [];

  if (row) {
    row.forEach((cell) => {
      const colspan = Number(cell.attr("colspan") ?? 1);
      // SAFETY: the DOM parser and the commands set colwidth to a number list or null.
      const colwidth = cell.attr("colwidth") as readonly number[] | null;

      for (let j = 0; j < colspan; j++) {
        const width = colwidth?.[j];
        total += width || 25;

        if (!width) fixed = false;
        cols.push(
          width
            ? `<col style="width: ${Math.max(width, 25)}px;">`
            : `<col style="min-width: 25px;">`
        );
      }
    });
  }

  const style = fixed ? `width: ${total}px;` : `min-width: ${total}px;`;

  return `<table style="${looks.table}${style}"><colgroup>${cols.join("")}</colgroup><tbody>`;
}

function cellOpen(node: Node, looks: Looks) {
  const tag = node.type === "tableHeader" ? "th" : "td";
  const colspan = Number(node.attr("colspan") ?? 1);
  const rowspan = Number(node.attr("rowspan") ?? 1);
  // SAFETY: the DOM parser and the commands set colwidth to a number list or null.
  const colwidth = node.attr("colwidth") as readonly number[] | null;
  const align = node.attr("align");

  return `<${tag}${attrs([
    ["colspan", colspan === 1 ? null : String(colspan)],
    ["rowspan", rowspan === 1 ? null : String(rowspan)],
    ["colwidth", colwidth ? colwidth.join(",") : null],
    [
      "style",
      [
        looks.cell,
        align === "left" || align === "right" || align === "center"
          ? `text-align: ${align};`
          : "",
      ]
        .filter(Boolean)
        .join(" ") || null,
    ],
  ])}>`;
}

function serializeNode(
  node: Node,
  atom: AtomRenderer,
  looks: Looks,
  inside: boolean
) {
  switch (node.type) {
    case "text": {
      // SAFETY: only TextNode has the type "text".
      const { text } = node as TextNode;

      return escapeText(
        looks.asShown ? text.replaceAll(/ (?= )/gu, "\u00A0") : text
      );
    }

    case "hardBreak": {
      return "<br>";
    }

    case "composerAsset":
    case "storedImage": {
      return atom(node);
    }

    case "paragraph": {
      const { asShown, innerParagraph } = looks;
      const content = serializeFragment(node.content, atom, looks);

      return `<p${attrs([
        ["dir", asShown && fromRight(node.textContent) ? "rtl" : null],
        ["style", inside ? innerParagraph : null],
      ])}>${asShown && content === "" ? "<br>" : content}</p>`;
    }

    case "blockquote": {
      return `<blockquote>${serializeFragment(node.content, atom, looks)}</blockquote>`;
    }

    case "bulletList": {
      return `<ul>${serializeFragment(node.content, atom, looks)}</ul>`;
    }

    case "orderedList": {
      const start = Number(node.attr("start") ?? 1);
      const type = node.attr("type");

      return `<ol${attrs([
        ["start", start === 1 ? null : String(start)],
        ["type", type && type !== "1" ? String(type) : null],
      ])}>${serializeFragment(node.content, atom, looks)}</ol>`;
    }

    case "listItem": {
      return `<li>${serializeFragment(node.content, atom, looks, true)}</li>`;
    }

    case "table": {
      return `${tableOpen(node, looks)}${serializeFragment(node.content, atom, looks)}</tbody></table>`;
    }

    case "tableRow": {
      return `<tr>${serializeFragment(node.content, atom, looks)}</tr>`;
    }

    case "tableCell":
    case "tableHeader": {
      return `${cellOpen(node, looks)}${serializeFragment(node.content, atom, looks, true)}</${node.type === "tableHeader" ? "th" : "td"}>`;
    }

    case "doc": {
      return serializeFragment(node.content, atom, looks);
    }

    default: {
      const unknown: never = node.type;

      throw new Error(`Unknown node: ${String(unknown)}`);
    }
  }
}

export function serializeFragment(
  fragment: Fragment,
  atom: AtomRenderer = editorAtom,
  looks: Looks = NO_LOOKS,
  inside = false
) {
  let out = "";
  const active: Mark[] = [];
  fragment.forEach((node) => {
    if (active.length || node.marks.length) {
      let keep = 0;

      for (const [index, mark] of node.marks.entries()) {
        const open = active[index];

        if (!open || !mark.eq(open)) break;
        keep = index + 1;
      }

      for (const closed of active.splice(keep).reverse()) {
        out += MARK_CLOSE[closed.type];
      }

      for (const mark of node.marks.slice(keep)) {
        active.push(mark);
        out += markOpen(mark);
      }
    }

    out += serializeNode(node, atom, looks, inside);
  });

  for (const closed of active.splice(0).reverse()) {
    out += MARK_CLOSE[closed.type];
  }

  return out;
}

/** The editor HTML (`editorHtml`, drafts and settings). */
export function editorHtml(doc: Node) {
  return serializeFragment(doc.content, editorAtom);
}

// ---------------------------------------------------------------------------
// Sent HTML

/** What the sent HTML needs to know about an asset (a composer's file, files.ts). */
export type SentAsset = {
  readonly id: string;
  readonly uploadId: string | null;
  readonly filename: string;
  readonly intent: "inline" | "attachment";
  readonly contentId: string | null;
};

export type SentAssets = {
  readonly getAsset: (id: string) => SentAsset | undefined;
  readonly isLinked: (id: string) => boolean;
};

export type StoredImageRef = {
  readonly ownerId: string;
  readonly contentId: string;
};

export type SentContent = {
  readonly bodyHtml: string;
  readonly inlineAssetIds: string[];
  readonly linkedAssetIds: string[];
  readonly storedImages: StoredImageRef[];
};

/**
 * The HTML that is sent and saved as `bodyHtml`: uploaded inline images as
 * `cid:` images, linked attachments as placeholders the Worker fills in,
 * plain or unfinished attachments left out, stored images as `cid:`
 * images listed in `storedImages`.
 */
export function sentHtml(doc: Node, assets: SentAssets) {
  const inlineAssetIds: string[] = [];
  const linkedAssetIds: string[] = [];
  const storedImages: StoredImageRef[] = [];

  const renderAtom: AtomRenderer = (node) => {
    if (node.type === "storedImage") {
      const alt = String(node.attr("alt") ?? "");
      const contentId = String(node.attr("contentId") ?? "");
      storedImages.push({
        ownerId: String(node.attr("ownerId") ?? ""),
        contentId,
      });

      return `<img${attrs([
        ["alt", alt],
        ["title", alt],
        ["src", `cid:${contentId}`],
        ["style", IMAGE],
      ])}>`;
    }

    const asset = assets.getAsset(String(node.attr("assetId") ?? ""));

    if (!asset?.uploadId) return "";

    if (assets.isLinked(asset.id)) {
      linkedAssetIds.push(asset.id);

      return `<span${attrs([
        ["data-linked-attachment", asset.uploadId],
        ["data-linked-attachment-filename", asset.filename],
      ])}>${escapeText(asset.filename)}</span>`;
    }

    if (asset.intent === "inline" && asset.contentId) {
      inlineAssetIds.push(asset.id);

      return `<img${attrs([
        ["src", `cid:${asset.contentId}`],
        ["alt", asset.filename],
        ["title", asset.filename],
        ["style", IMAGE],
      ])}>`;
    }

    return "";
  };

  const bodyHtml = serializeFragment(doc.content, renderAtom, SENT_LOOKS);

  return { bodyHtml, inlineAssetIds, linkedAssetIds, storedImages };
}
