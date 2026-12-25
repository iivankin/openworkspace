/// <reference types="bun" />
// Pasting the clipboard corpus (golden.json "paste" rows, captured from
// Tiptap; the samples are synthesized from public knowledge of each app's
// clipboard HTML) into an empty editor. Rows that differ on purpose (§5.2,
// §3.23) carry their own literal expectation.
import { describe, expect, test } from "bun:test";

import "./setup.ts";
import golden from "../../../test/fixtures/editor/golden.json";
import { parseHtml } from "../parse/html.ts";
import { blocksFromHtml, pasteTransaction } from "../parse/paste.ts";
import { editorHtml } from "../serialize/html.ts";
import { EditorState } from "../state/state.ts";

const DEVIATIONS = new Map(
  Object.entries({
    // Pasted links keep only their href; form controls aren't content.
    "paste: web page (synthesized)":
      '<p>Release notes</p><p>Version 2.1 adds <a target="_blank" rel="noopener noreferrer nofollow" href="/docs/install">install docs</a>, <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/x">a link</a> and bad.</p><p>Nested <strong>strong <em>em</em></strong></p><p>npm install<br>  --save</p><ul><li><p>Fast</p></li><li><p>Small</p><ul><li><p>Nested</p></li></ul></li></ul><blockquote><p>Quoted</p><p>Loose text</p></blockquote><p>Spaces&nbsp;&nbsp;kept and collapsed</p>',
    "paste: Slack (synthesized)":
      '<p>Deploy at <strong>5pm</strong>, see <a target="_blank" rel="noopener noreferrer nofollow" href="https://status.example.com">status</a></p><p>git push<br>git tag v1</p>',
    // Word's list paragraphs become a list.
    "paste: Word (synthesized)":
      '<p><strong>Bold</strong></p><p>Plain <em>italic</em> and <u>under</u>&nbsp;</p><ul><li><p>First item</p></li><li><p>Second item</p></li></ul><p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/doc">A link</a></p><p></p>',
    // A stored image of someone else's signature isn't pasted.
    "paste: forged atoms":
      '<p>Hi <span data-composer-asset="a1" data-composer-asset-intent="inline"></span></p>',
  })
);

describe("paste corpus", () => {
  for (const c of golden.cases.filter((row) => row.kind === "paste")) {
    test(c.name, () => {
      const state = EditorState.create(parseHtml(""));

      const blocks = blocksFromHtml(c.input, {
        availableAssets: new Set(["a1"]),
        storedImageOwners: new Set(),
      });

      expect(editorHtml(state.apply(pasteTransaction(state, blocks)).doc)).toBe(
        DEVIATIONS.get(c.name) ?? c.html
      );
    });
  }
});

/** A list item as Word puts it on the clipboard. */
const wordItem = (level: number, marker: string, text: string) =>
  `<p class=MsoListParagraphCxSpMiddle style='margin-left:${level * 0.5}in;mso-add-space:auto;text-indent:-.25in;mso-list:l0 level${level} lfo1'><!--[if !supportLists]--><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><!--[endif]-->${text}<o:p></o:p></p>\n\n`;

const wordRows: [name: string, html: string, expected: string][] = [
  [
    "bullets with a nested level",
    `<p class=MsoNormal>Plan<o:p></o:p></p>\n\n${wordItem(1, "·", "Buy")}${wordItem(2, "o", "Paint")}${wordItem(2, "o", "Tape")}${wordItem(1, "·", "Sell")}<p class=MsoNormal>End<o:p></o:p></p>`,
    "<p>Plan</p><ul><li><p>Buy</p><ul><li><p>Paint</p></li><li><p>Tape</p></li></ul></li><li><p>Sell</p></li></ul><p>End</p>",
  ],
  [
    "numbers, then bullets",
    `${wordItem(1, "1.", "First")}${wordItem(2, "a)", "Part")}${wordItem(1, "2.", "Second")}${wordItem(1, "·", "Loose")}`,
    "<ol><li><p>First</p><ol><li><p>Part</p></li></ol></li><li><p>Second</p></li></ol><ul><li><p>Loose</p></li></ul><p></p>",
  ],
  [
    "a paragraph between two lists",
    `${wordItem(1, "·", "One")}<p class=MsoNormal>Then</p>${wordItem(2, "·", "Two")}`,
    "<ul><li><p>One</p></li></ul><p>Then</p><ul><li><p>Two</p></li></ul><p></p>",
  ],
];

describe("lists pasted from Word", () => {
  test.each(wordRows)("%s", (_name, html, expected) => {
    const state = EditorState.create(parseHtml(""));

    const blocks = blocksFromHtml(html, {
      availableAssets: new Set(),
      storedImageOwners: new Set(),
    });

    expect(editorHtml(state.apply(pasteTransaction(state, blocks)).doc)).toBe(
      expected
    );
  });
});
