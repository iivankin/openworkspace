/**
 * Link rules: Tiptap's `isAllowedUri` allowlist (link.ts:176-212), the
 * toolbar's scheme detection, autolink's `shouldAutoLink`, and a small URL
 * detector for autolinking typed and pasted text.
 */

const ALLOWED_SCHEMES = [
  "http",
  "https",
  "ftp",
  "ftps",
  "mailto",
  "tel",
  "callto",
  "sms",
  "cid",
  "xmpp",
];

/** Tiptap's whitespace class: U+0000–U+0020, NBSP, Ogham and Mongolian spaces, U+2000–U+2029, U+205F, U+3000. */
function isUnicodeWhitespace(code: number) {
  return (
    code <= 0x20 ||
    code === 0xa0 ||
    code === 0x16_80 ||
    code === 0x18_0e ||
    (code >= 0x20_00 && code <= 0x20_29) ||
    code === 0x20_5f ||
    code === 0x30_00
  );
}

function withoutUnicodeWhitespace(value: string) {
  let out = "";

  for (const char of value) {
    if (!isUnicodeWhitespace(char.charCodeAt(0))) out += char;
  }

  return out;
}

const ALLOWED = new RegExp(
  `^(?:(?:${ALLOWED_SCHEMES.join("|")}):|[^a-z]|[a-z0-9+.\\-]+(?:[^a-z+.\\-:]|$))`,
  "iu"
);

/**
 * Whether an href may be a link: an allowed scheme, or something that
 * doesn't look like `scheme:` at all (relative paths, `example.com`).
 * `javascript:`, `data:`, `vbscript:`, `file:` are refused in any spelling.
 */
export function isAllowedHref(href: string) {
  if (!href) return false;

  return ALLOWED.test(withoutUnicodeWhitespace(href));
}

/** What the link popover makes of typed text: a scheme is kept, else https:// is added. */
export function hrefFromInput(value: string) {
  const trimmed = value.trim();

  return /^[a-z][a-z0-9+.-]*:/iu.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Module inserts may link only web and mail addresses. */
export function insertableHref(url: string) {
  try {
    const parsed = new URL(url);

    return ["http:", "https:", "mailto:"].includes(parsed.protocol)
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/** Tiptap's shouldAutoLink: a scheme, or a dotted host that isn't an IPv4 address. */
export function shouldAutoLink(url: string) {
  const hasProtocol = /^[a-z][a-z0-9+.-]*:\/\//iu.test(url);
  const hasMaybeProtocol = /^[a-z][a-z0-9+.-]*:/iu.test(url);

  if (hasProtocol || (hasMaybeProtocol && !url.includes("@"))) return true;

  const withoutUserinfo = url.includes("@")
    ? (url.split("@").pop() ?? "")
    : url;

  const hostname = withoutUserinfo.split(/[/?#:]/u)[0] ?? "";

  if (/^\d{1,3}(\.\d{1,3}){3}$/u.test(hostname)) return false;

  return /\./u.test(hostname);
}

const TLD = /\.[a-z]{2,63}$/iu;

export type UrlMatch = {
  readonly start: number;
  readonly end: number;
  readonly href: string;
};

/**
 * URL-like words in `text`: `scheme://…`, `www.…`, `mailto:`, emails and
 * dotted hostnames with a real-looking TLD. Trailing punctuation is left out.
 */
export function findUrls(text: string) {
  const result: UrlMatch[] = [];
  const word = /[^\s<>"]+/gu;

  for (let m = word.exec(text); m; m = word.exec(text)) {
    let candidate = m[0];
    let start = m.index;
    // Opening brackets and quotes before the URL.
    const lead = /^[(['‘“]+/u.exec(candidate);

    if (lead) {
      candidate = candidate.slice(lead[0].length);
      start += lead[0].length;
    }

    candidate = trimTrailing(candidate);

    if (!candidate) continue;
    const href = urlHref(candidate);

    if (href) result.push({ start, end: start + candidate.length, href });
  }

  return result;
}

function trimTrailing(word: string) {
  let candidate = word;

  for (;;) {
    const last = candidate.at(-1);

    if (!last) return candidate;

    if (".,;:!?'\"’”".includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }

    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      const opens = candidate.split(open).length - 1;
      const closes = candidate.split(last).length - 1;

      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }

    return candidate;
  }
}

function urlHref(candidate: string) {
  if (
    /^(https?|ftps?):\/\/[^\s/?#]+\.[^\s]*|^(https?|ftps?):\/\/[^\s]+/iu.test(
      candidate
    )
  ) {
    return /^[a-z]+:\/\/./iu.test(candidate) && shouldAutoLink(candidate)
      ? candidate
      : null;
  }

  if (/^mailto:[^\s@]+@[^\s@]+\.[a-z]{2,}$/iu.test(candidate)) return candidate;

  if (/^[^\s@/:]+@[^\s@/:]+\.[a-z]{2,63}$/iu.test(candidate)) {
    return `mailto:${candidate}`;
  }

  if (/^[a-z][a-z0-9+.-]*:/iu.test(candidate)) return null;
  const host = candidate.split(/[/?#]/u)[0] ?? "";
  const hostname = host.split(":")[0] ?? "";

  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/iu.test(hostname) || !TLD.test(hostname)) {
    return null;
  }

  if (!shouldAutoLink(candidate)) return null;

  return `https://${candidate}`;
}
