import { describe, expect, it } from "bun:test";

import { plainBody, previewLine } from "../../worker/mail/plain-body.ts";

describe("the text of HTML-only mail", () => {
  it.each([
    ["<h1>Big News</h1><p>Hello</p>", "Big News\n\nHello"],
    [
      'See <a href="https://x.example/a">the page</a>.',
      "See the page [https://x.example/a].",
    ],
    ['<a href="https://x.example">https://x.example</a>', "https://x.example"],
    [
      "<table><tr><th>Item</th><th>Price</th></tr><tr><td>Desk</td><td>$20</td></tr></table>",
      "Item Price\nDesk $20",
    ],
    [
      "<table><tr><td><p>Hello</p></td></tr><tr><td><table><tr><td>A</td><td>B</td></tr></table></td></tr></table><p>Bye</p>",
      "Hello\n\nA B\n\nBye",
    ],
    ['<img src="cid:a" alt="Logo">', ""],
  ])("%s", (html, text) => {
    expect(plainBody(null, html)).toBe(text);
  });
});

describe("the preview in a list", () => {
  it.each([
    ["Hello\n\n  there", "Hello there"],
    ["Read more [https://x.example/a] now", "Read more now"],
    ["See https://x.example/a", "See https://x.example/a"],
    ["[https://x.example/a]", "[https://x.example/a]"],
    ["Agenda [draft] for Monday", "Agenda [draft] for Monday"],
    [
      "Longer than the forty letters it is given",
      "Longer than the forty letters it is give",
    ],
    ["", ""],
  ])("%s", (text, preview) => {
    expect(previewLine(text, 40)).toBe(preview);
  });
});
