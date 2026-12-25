export const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const LINK = /\b(?:https?:\/\/[^\s<>"'/?#]|mailto:[^\s<>"'@]+@)[^\s<>"']*/giu;

/** What someone wrote, escaped, with the web and mail addresses in it as links, without the sentence's punctuation after them. */
export function linkedHtml(text: string) {
  let html = "";
  let last = 0;

  for (const { 0: found, index } of text.matchAll(LINK)) {
    // A bracket is the address's own only when it opened one too.
    const url = found.replace(
      found.includes("(") ? /[.,;:!?]+$/u : /[.,;:!?)\]]+$/u,
      ""
    );

    html += `${escape(text.slice(last, index))}<a href="${escape(url)}" target="_blank" rel="noopener nofollow">${escape(url)}</a>`;
    last = index + url.length;
  }

  return html + escape(text.slice(last));
}
