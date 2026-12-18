/**
 * Translation helpers shared by the reader and the PDF preview: the
 * languages offered, their names, and how a message's HTML is split into
 * text segments and put back together translated.
 */

export const COMMON_LANGUAGES = [
  "en",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "ru",
  "uk",
  "sr",
  "tr",
  "ar",
  "hi",
  "zh",
  "ja",
  "ko",
];

/** The reader's first language, as the browser reports it; translations default to it. */
export const BROWSER_LANGUAGE =
  (typeof navigator === "undefined"
    ? undefined
    : navigator.languages?.[0] || navigator.language) || "en";

export function languageName(code: string) {
  try {
    return (
      new Intl.DisplayNames([BROWSER_LANGUAGE], { type: "language" }).of(
        code
      ) ?? code
    );
  } catch {
    return code;
  }
}

/** The languages a picker offers: the common ones, with `current` first when it isn't one of them. */
export function languageChoices(current: string) {
  return COMMON_LANGUAGES.includes(current)
    ? COMMON_LANGUAGES
    : [current, ...COMMON_LANGUAGES];
}

const SKIP_TEXT_IN = "script, style, noscript, template, [data-mail-quote]";

function textNodes(root: Node) {
  const nodes: Text[] = [];

  const visit = (node: Node) => {
    if (node instanceof Text) {
      if (node.data.trim()) nodes.push(node);

      return;
    }

    if (node instanceof Element && node.matches(SKIP_TEXT_IN)) return;

    for (const child of Array.from(node.childNodes)) visit(child);
  };

  visit(root);

  return nodes;
}

/** The text a sanitized message document shows, one segment per text node, quotes left out. */
export function emailHtmlTextSegments(html: string) {
  const document = new DOMParser().parseFromString(html, "text/html");

  return textNodes(document.body).map((node) => node.data.trim());
}

/** The document with its text nodes replaced by `translations`, in order; null when they don't line up. */
export function translatedEmailHtml(
  html: string,
  translations: readonly string[]
) {
  const document = new DOMParser().parseFromString(html, "text/html");
  const nodes = textNodes(document.body);

  if (nodes.length !== translations.length) return null;
  nodes.forEach((node, index) => {
    const original = node.textContent ?? "";
    const leading = original.match(/^\s*/u)?.[0] ?? "";
    const trailing = original.match(/\s*$/u)?.[0] ?? "";
    // textContent keeps model output inert while the original elements and attributes survive.
    node.textContent = leading + translations[index] + trailing;
  });

  return `<!doctype html>${document.documentElement.outerHTML}`;
}
