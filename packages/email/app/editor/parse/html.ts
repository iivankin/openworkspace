/**
 * Loading HTML into a document, as Tiptap's `createDocument` did: the HTML
 * goes into an inert `DOMParser` document (no scripts, no image loads)
 * wrapped in `<body>` so leading and trailing whitespace survives, Tiptap's
 * `removeWhitespaces` drops formatting newlines, then the allowlist walk.
 */
import { parseDom } from "./dom-parser.ts";
import type { ParseOptions } from "./dom-parser.ts";

/** Something that parses HTML into an inert document (the browser's DOMParser, or jsdom's in tests). */
export type HtmlDocumentParser = {
  parseFromString(html: string, type: "text/html"): Document;
};

let defaultParser: HtmlDocumentParser | null = null;

export function setHtmlParser(parser: HtmlDocumentParser) {
  defaultParser = parser;
}

export function htmlParser() {
  if (defaultParser) return defaultParser;

  if (typeof DOMParser === "undefined") {
    throw new Error("No DOMParser: call setHtmlParser first");
  }

  defaultParser = new DOMParser();

  return defaultParser;
}

/**
 * HTML in an inert document, as it was written: Safari on an iPhone makes
 * links of the phone numbers in a page it parses, unless the page says not to,
 * and those would be sent with the message ("+1 555 0100 (tel:+1 555 0100)").
 */
export function inertBody(html: string) {
  return htmlParser().parseFromString(
    `<meta name="format-detection" content="telephone=no">${html}`,
    "text/html"
  ).body;
}

function removeWhitespaces(node: Element) {
  const children = node.childNodes;

  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];

    if (!child) continue;

    if (
      child.nodeType === 3 &&
      child.nodeValue &&
      /^(\n\s\s|\n)$/u.test(child.nodeValue)
    ) {
      child.remove();
    } else if (child.nodeType === 1) {
      // SAFETY: nodeType 1 is an Element.
      removeWhitespaces(child as Element);
    }
  }
}

/** Only our own signature-image route and blob: previews may be shown as stored images. */
export function safeStoredImageSrc(src: string) {
  return (
    src.startsWith("/api/mail/signature-images/") ||
    /^\/api\/mail\/mailboxes\/[^/?#]+\/auto-reply\/images\/[^/?#]+$/u.test(
      src
    ) ||
    src.startsWith("blob:") ||
    src === ""
  );
}

/** Stored or draft HTML → document. */
export function parseHtml(html: string, options: ParseOptions = {}) {
  const body = inertBody(`<body>${html}</body>`);

  removeWhitespaces(body);

  return parseDom(body, { storedImageSrc: safeStoredImageSrc, ...options });
}

/**
 * Word and Outlook copy a list as paragraphs with the bullet or number typed
 * in, their level in the style (`mso-list:l0 level2 lfo1`): real lists again.
 */
function restoreWordLists(body: HTMLElement) {
  /** The lists the next item may join, outermost first. */
  let open: { level: number; list: Element }[] = [];

  for (const item of Array.from(
    body.querySelectorAll("p[style*='mso-list']")
  )) {
    const style = item.getAttribute("style") ?? "";
    const level = Number(/mso-list:[^;]*level(\d+)/u.exec(style)?.[1] ?? 0);

    if (level === 0) continue;
    const marker = item.querySelector("[style*='mso-list:Ignore']");
    const tag = /[\da-z][.)]/iu.test(marker?.textContent ?? "") ? "ol" : "ul";
    marker?.remove();

    // Something else between two items ends the list.
    if (item.previousElementSibling !== open[0]?.list) open = [];
    open = open.filter(
      (entry) =>
        entry.level < level ||
        (entry.level === level && entry.list.localName === tag)
    );
    const outer = open.at(-1);
    let list = outer?.list;

    if (outer?.level !== level || list === undefined) {
      list = body.ownerDocument.createElement(tag);

      if (outer === undefined) item.before(list);
      else outer.list.lastElementChild?.append(list);
      open.push({ level, list });
    }

    const entry = body.ownerDocument.createElement("li");
    entry.append(...Array.from(item.childNodes));
    list.append(entry);
    item.remove();
  }
}

/** Clipboard or dropped HTML → document (prosemirror-view's clipboard rules). */
export function parsePastedHtml(html: string) {
  const body = inertBody(html);

  // Safari pastes a typed space as `<span class="Apple-converted-space">&nbsp;</span>`.
  for (const span of Array.from(
    body.querySelectorAll("span.Apple-converted-space")
  )) {
    if (span.textContent === "\u00A0") {
      span.replaceWith(body.ownerDocument.createTextNode(" "));
    }
  }

  restoreWordLists(body);

  return parseDom(body, { paste: true, storedImageSrc: safeStoredImageSrc });
}
