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

  return parseDom(body, { paste: true, storedImageSrc: safeStoredImageSrc });
}
