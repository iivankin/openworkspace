import { expect, test } from "bun:test";

import { textLinks } from "../../app/mail/text-links.ts";

const cases: [string, string[]][] = [
  ["See https://example.com.", ["https://example.com"]],
  ["(https://example.com)", ["https://example.com"]],
  [
    "https://en.wikipedia.org/wiki/Mercury_(planet)",
    ["https://en.wikipedia.org/wiki/Mercury_(planet)"],
  ],
  [
    "(see https://en.wikipedia.org/wiki/Mercury_(planet)).",
    ["https://en.wikipedia.org/wiki/Mercury_(planet)"],
  ],
  ["[https://example.com/a]", ["https://example.com/a"]],
  ["https://example.com/a?b=1&c=2!", ["https://example.com/a?b=1&c=2"]],
  ["'https://example.com/x'", ["https://example.com/x"]],
  ['"https://example.com/x"', ["https://example.com/x"]],
  ["<https://example.com/x>", ["https://example.com/x"]],
  ["Only a scheme: http://", []],
  ["http://.", []],
  ["HTTPS://EXAMPLE.COM/Path", ["HTTPS://EXAMPLE.COM/Path"]],
  [
    "two: http://a.example, https://b.example/c;",
    ["http://a.example", "https://b.example/c"],
  ],
];

test.each(cases)("links in %p", (text, urls) => {
  expect(textLinks(text).map((link) => link.url)).toEqual(urls);
});
