/**
 * Web addresses in a plain-text message, for its links: where each starts
 * and the address itself, without the sentence's punctuation around it.
 */

const CANDIDATE = /https?:\/\/[^\s<>"']+/giu;

/** Brackets an address may close only when it opened them too (`Mercury_(planet)`). */
const PAIRS = { ")": "(", "]": "[" } as const;

const count = (text: string, char: string) => text.split(char).length - 1;

/** The address `raw` ends with, without trailing punctuation or brackets it didn't open. */
export function trimUrl(raw: string) {
  let url = raw;

  for (;;) {
    const last = url.at(-1) ?? "";

    if (/[.,;:!?]/u.test(last)) {
      url = url.slice(0, -1);
    } else if (
      (last === ")" || last === "]") &&
      count(url, PAIRS[last]) < count(url, last)
    ) {
      url = url.slice(0, -1);
    } else {
      return url;
    }
  }
}

/** The addresses in `text` and where they start; a bare scheme isn't one. */
export function textLinks(text: string) {
  return [...text.matchAll(CANDIDATE)].flatMap((match) => {
    const url = trimUrl(match[0]);

    return /^https?:\/\/[^/?#]/iu.test(url)
      ? [{ index: match.index, url }]
      : [];
  });
}
