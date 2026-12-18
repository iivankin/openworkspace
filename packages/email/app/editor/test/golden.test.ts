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
      expect(plainText(parseHtml(c.input), sentAtomText(session))).toBe(
        c.plain
      );
    });
  }
});

describe("golden: sent HTML", () => {
  for (const c of loads) {
    test(c.name, () => {
      const sent = sentHtml(parseHtml(c.input), session);
      const expected = DEVIATIONS.get(c.name) ?? c.bodyHtml;
      expect(sent.bodyHtml).toBe(expected);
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
