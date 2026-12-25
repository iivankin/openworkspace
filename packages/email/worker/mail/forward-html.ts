import sanitizeHtml from "sanitize-html";

import { escapeHtml, safeLink } from "../../shared/mail-html";

/**
 * What a sender hid (a preview line, a phone's version of a part) stays
 * hidden: left out. Not `mso-hide`, which hides from Outlook alone, as the
 * buttons everyone else sees.
 */
const HIDDEN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|max-height\s*:\s*0(?:px)?\s*(?:!important\s*)?(?:;|$))/iu;

const CELL = ["align", "valign", "style"];

const line =
  /^(?:none|0(?:px)?|[\d.]+(?:px|pt|em)?\s+(?:solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\)))?)$/iu;

const space = /^(?:\d+(?:\.\d+)?(?:px|pt|em|%)?\s*){1,4}$/u;

/** A table's lines and the room in its cells, without which its columns run together. */
const tableStyles = {
  border: [line],
  "border-top": [line],
  "border-right": [line],
  "border-bottom": [line],
  "border-left": [line],
  "border-collapse": [/^(?:collapse|separate)$/iu],
  padding: [space],
  "padding-top": [space],
  "padding-right": [space],
  "padding-bottom": [space],
  "padding-left": [space],
  "text-align": [/^(?:left|right|center|justify|start|end)$/iu],
  "vertical-align": [/^(?:top|middle|bottom|baseline)$/iu],
};

/** Preserve safe text formatting in the quoted HTML and link destinations in the plain alternative. */
export function forwardHtmlContent(sourceHtml: string, sourceText: string) {
  const links = new Map<string, string>();

  // Only the text layout and clickable links go into the forward. Original
  // inline images already travel as attachments, and remote resources stay out.
  const html = sanitizeHtml(sourceHtml, {
    allowedTags: [
      "a",
      "b",
      "blockquote",
      "br",
      "code",
      "div",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "i",
      "li",
      "ol",
      "p",
      "pre",
      "s",
      "strong",
      "table",
      "tbody",
      "td",
      "tfoot",
      "th",
      "thead",
      "tr",
      "u",
      "ul",
    ],
    allowedAttributes: {
      a: ["href"],
      table: ["border", "cellpadding", "cellspacing", "style"],
      td: ["rowspan", "colspan", ...CELL],
      th: ["rowspan", "colspan", ...CELL],
    },
    allowedStyles: {
      table: tableStyles,
      td: tableStyles,
      th: tableStyles,
    },
    nonTextTags: ["head", "script", "style", "textarea", "option", "noscript"],
    exclusiveFilter(frame) {
      if (
        frame.attribs.hidden !== undefined ||
        HIDDEN.test(frame.attribs.style ?? "")
      ) {
        return true;
      }

      if (frame.tag !== "a") return false;
      const href = frame.attribs.href?.trim();

      if (!href || !safeLink(href)) return "excludeTag";
      const label = frame.text.trim();

      if (label || !links.has(href)) links.set(href, label);

      // A linked image may be the entire button. Its destination still needs visible text.
      return !label;
    },
  });

  if (!links.size && !html.replaceAll(/<[^>]*>/gu, "").trim()) return null;
  const mentioned = new Set(sourceText.split(/\s+/u));

  const missing = [...links].flatMap(([href, label]) =>
    mentioned.has(href) ||
    mentioned.has(`[${href}]`) ||
    mentioned.has(`<${href}>`) ||
    // An address or a number: its text says it.
    (/^(?:mailto|tel):/iu.test(href) &&
      label !== "" &&
      sourceText.includes(label))
      ? []
      : [label && label !== href ? `${label}: ${href}` : href]
  );

  const imageLinks = [...links].flatMap(([href, label]) => {
    if (label) return [];
    const url = escapeHtml(href);

    return [`<div><a href="${url}">${url}</a></div>`];
  });

  return {
    html: html + imageLinks.join(""),
    text: [sourceText, ...missing].join("\n"),
  };
}
