import DOMPurify from "dompurify";

import type { MessageAttachment } from "../../shared/api/mail-schemas.ts";
import { safeLink } from "../../shared/mail-html.ts";
import {
  isRemoteHttpUrl,
  mailRemoteProxyPath,
} from "../../shared/mail-remote.ts";
import { isComposerInlineImageContentType } from "../../shared/mail.ts";
import { normalizedContentId } from "../../shared/rich-content.ts";

const FORBIDDEN_TAGS = [
  "script",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "meta",
  "link",
  "base",
  "object",
  "embed",
  "iframe",
  "audio",
  "video",
  "source",
  "svg",
  "math",
];

const FORBIDDEN_ATTRIBUTES = [
  "poster",
  "action",
  "formaction",
  "data-mail-quote",
];

const COMPOSER_TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "caption",
  "code",
  "div",
  "em",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "section",
  "span",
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
];

const COMPOSER_ATTRIBUTES = [
  "alt",
  "colspan",
  "data-forwarded-message",
  "data-mail-quote",
  "data-linked-attachment-card",
  "dir",
  "href",
  "loading",
  "referrerpolicy",
  "rel",
  "rowspan",
  "src",
  "srcset",
  "target",
  "title",
];

// A backslash escape spells any of these without the letters (`u\72l(` is
// `url(`), and `image-set()` loads plain strings as URLs; neither is
// left for the browser to read.
const DANGEROUS_CSS =
  /expression\s*\(|-moz-binding|behavior\s*:|@import|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|image-set\s*\(|\\/giu;

const COLOR_SCHEME_QUERY =
  /\(\s*prefers-color-scheme\s*(?::\s*([\w-]+)\s*)?\)/giu;

/**
 * The app is light, on a dark phone too, so a message is shown in its light
 * colours: half-dark templates put black text on black. Its queries for the
 * scheme get the light answer instead of the system's.
 */
const answerLight = (css: string) =>
  css.replaceAll(COLOR_SCHEME_QUERY, (_match, scheme: string | undefined) =>
    scheme === undefined || scheme.toLowerCase() === "light"
      ? "(min-width: 0)"
      : "(max-width: 0)"
  );

/**
 * Keep email layout CSS while blocking scriptable CSS.
 * Remote `url(...)` values are rewritten through the Worker proxy when provided.
 */
export function sanitizeEmailCss(
  css: string,
  rewriteRemoteUrl?: (url: string) => string | null
) {
  const withoutComments = css.replaceAll(/\/\*[\s\S]*?\*\//gu, "");

  const withoutDanger = answerLight(withoutComments).replaceAll(
    DANGEROUS_CSS,
    "/* blocked */"
  );

  // A quoted URL holds anything but its own quote; an unquoted one no
  // quote or parenthesis. Any other `url(` is not left for the
  // browser to read some other way.
  return withoutDanger.replaceAll(
    /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()]*))\s*\)|url\s*\(/giu,
    (
      match,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      unquoted: string | undefined
    ) => {
      const rawUrl = doubleQuoted ?? singleQuoted ?? unquoted;

      if (rawUrl === undefined) return "/* blocked */";
      const url = rawUrl.trim();

      if (/^data:image\/(?:gif|jpeg|jpg|png|webp)/iu.test(url)) return match;

      if (/^cid:/iu.test(url)) return match;

      if (isRemoteHttpUrl(url) && rewriteRemoteUrl) {
        const proxied = rewriteRemoteUrl(url);

        if (proxied) return `url("${proxied}")`;
      }

      return "/* remote url blocked */";
    }
  );
}

function inlineAttachmentUrls(
  mailboxId: string,
  messageId: string,
  attachments: readonly MessageAttachment[]
) {
  const values = new Map<string, string>();

  for (const attachment of attachments) {
    if (
      !attachment.contentId ||
      !isComposerInlineImageContentType(attachment.contentType)
    ) {
      continue;
    }

    values.set(
      normalizedContentId(attachment.contentId),
      `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/inline?mailboxId=${encodeURIComponent(mailboxId)}`
    );
  }

  return values;
}

function rewriteSrcset(
  value: string,
  rewriteRemoteUrl: (url: string) => string | null
) {
  return value
    .split(",")
    .map((part) => {
      const trimmed = part.trim();

      if (!trimmed) return "";
      const match = /^(\S+)(\s+.+)?$/u.exec(trimmed);

      if (!match) return "";
      const [, source = "", descriptor = ""] = match;

      // Like `src`: a candidate that can't go through the proxy is dropped,
      // so relative and protocol-relative URLs (`//host/x.png`) never load
      // straight from the sender's server.
      if (!isRemoteHttpUrl(source)) return "";
      const proxied = rewriteRemoteUrl(source);

      return proxied ? `${proxied}${descriptor}` : "";
    })
    .filter(Boolean)
    .join(", ");
}

function scrubStyles(
  root: ParentNode,
  rewriteRemoteUrl: (url: string) => string | null
) {
  for (const element of root.querySelectorAll("[style]")) {
    const style = element.getAttribute("style");

    if (!style) continue;
    const next = sanitizeEmailCss(style, rewriteRemoteUrl);

    if (next.trim()) element.setAttribute("style", next);
    else element.removeAttribute("style");
  }

  for (const styleTag of root.querySelectorAll("style")) {
    const media = styleTag.getAttribute("media");

    if (media) styleTag.setAttribute("media", answerLight(media));

    styleTag.textContent = sanitizeEmailCss(
      styleTag.textContent ?? "",
      rewriteRemoteUrl
    );
  }
}

function isRichEmailDocument(document: Document) {
  const richElement = document.querySelector(
    [
      "a[href]",
      "img",
      "table",
      "ul",
      "ol",
      "blockquote",
      "pre",
      "code",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "mark",
      "sub",
      "sup",
      "hr",
      "[style]",
      "[class]",
      "[bgcolor]",
      "[background]",
      "[color]",
      "[width]",
      "[height]",
      "[align]",
    ].join(",")
  );

  if (richElement) return true;

  return [...document.querySelectorAll("style")].some((style) =>
    Boolean(style.textContent?.trim())
  );
}

/**
 * Marks what holds a word too long to be one, such as a written-out URL: it
 * breaks to fit its table cell, where the words of a button stay whole.
 */
function markLongWords(document: Document) {
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

  while (texts.nextNode()) {
    const { parentElement, textContent } = texts.currentNode;

    if (!parentElement || parentElement.localName === "style") continue;

    if (/\S{30}/u.test(textContent ?? "")) {
      parentElement.dataset.mailLongWord = "";
    }
  }
}

type SafeEmailDocument = {
  composerHtml: string;
  srcDoc: string;
  proxiedRemoteImages: number;
  renderAsHtml: boolean;
  hasHtmlQuote: boolean;
};

/**
 * Outlook marks only where the quote starts, with its From, Sent and To:
 * the rest of the mail, and the rule above them, goes in one element.
 */
function wrapOutlookQuote(document: Document) {
  const start = document.querySelector("#divRplyFwdMsg");

  // Inside another app's quote, that one folds.
  if (!start || start.closest("blockquote, .gmail_quote")) return;
  const last = start.parentNode?.lastChild;

  if (!last) return;
  const quote = document.createElement("div");
  quote.dataset.mailQuote = "";
  const rule = start.previousElementSibling;
  const rest = document.createRange();
  rest.setStartBefore(rule?.localName === "hr" ? rule : start);
  rest.setEndAfter(last);
  rest.surroundContents(quote);
}

/**
 * Message HTML made safe to show: the document for the message's iframe and
 * the stricter HTML the app's own document may hold. Remote images go
 * through the proxy with their token from `remoteTokens`; without one they
 * are dropped.
 */
export function sanitizeEmailHtml(input: {
  html: string;
  mailboxId: string;
  messageId: string;
  attachments: readonly MessageAttachment[];
  remoteTokens: Readonly<Record<string, string>> | null;
}) {
  const { remoteTokens } = input;

  const rewriteRemoteUrl = (url: string) => {
    const token =
      remoteTokens && Object.hasOwn(remoteTokens, url)
        ? remoteTokens[url]
        : undefined;

    return token ? mailRemoteProxyPath(input.mailboxId, token, url) : null;
  };

  const sanitized = DOMPurify.sanitize(input.html, {
    USE_PROFILES: { html: true },
    ADD_TAGS: ["style"],
    FORCE_BODY: true,
    ADD_ATTR: [
      "style",
      "bgcolor",
      "color",
      "width",
      "height",
      "align",
      "valign",
      "background",
      "srcset",
    ],
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: FORBIDDEN_ATTRIBUTES,
  });

  const document = new DOMParser().parseFromString(sanitized, "text/html");
  scrubStyles(document, rewriteRemoteUrl);
  const renderAsHtml = isRichEmailDocument(document);

  const inlineUrls = inlineAttachmentUrls(
    input.mailboxId,
    input.messageId,
    input.attachments
  );

  let proxiedRemoteImages = 0;

  for (const image of document.querySelectorAll("img")) {
    const source = image.getAttribute("src")?.trim() ?? "";

    const inlineUrl = source.toLocaleLowerCase().startsWith("cid:")
      ? inlineUrls.get(normalizedContentId(source))
      : undefined;

    const safeDataImage =
      /^data:image\/(?:gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/iu.test(
        source
      );

    const remoteImage = isRemoteHttpUrl(source)
      ? rewriteRemoteUrl(source)
      : null;

    if (inlineUrl) {
      image.setAttribute("src", inlineUrl);
      image.setAttribute("loading", "lazy");
    } else if (safeDataImage) {
      // keep as-is
    } else if (remoteImage) {
      image.setAttribute("src", remoteImage);
      image.setAttribute("loading", "lazy");
      image.setAttribute("referrerpolicy", "no-referrer");
      proxiedRemoteImages += 1;
    } else if (source) {
      image.removeAttribute("src");
    }

    const srcset = image.getAttribute("srcset")?.trim() ?? "";

    if (srcset) {
      const rewritten = rewriteSrcset(srcset, rewriteRemoteUrl);

      if (rewritten) image.setAttribute("srcset", rewritten);
      else image.removeAttribute("srcset");
    }
  }

  for (const element of document.querySelectorAll("[background]")) {
    const background = element.getAttribute("background")?.trim() ?? "";

    const proxied = isRemoteHttpUrl(background)
      ? rewriteRemoteUrl(background)
      : null;

    if (proxied) {
      element.setAttribute("background", proxied);
      proxiedRemoteImages += 1;
    } else {
      element.removeAttribute("background");
    }
  }

  for (const link of document.querySelectorAll("a")) {
    const href = link.getAttribute("href")?.trim() ?? "";

    if (!safeLink(href)) {
      link.removeAttribute("href");
      continue;
    }

    if (!href.toLocaleLowerCase().startsWith("mailto:")) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }

  const headStyles = [...document.querySelectorAll("head style")]
    .map((node) => node.outerHTML)
    .join("\n");

  wrapOutlookQuote(document);

  // Keep only the quote marker when stripping sender classes for composer HTML.
  const quotes = document.querySelectorAll<HTMLElement>(
    '.gmail_quote:has(blockquote), blockquote.gmail_quote, blockquote[type="cite" i], [data-mail-quote]'
  );

  for (const quote of quotes) quote.dataset.mailQuote = "";
  markLongWords(document);
  const body = document.body.innerHTML;

  // Composer HTML is rendered in the app document, so sender-controlled CSS,
  // classes, and layout attributes must not cross that boundary. The iframe
  // path below remains intentionally more permissive for external email.
  const composerHtml = DOMPurify.sanitize(body, {
    ALLOWED_TAGS: COMPOSER_TAGS,
    ALLOWED_ATTR: COMPOSER_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });

  // Keep the layout guard after sender styles: email templates commonly use
  // fixed 600px tables that otherwise overflow a narrow message iframe.
  const srcDoc = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root { color-scheme: light only; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #111111;
    }
    body {
      overflow-wrap: break-word;
      font: 400 15px/1.55 system-ui, -apple-system, sans-serif;
    }
    img { max-width: 100%; height: auto; }
    pre { overflow: auto; white-space: pre-wrap; }
  </style>
  ${headStyles}
  <style>
    html[data-hide-quote] [data-mail-quote] { display: none !important; }
    [data-mail-long-word] { overflow-wrap: anywhere !important; }
    html, body {
      width: 100% !important;
      max-width: 100% !important;
      overflow-x: hidden !important;
    }
    *, *::before, *::after { box-sizing: border-box; color-scheme: light only !important; }
    table { max-width: 100% !important; }
    img { max-width: 100% !important; height: auto !important; }
  </style>
</head>
<body>${body}</body>
</html>`;

  return {
    composerHtml,
    srcDoc,
    proxiedRemoteImages,
    renderAsHtml,
    hasHtmlQuote: quotes.length > 0,
  } satisfies SafeEmailDocument;
}
