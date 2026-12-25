/// <reference types="bun" />
// Every case Tiptap loaded in tiptap-probe.mjs, compared with our parser and
// serializers. Rows where we deliberately differ (spec §5.2) are listed.
import { describe, expect, test } from "bun:test";

import "./setup.ts";
import golden from "../../../test/fixtures/editor/golden.json";
import { parseHtml } from "../parse/html.ts";
import { editorHtml, sentHtml } from "../serialize/html.ts";
import type { SentAsset } from "../serialize/html.ts";
import { plainText, sentAtomText } from "../serialize/text.ts";

const intentOf = (intent: string) => {
  if (intent === "inline" || intent === "attachment") return intent;
  throw new Error(`golden.json has an asset with intent ${intent}`);
};

const assets = new Map<string, SentAsset>();

for (const asset of Object.values(golden.session.assets)) {
  assets.set(asset.id, { ...asset, intent: intentOf(asset.intent) });
}

const linked = new Set(golden.session.linked);

const session = {
  getAsset: (id: string) => assets.get(id),
  isLinked: (id: string) => linked.has(id),
};

// Deliberate differences: pasted/loaded links keep only href (no class,
// title or target), spec §5.2.
const DEVIATIONS = new Map(
  Object.entries({
    links: `<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">ex</a> bad <a target="_blank" rel="noopener noreferrer nofollow" href="mailto:a@b.c">m</a> <a target="_blank" rel="noopener noreferrer nofollow" href="example.com">rel</a> noh</p>`,
  })
);

// Sent HTML says what the editor shows and Tiptap left out: an empty line,
// spaces in a row, and text that reads from the right.
const SENT_DEVIATIONS = new Map([
  ...DEVIATIONS,
  ...Object.entries({
    empty: "<p><br></p>",
    "signature opening": "<p><br></p><p>Best,<br>Ann</p>",
    "empty li": "<ul><li><p><br></p></li></ul>",
    "unsupported blocks":
      "<p>Title</p><p>Sub</p><p>code<br>&nbsp; block</p><p>div text</p><p>nested div</p>",
    table:
      '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><th><p>H</p></th><th><p>I</p></th></tr><tr><td><p>a</p></td><td colspan="2" style="text-align: right;"><p>b</p></td></tr><tr><td><p><br></p></td><td><p>w</p></td></tr></tbody></table>',
    "stored image":
      '<p><br></p><p>Ann <img alt="logo" title="logo" src="cid:sig1@x"></p>',
    rtl: '<p dir="rtl">שלום</p>',
    "inline style pre": "<p>a<br>&nbsp; b</p>",
    "empty blockquote": "<blockquote><p><br></p></blockquote>",
    "empty table cell whitespace":
      '<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><td><p><br></p></td><td><p>&nbsp;</p></td></tr></tbody></table>',
  }),
]);

// SAFETY: tiptap-probe.mjs writes every one of these fields on a "load" row.
const loads = golden.cases.filter((row) => row.kind === "load") as {
  name: string;
  input: string;
  html: string;
  plain: string;
  bodyHtml: string;
  inlineAssetIds: string[];
  linkedAssetIds: string[];
  storedImages: { ownerId: string; contentId: string }[];
}[];

describe("golden: load → editor HTML", () => {
  for (const c of loads) {
    test(c.name, () => {
      expect(editorHtml(parseHtml(c.input))).toBe(
        DEVIATIONS.get(c.name) ?? c.html
      );
    });
  }
});

describe("golden: plain text", () => {
  for (const c of loads) {
    test(c.name, () => {
      const text = plainText(parseHtml(c.input), sentAtomText(session));
      // Less what list items start with: Tiptap wrote none.
      expect(text.replaceAll(/^ *(?:-|\d+\.) /gmu, "")).toBe(c.plain);
    });
  }

  const rows: [string, string][] = [
    [
      "<p>Steps:</p><ol><li>first</li><li>second</li></ol><p>Done</p>",
      "Steps:\n\n1. first\n\n2. second\n\nDone",
    ],
    [
      '<ol start="4"><li>four<ul><li>under it</li></ul></li><li></li><li>six</li></ol>',
      "4. four\n\n  - under it\n\n6. six",
    ],
    ["<ul><li></li></ul><p>After</p>", "After"],
  ];

  for (const [html, expected] of rows) {
    test(`the marks of ${html}`, () => {
      expect(
        plainText(parseHtml(html), sentAtomText(session))
          .replaceAll(/\n{3,}/gu, "\n\n")
          .trim()
      ).toBe(expected);
    });
  }
});

/** Less the styles only sent HTML has: Tiptap wrote none. */
const plainLooks = (html: string) =>
  html
    .replaceAll("border-collapse: collapse; ", "")
    .replaceAll(
      /border: 1px solid #d5d9e2; padding: 4px 8px; vertical-align: top; ?/gu,
      ""
    )
    .replaceAll(
      / style="(?:margin: 0;|max-width: 100%; height: auto;)?"/gu,
      ""
    );

describe("sent HTML looks as it did in the editor", () => {
  const rows: [string, string, string][] = [
    [
      "a table keeps its lines",
      '<table><tr><th>Task</th><td style="text-align: right">3</td></tr></table>',
      '<table style="border-collapse: collapse; min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><th style="border: 1px solid #d5d9e2; padding: 4px 8px; vertical-align: top;"><p style="margin: 0;">Task</p></th><td style="border: 1px solid #d5d9e2; padding: 4px 8px; vertical-align: top; text-align: right;"><p style="margin: 0;">3</p></td></tr></tbody></table>',
    ],
    [
      "a list's lines stay close",
      "<p>Plan</p><ul><li>One</li><li>Two</li></ul>",
      '<p>Plan</p><ul><li><p style="margin: 0;">One</p></li><li><p style="margin: 0;">Two</p></li></ul>',
    ],
    [
      "an empty line stays, and so do spaces in a row",
      "<p>One&nbsp;&nbsp; two</p><p></p><p>Three</p>",
      "<p>One&nbsp;&nbsp; two</p><p><br></p><p>Three</p>",
    ],
    [
      "each paragraph reads from its own side",
      "<p>1. مرحبا Ann</p><p>Hello שלום</p>",
      '<p dir="rtl">1. مرحبا Ann</p><p>Hello שלום</p>',
    ],
  ];

  for (const [name, input, bodyHtml] of rows) {
    test(name, () => {
      expect(sentHtml(parseHtml(input), session).bodyHtml).toBe(bodyHtml);
    });
  }
});

describe("golden: sent HTML", () => {
  for (const c of loads) {
    test(c.name, () => {
      const sent = sentHtml(parseHtml(c.input), session);
      const expected = SENT_DEVIATIONS.get(c.name) ?? c.bodyHtml;
      expect(plainLooks(sent.bodyHtml)).toBe(expected);
      expect(sent.inlineAssetIds).toEqual(c.inlineAssetIds);
      expect(sent.linkedAssetIds).toEqual(c.linkedAssetIds);
      expect(sent.storedImages).toEqual(c.storedImages);
    });
  }
});

// Leading spaces after a <br> collapse on reload, in Tiptap too (spec §1.5).
const NOT_STABLE = new Set(["unsupported blocks", "inline style pre"]);

describe("golden: editor HTML round-trips", () => {
  for (const c of loads.filter((row) => !NOT_STABLE.has(row.name))) {
    test(c.name, () => {
      const once = editorHtml(parseHtml(c.input));
      expect(editorHtml(parseHtml(once))).toBe(once);
    });
  }
});
