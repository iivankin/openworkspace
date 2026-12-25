import { expect, test } from "bun:test";

import { forwardHtmlContent } from "../../worker/mail/forward-html.ts";

test("a forward keeps what its sender showed", () => {
  const cases: [string, string, string, string][] = [
    [
      "a hidden preview line stays out",
      '<div style="display:none;max-height:0">Only three days left</div><div style="color:red; visibility: hidden">Hidden</div><p>Sale</p>',
      "Sale",
      "<p>Sale</p>",
    ],
    [
      "a button hidden from Outlook alone stays",
      '<a href="https://shop.example/" style="background:#355cd4;mso-hide:all">Shop now: https://shop.example/</a>',
      "Shop now: https://shop.example/",
      '<a href="https://shop.example/">Shop now: https://shop.example/</a>',
    ],
    [
      "a table keeps its lines and columns, not its colours",
      '<table border="1" style="border-collapse:collapse;color:red"><tr><td style="border:1px solid #ccc;padding:4px 8px;text-align:right;background:url(https://x.example/a.png)">3</td></tr></table>',
      "3",
      '<table border="1" style="border-collapse:collapse"><tr><td style="border:1px solid #ccc;padding:4px 8px;text-align:right">3</td></tr></table>',
    ],
  ];

  for (const [, html, text, expected] of cases) {
    expect(forwardHtmlContent(html, text)).toEqual({ html: expected, text });
  }
});

test("a forward's text names the links it doesn't have", () => {
  const cases: [string, string, string][] = [
    [
      '<a href="https://shop.example/sale">See all</a>',
      "See all",
      "See all\nSee all: https://shop.example/sale",
    ],
    [
      '<a href="mailto:ivo@crates.example">ivo@crates.example</a>',
      "Write to ivo@crates.example.",
      "Write to ivo@crates.example.",
    ],
  ];

  for (const [html, text, expected] of cases) {
    expect(forwardHtmlContent(html, text)?.text).toBe(expected);
  }
});
