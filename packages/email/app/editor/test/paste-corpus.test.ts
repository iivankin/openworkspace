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
