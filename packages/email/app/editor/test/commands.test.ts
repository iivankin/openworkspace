/// <reference types="bun" />
// Commands as input → literal output tables (`|` caret, `[` `]` selection).
import { describe, expect, test } from "bun:test";

import {
  backspace,
  clearFormatting,
  deleteForward,
  enter,
  goToCell,
  insertHardBreak,
  insertText,
  liftListItem,
  selectAll,
  setLink,
  sinkListItem,
  toggleBlockquote,
  toggleList,
  toggleMark,
  unsetLink,
} from "../commands/commands.ts";
import type { Command } from "../commands/commands.ts";
import { run } from "./notation.ts";

const table = (name: string, command: Command, rows: [string, string][]) =>
  describe(name, () => {
    for (const [input, output] of rows) {
      test(input, () => expect(run(input, command)).toBe(output));
    }
  });

table("typing", insertText("x"), [
  ["<p>a|b</p>", "<p>ax|b</p>"],
  ["<p>[ab]</p>", "<p>x|</p>"],
  ["<p><strong>a|</strong></p>", "<p><strong>ax|</strong></p>"],
  [
    '<p><a href="https://e.com">link|</a></p>',
    '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">link</a>x|</p>',
  ],
  [
    '<p><a href="https://e.com">li|nk</a></p>',
    '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">lix|nk</a></p>',
  ],
  ["<p>a[b</p><p>c]d</p>", "<p>ax|d</p>"],
  ["<p>a[b</p><ul><li><p>c]d</p></li></ul>", "<p>ax|d</p>"],
  ["ALL:<table><tr><td>a</td></tr></table><p>b</p>", "<p>x|</p>"],
  [
    '<p>a^<span data-composer-asset="a1" data-composer-asset-intent="inline"></span>b</p>',
    "<p>ax|b</p>",
  ],
]);

table("typing a space autolinks", insertText(" "), [
  [
    "<p>see example.com|</p>",
    '<p>see <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">example.com</a> |</p>',
  ],
  [
    "<p>go https://e.com/x.|</p>",
    '<p>go <a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com/x">https://e.com/x</a>. |</p>',
  ],
  ["<p>ip 10.0.0.1|</p>", "<p>ip 10.0.0.1 |</p>"],
  ["<p>localhost|</p>", "<p>localhost |</p>"],
  [
    "<p>ann@example.com|</p>",
    '<p><a target="_blank" rel="noopener noreferrer nofollow" href="mailto:ann@example.com">ann@example.com</a> |</p>',
  ],
  ["<p>snake_case.py|</p>", "<p>snake_case.py |</p>"],
  ["<p>**bold**|</p>", "<p>**bold** |</p>"],
]);

table("Enter", enter, [
  ["<p>a|b</p>", "<p>a</p><p>|b</p>"],
  ["<p>|</p>", "<p></p><p>|</p>"],
  [
    "<ul><li><p>a|b</p></li></ul>",
    "<ul><li><p>a</p></li><li><p>|b</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a</p></li><li><p>|</p></li></ul><p>x</p>",
    "<ul><li><p>a</p></li></ul><p>|</p><p>x</p>",
  ],
  [
    "<ul><li><p>a</p></li><li><p>|</p></li><li><p>c</p></li></ul>",
    "<ul><li><p>a</p></li></ul><p>|</p><ul><li><p>c</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a</p><ul><li><p>|</p></li></ul></li></ul>",
    "<ul><li><p>a</p></li><li><p>|</p></li></ul><p></p>",
  ],
  [
    "<blockquote><p>a</p><p>|</p></blockquote>",
    "<blockquote><p>a</p></blockquote><p>|</p>",
  ],
  [
    "<blockquote><p>a|b</p></blockquote>",
    "<blockquote><p>a</p><p>|b</p></blockquote><p></p>",
  ],
  [
    "<table><tr><td><p>|a</p></td></tr></table>",
    '<p>|</p><table style="min-width: 25px;"><colgroup><col style="min-width: 25px;"></colgroup><tbody><tr><td><p>a</p></td></tr></tbody></table><p></p>',
  ],
  ["<p><strong>a|</strong></p>", "<p><strong>a</strong></p><p>|</p>"],
]);

table("Shift-Enter", insertHardBreak, [
  ["<p>a|b</p>", "<p>a<br>|b</p>"],
  ["<p><em>a|</em></p>", "<p><em>a<br>|</em></p>"],
]);

table("Backspace", backspace, [
  ["<p>ab|</p>", "<p>a|</p>"],
  ["<p>a👍🏽|</p>", "<p>a|</p>"],
  ["<p>a👨‍👩‍👧|</p>", "<p>a|</p>"],
  ["<p>🇫🇷🇫🇷|</p>", "<p>🇫🇷|</p>"],
  ["<p>é|</p>", "<p>|</p>"],
  ["<p>a</p><p>|b</p>", "<p>a|b</p>"],
  ["<p>|a</p>", "<p>|a</p>"],
  ["<p>a<br>|b</p>", "<p>a|b</p>"],
  [
    '<p>a<span data-composer-asset="a1" data-composer-asset-intent="inline"></span>|b</p>',
    "<p>a|b</p>",
  ],
  [
    "<ul><li><p>|a</p></li><li><p>b</p></li></ul>",
    "<p>|a</p><ul><li><p>b</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a</p></li><li><p>|b</p></li></ul>",
    "<ul><li><p>a|b</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a</p><ul><li><p>|b</p></li></ul></li></ul>",
    "<ul><li><p>a</p></li><li><p>|b</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a</p></li></ul><p>|b</p>",
    "<ul><li><p>a|b</p></li></ul><p></p>",
  ],
  ["<blockquote><p>|a</p></blockquote>", "<p>|a</p>"],
  [
    "<blockquote><p>a</p><p>|b</p><p>c</p></blockquote>",
    "<blockquote><p>a</p></blockquote><p>|b</p><blockquote><p>c</p></blockquote><p></p>",
  ],
  [
    "<blockquote><p>a</p></blockquote><p>|b</p>",
    "<blockquote><p>a|b</p></blockquote><p></p>",
  ],
  [
    "<table><tr><td><p>a</p></td><td><p>|b</p></td></tr></table>",
    '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><td><p>a</p></td><td><p>|b</p></td></tr></tbody></table>',
  ],
  ["ALL:<ul><li><p>a</p></li></ul>", "<p>|</p>"],
  ["<p>[a</p><p>b]</p>", "<p>|</p>"],
]);

table("Delete", deleteForward, [
  ["<p>|ab</p>", "<p>|b</p>"],
  ["<p>|👍🏽a</p>", "<p>|a</p>"],
  ["<p>a|</p><p>b</p>", "<p>a|b</p>"],
  ["<p>a|</p><ul><li><p>b</p></li></ul>", "<p>a|b</p>"],
  [
    "<ul><li><p>a|</p></li><li><p>b</p></li></ul>",
    "<ul><li><p>a|b</p></li></ul><p></p>",
  ],
  [
    "<table><tr><td><p>a|</p></td><td><p>b</p></td></tr></table>",
    '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><td><p>a|</p></td><td><p>b</p></td></tr></tbody></table>',
  ],
]);

table("Bold", toggleMark("bold"), [
  ["<p>[ab]</p>", "<p><strong>[ab]</strong></p>"],
  ["<p><strong>[ab]</strong></p>", "<p>[ab]</p>"],
  ["<p>[a<strong>b]</strong></p>", "<p><strong>[ab]</strong></p>"],
  [
    "<p>a[b</p><p>c]d</p>",
    "<p>a[<strong>b</strong></p><p><strong>c]</strong>d</p>",
  ],
]);

describe("stored marks", () => {
  test("bold with a caret applies to the next typed text", () => {
    const both: Command = (state, dispatch) => {
      let current = state;
      toggleMark("bold")(current, (tr) => {
        current = current.apply(tr);
      });

      return insertText("x")(current, dispatch);
    };

    expect(run("<p>a|b</p>", both)).toBe("<p>a<strong>x|</strong>b</p>");
  });
});

table("Bulleted list", toggleList("bulletList"), [
  ["<p>a|</p>", "<ul><li><p>a|</p></li></ul><p></p>"],
  [
    "<p>[a</p><p>b]</p>",
    "<ul><li><p>[a</p></li><li><p>b]</p></li></ul><p></p>",
  ],
  [
    "<ul><li><p>a|</p></li><li><p>b</p></li></ul>",
    "<p>a|</p><ul><li><p>b</p></li></ul><p></p>",
  ],
  ["<ol><li><p>a|</p></li></ol>", "<ul><li><p>a|</p></li></ul><p></p>"],
  [
    "<ul><li><p>a</p></li></ul><p>b|</p>",
    "<ul><li><p>a</p></li><li><p>b|</p></li></ul><p></p>",
  ],
  [
    "<blockquote><p>q|</p></blockquote>",
    "<blockquote><ul><li><p>q|</p></li></ul></blockquote><p></p>",
  ],
]);

table("Numbered list", toggleList("orderedList"), [
  ['<ol start="3"><li><p>a|</p></li></ol>', "<p>a|</p>"],
  [
    "<ul><li><p>a</p><ul><li><p>b|</p></li></ul></li></ul>",
    "<ul><li><p>a</p><ol><li><p>b|</p></li></ol></li></ul><p></p>",
  ],
]);

table("Tab in a list", sinkListItem, [
  [
    "<ul><li><p>a</p></li><li><p>b|</p></li></ul>",
    "<ul><li><p>a</p><ul><li><p>b|</p></li></ul></li></ul><p></p>",
  ],
  ["<ul><li><p>a|</p></li></ul>", "<ul><li><p>a|</p></li></ul>"],
  [
    "<ul><li><p>a</p><ul><li><p>x</p></li></ul></li><li><p>b|</p></li></ul>",
    "<ul><li><p>a</p><ul><li><p>x</p></li><li><p>b|</p></li></ul></li></ul><p></p>",
  ],
]);

table("Shift-Tab in a list", liftListItem, [
  [
    "<ul><li><p>a</p><ul><li><p>b|</p></li><li><p>c</p></li></ul></li></ul>",
    "<ul><li><p>a</p></li><li><p>b|</p><ul><li><p>c</p></li></ul></li></ul><p></p>",
  ],
  ["<ul><li><p>a|</p></li></ul>", "<p>a|</p>"],
]);

table("Quote", toggleBlockquote, [
  ["<p>a|</p>", "<blockquote><p>a|</p></blockquote><p></p>"],
  ["<blockquote><p>a|</p></blockquote>", "<p>a|</p>"],
  [
    "<ul><li><p>a|</p></li></ul>",
    "<blockquote><ul><li><p>a|</p></li></ul></blockquote><p></p>",
  ],
  [
    "<blockquote><p>a</p><blockquote><p>b|</p></blockquote></blockquote>",
    "<blockquote><p>a</p><p>b|</p></blockquote><p></p>",
  ],
]);

table("Clear formatting", clearFormatting, [
  ['<p>[<strong>a</strong> <a href="https://e.com">b</a>]</p>', "<p>[a b]</p>"],
  [
    "<ul><li><p>a</p></li><li><p>[b]</p></li><li><p>c</p></li></ul>",
    "<ul><li><p>a</p></li></ul><p>[b]</p><ul><li><p>c</p></li></ul><p></p>",
  ],
  ["<blockquote><p>q|</p></blockquote>", "<p>q|</p>"],
]);

table("Link", setLink("https://e.com"), [
  [
    "<p>[ab]</p>",
    '<p>[<a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">ab</a>]</p>',
  ],
  [
    "<p>a|</p>",
    '<p>a<a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">https://e.com</a>|</p>',
  ],
  [
    '<p><a href="https://old.com">o|ld</a></p>',
    '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">o|ld</a></p>',
  ],
]);

table("javascript: link is refused", setLink("javascript:alert(1)"), [
  ["<p>[ab]</p>", "<p>[ab]</p>"],
]);

table("Remove link", unsetLink, [
  ['<p><a href="https://e.com">li|nk</a> x</p>', "<p>li|nk x</p>"],
]);

table("Select all", selectAll, [
  [
    "<p>a|</p><ul><li><p>b</p></li></ul>",
    "ALL:<p>a</p><ul><li><p>b</p></li></ul>",
  ],
]);

table("Tab in a table", goToCell(1), [
  [
    "<table><tr><td>a|</td><td>b</td></tr></table>",
    '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><td><p>a</p></td><td><p>b|</p></td></tr></tbody></table>',
  ],
  [
    "<table><tr><td>a</td><td>b|</td></tr></table>",
    '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr><tr><td><p>|</p></td><td><p></p></td></tr></tbody></table><p></p>',
  ],
]);
