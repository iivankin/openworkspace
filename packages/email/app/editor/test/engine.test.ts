/// <reference types="bun" />
// The engine: history grouping, asset bookmarks and reconciliation, paste,
// copy, change reporting. Inputs and expected outputs are literals.
import { describe, expect, jest, setSystemTime, test } from "bun:test";

import "./setup.ts";
import { EditorEngine } from "../engine.ts";
import type { EditorAsset, EditorAssetSource } from "../engine.ts";
import { Fragment } from "../model/node.ts";
import { StepMap, Mapping } from "../model/transform.ts";
import {
  appendOnceTransaction,
  swapBlocksTransaction,
  blocksFromHtml,
  blocksFromText,
  copySelection,
  isSpreadsheetHtml,
  pastedUrl,
  pasteTransaction,
} from "../parse/paste.ts";
import { TextSelection, caret } from "../state/selection.ts";
import { show, stateOf } from "./notation.ts";

class FakeSession implements EditorAssetSource {
  assets: EditorAsset[] = [];
  linked = new Set<string>();
  private listeners = new Set<() => void>();
  getSnapshot = () => ({ assets: this.assets, linkedAssetIds: this.linked });
  subscribe = (l: () => void) => {
    this.listeners.add(l);

    return () => void this.listeners.delete(l);
  };
  publish() {
    for (const l of this.listeners) l();
  }
}

const asset = (
  id: string,
  intent: "inline" | "attachment",
  extra: Partial<EditorAsset> = {}
) =>
  ({
    id,
    uploadId: `up-${id}`,
    filename: `${id}.png`,
    size: 10,
    intent,
    contentId: `${id}@x`,
    previewUrl: null,
    status: "uploaded",
    ...extra,
  }) satisfies EditorAsset;

/** Lets the engine's queued reconcile (a microtask) run. */
const reconciled = () => Promise.resolve();

describe("position mapping", () => {
  const rows: [number[], number, number, number][] = [
    // ranges, pos, assoc, mapped
    [[5, 0, 3], 4, 1, 4],
    [[5, 0, 3], 5, 1, 8],
    [[5, 0, 3], 5, -1, 5],
    [[5, 0, 3], 9, 1, 12],
    [[2, 4, 0], 4, 1, 2],
    [[2, 4, 0], 7, 1, 3],
    [[2, 4, 1], 6, -1, 3],
  ];

  for (const [ranges, pos, assoc, mapped] of rows) {
    test(`${JSON.stringify(ranges)} ${pos}/${assoc}`, () =>
      expect(new StepMap(ranges).map(pos, assoc)).toBe(mapped));
  }

  test("composed", () =>
    expect(
      new Mapping([new StepMap([1, 0, 2]), new StepMap([0, 1, 0])]).map(3)
    ).toBe(4));
  test("deleted", () =>
    expect(new StepMap([2, 4, 0]).mapResult(4).deleted).toBe(true));
});

describe("history", () => {
  test("fast typing is one undo step; a pause starts another", () => {
    const start = Date.now();
    setSystemTime(start);
    const engine = new EditorEngine({ html: "<p></p>" });
    engine.typeText("a");
    engine.typeText("b");
    setSystemTime(start + 1000);
    engine.typeText("c");
    setSystemTime();
    expect(engine.html()).toBe("<p>abc</p>");
    engine.undo();
    expect(engine.html()).toBe("<p>ab</p>");
    engine.undo();
    expect(engine.html()).toBe("<p></p>");
    engine.redo();
    expect(engine.html()).toBe("<p>ab</p>");
  });
  test("Enter starts a new step; undo restores the selection", () => {
    const engine = new EditorEngine({ html: "<p>ab</p>" });
    engine.state = stateOf("<p>a|b</p>");
    engine.typeText("x");
    engine.exec((s, d) => {
      d?.(s.tr.split(s.selection.from).setMeta("uiEvent", "enter"));

      return true;
    });
    engine.undo();
    expect(show(engine.state)).toBe("<p>ax|b</p>");
    engine.undo();
    expect(show(engine.state)).toBe("<p>a|b</p>");
  });
  test("Backspace right after an input rule undoes it", () => {
    const engine = new EditorEngine({ html: "<p></p>" });
    engine.typeText("-");
    engine.typeText(" ");
    expect(engine.html()).toBe("<ul><li><p></p></li></ul><p></p>");
    engine.backspace();
    expect(engine.html()).toBe("<p>- </p>");
  });
  test("1. starts a numbered list with its number", () => {
    const engine = new EditorEngine({ html: "<p></p>" });

    for (const ch of "3. x") engine.typeText(ch);
    expect(engine.html()).toBe('<ol start="3"><li><p>x</p></li></ol><p></p>');
  });
  test("loading and reconciling are not edits", async () => {
    const session = new FakeSession();
    session.assets = [asset("big", "attachment")];
    const engine = new EditorEngine({ html: "<p>a</p>", assets: session });
    session.linked = new Set(["big"]);
    session.publish();
    await reconciled();
    expect(engine.html()).toBe(
      '<p>a<span data-composer-asset="big" data-composer-asset-intent="attachment"></span></p>'
    );
    expect(engine.isUntouched()).toBe(true);
    expect(engine.history.canUndo).toBe(false);
  });
  test("an untouched mail-app body is reported as it came", () => {
    const original = {
      bodyHtml: "<div style='x'>orig</div>",
      editorHtml: null,
      bodyText: "",
      inlineAssetIds: [],
      linkedAssetIds: [],
      storedImages: [],
    };

    const engine = new EditorEngine({
      html: "<div>orig</div>",
      originalBody: original,
    });

    expect(engine.content()).toBe(original);
    engine.exec((s, d) => {
      d?.(s.tr.setSelection(new TextSelection(0 + 1, 5)));

      return true;
    });
    engine.replaceAll("Revised budget");
    expect(engine.content().editorHtml).toBe("<p>Revised budget</p>");
  });
});

describe("a signature goes below the text, once", () => {
  const signature = blocksFromHtml("<p>Sam Brooks</p><p><b>Demo</b></p>", {
    availableAssets: new Set(),
    storedImageOwners: new Set(),
  });

  const rows: [string, string | null][] = [
    ["<p>|</p>", "<p>|</p><p>Sam Brooks</p><p><strong>Demo</strong></p>"],
    [
      "<p>Best |regards,</p>",
      "<p>Best |regards,</p><p>Sam Brooks</p><p><strong>Demo</strong></p>",
    ],
    ["<p>Hi|</p><p>Sam Brooks</p><p><strong>Demo</strong></p>", null],
    ["<p>Hi|</p><p>Sam Brooks</p><p><b>Demo</b></p><p>P.S. more</p>", null],
    // The name alone isn't the signature.
    [
      "<p>|Sam Brooks</p>",
      "<p>|Sam Brooks</p><p>Sam Brooks</p><p><strong>Demo</strong></p>",
    ],
  ];

  for (const [before, after] of rows) {
    test(before, () => {
      const state = stateOf(before);
      const tr = appendOnceTransaction(state, signature);
      expect(tr && show(state.apply(tr))).toBe(after);
    });
  }
});

describe("another mailbox's signature takes the last one's place", () => {
  const blocks = (html: string) =>
    html === ""
      ? Fragment.empty
      : blocksFromHtml(html, {
          availableAssets: new Set(),
          storedImageOwners: new Set(),
        });

  const sam = "<p>Sam Brooks</p><p>Demo</p>";
  const care = "<p>Customer care</p>";

  const rows: [string, string, string, string | null][] = [
    [`<p>Hi|</p>${sam}`, sam, care, "<p>Hi|</p><p>Customer care</p>"],
    [`<p>Hi|</p>${sam}`, sam, "", "<p>Hi|</p>"],
    ["<p>Hi|</p>", "", care, "<p>Hi|</p><p>Customer care</p>"],
    ["<p>Hi|</p>", "", "", null],
    // Text under it stays under it.
    [
      `<p>Hi|</p>${sam}<p>P.S. more</p>`,
      sam,
      care,
      "<p>Hi|</p><p>Customer care</p><p>P.S. more</p>",
    ],
    // Edited or taken out, what the person made of it stays.
    ["<p>Hi|</p><p>Sam</p><p>Demo</p>", sam, care, null],
    ["<p>Hi|</p>", sam, care, null],
  ];

  for (const [before, was, now, after] of rows) {
    test(`${before} (${was} → ${now})`, () => {
      const state = stateOf(before);
      const tr = swapBlocksTransaction(state, blocks(was), blocks(now));
      expect(tr && show(state.apply(tr))).toBe(after);
    });
  }
});

describe("assets", () => {
  test("inserting files is one step; the caret goes after the image", async () => {
    const session = new FakeSession();
    const ids: string[][] = [];

    const engine = new EditorEngine({
      html: "<p>ab</p>",
      assets: session,
      onAssetIdsChange: (x) => ids.push([...x]),
    });

    engine.state = stateOf("<p>a|b</p>");
    session.assets = [asset("i", "inline"), asset("f", "attachment")];
    engine.insertAssets(session.assets);
    await reconciled();
    expect(show(engine.state)).toBe(
      '<p>a<span data-composer-asset="i" data-composer-asset-intent="inline"></span>|b</p>'
    );
    expect(engine.assetIds().sort()).toEqual(["f", "i"]);
    engine.undo();
    expect(engine.html()).toBe("<p>ab</p>");
    expect(engine.assetIds()).toEqual([]);
    engine.redo();
    expect(engine.assetIds().sort()).toEqual(["f", "i"]);
    expect(ids.at(-1)?.sort()).toEqual(["f", "i"]);
  });
  test("an attachment linked later shows a card where it was added", async () => {
    const session = new FakeSession();

    const engine = new EditorEngine({
      html: "<p>Before</p><p>After</p>",
      assets: session,
    });

    engine.dispatch(engine.state.tr.setSelection(caret(14)));
    session.assets = [asset("f", "attachment")];
    engine.insertAssets(session.assets);
    engine.dispatch(engine.state.tr.setSelection(caret(7)));
    engine.typeText("!");
    session.linked = new Set(["f"]);
    session.publish();
    await reconciled();
    expect(engine.html()).toBe(
      '<p>Before!</p><p>After<span data-composer-asset="f" data-composer-asset-intent="attachment"></span></p>'
    );
    expect(engine.text()).toBe(
      "Before!\n\nAfter\n\n[[openworkspace-attachment:up-f]]\n\n"
    );
  });
  test("remove takes the node and its bookmark in its own step", () => {
    const session = new FakeSession();
    session.assets = [asset("i", "inline")];

    const engine = new EditorEngine({
      html: '<p>a<span data-composer-asset="i" data-composer-asset-intent="inline"></span></p>',
      assets: session,
    });

    expect(engine.removeAsset("i")).toBe(true);
    expect(engine.html()).toBe("<p>a</p>");
    expect(engine.assetIds()).toEqual([]);
    engine.undo();
    expect(engine.assetIds()).toEqual(["i"]);
  });
  test("module insert: text keeps line breaks, links only web and mail", () => {
    const engine = new EditorEngine({ html: "<p></p>" });
    engine.insert({ text: "a\nb" });
    engine.insert({ link: { url: "https://e.com/x", text: "" } });
    expect(engine.html()).toBe(
      '<p>a<br>b<a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com/x">https://e.com/x</a></p>'
    );
    expect(() =>
      engine.insert({ link: { url: "javascript:alert(1)", text: "x" } })
    ).toThrow("Only web and mail addresses can be linked");
    expect(() => engine.insert({ link: { url: "nope", text: "x" } })).toThrow(
      "The link's address isn't valid"
    );
  });
  test("change reports are debounced and carry the content", () => {
    jest.useFakeTimers();
    const engine = new EditorEngine({ html: "<p></p>", reportDelay: 5 });
    const reports: string[] = [];
    engine.onChange((c) => reports.push(c.bodyText));
    engine.typeText("a");
    engine.typeText("b");
    jest.advanceTimersByTime(20);
    jest.useRealTimers();
    expect(reports).toEqual(["ab"]);
  });
});

const filter = {
  availableAssets: new Set(["cut"]),
  storedImageOwners: new Set(["usr_me"]),
};

const pasted = (html: string) => {
  const state = stateOf("<p>x|y</p>");

  return show(
    state.apply(pasteTransaction(state, blocksFromHtml(html, filter)))
  );
};

describe("paste", () => {
  const rows: [string, string][] = [
    ["<b>bold</b>", "<p>x<strong>bold|</strong>y</p>"],
    ["<p>a</p><p>b</p>", "<p>xa</p><p>b|y</p>"],
    ["<ul><li>i</li></ul>", "<p>x</p><ul><li><p>i</p></li></ul><p>|y</p>"],
    [
      '<a href="https://e.com" class="c" title="t" target="_self">l</a>',
      '<p>x<a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">l</a>|y</p>',
    ],
    [
      "see https://e.com now",
      '<p>xsee <a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">https://e.com</a> now|y</p>',
    ],
    [
      '<span data-composer-asset="cut" data-composer-asset-intent="inline"></span><span data-composer-asset="cut" data-composer-asset-intent="inline"></span><span data-composer-asset="other"></span>',
      '<p>x<span data-composer-asset="cut" data-composer-asset-intent="inline"></span>|y</p>',
    ],
    [
      '<img data-stored-owner="usr_x" data-src="https://tracker/p.gif" src="cid:a" alt="a"><img data-stored-owner="usr_me" src="cid:b" alt="b">',
      '<p>x<img data-cid="b" alt="b" title="b" data-stored-owner="usr_me">|y</p>',
    ],
    [
      "<p>a<script>alert(1)</script><img src=x onerror=alert(1)></p>",
      "<p>xa|y</p>",
    ],
    [
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><span style="font-weight:700">B</span></b>',
      "<p>x<strong>B|</strong>y</p>",
    ],
  ];

  for (const [html, out] of rows) {
    test(html, () => expect(pasted(html)).toBe(out));
  }

  test("plain text: a paragraph per non-empty line", () => {
    const state = stateOf("<p>|</p>");
    expect(
      show(
        state.apply(
          pasteTransaction(state, blocksFromText("one\n\ntwo\r\nthree", []))
        )
      )
    ).toBe("<p>one</p><p>two</p><p>three|</p>");
  });
  test("a single URL links the selection", () => {
    expect(pastedUrl(" https://e.com/a ")).toBe("https://e.com/a");
    expect(pastedUrl("two words")).toBe(null);
    expect(pastedUrl("javascript:alert(1)")).toBe(null);
  });

  const sheets: [string, boolean][] = [
    [
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td>1</td></tr></table>',
      true,
    ],
    ["<google-sheets-html-origin><table><tr><td>1</td></tr></table>", true],
    ['<meta name=Generator content="Microsoft Excel 15"><table></table>', true],
    ["<table><tr><td>1</td></tr></table>", false],
    [
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><p>no table</p>',
      false,
    ],
  ];

  for (const [html, sheet] of sheets) {
    test(`spreadsheet: ${html.slice(0, 40)}`, () =>
      expect(isSpreadsheetHtml(html)).toBe(sheet));
  }
});

describe("copy", () => {
  const session = {
    getAsset: (id: string) =>
      id === "f" ? asset("f", "attachment") : undefined,
    isLinked: () => true,
  };

  const rows: [string, string, string][] = [
    [
      "<p>[a<strong>b</strong>]c</p>",
      '<div data-ow-slice=""><p>a<strong>b</strong></p></div>',
      "ab",
    ],
    [
      "<ul><li><p>[a</p></li><li><p>b]</p></li></ul>",
      '<div data-ow-slice=""><ul><li><p>a</p></li><li><p>b</p></li></ul></div>',
      "\n\n\n\na\n\n\n\nb",
    ],
    [
      '<p>[x<span data-composer-asset="f" data-composer-asset-intent="attachment"></span>]</p>',
      '<div data-ow-slice=""><p>x<span data-composer-asset="f" data-composer-asset-intent="attachment"></span></p></div>',
      "x\n\nf.png\n\n",
    ],
  ];

  for (const [input, html, text] of rows) {
    test(input, () =>
      expect(copySelection(stateOf(input), session)).toEqual({ html, text })
    );
  }
});
