// Compact document notation for command tests: HTML with `|` for a caret,
// `[` anchor and `]` head for a selection, `^` before an atom for a node
// selection.

import type { Command } from "../commands/commands.ts";
import type { Node, TextNode } from "../model/node.ts";
import { parseHtml } from "../parse/html.ts";
import { editorHtml } from "../serialize/html.ts";
import {
  NodeSelection,
  TextSelection,
  AllSelection,
} from "../state/selection.ts";
import { EditorState } from "../state/state.ts";
import "./setup.ts";

const CARET = "";
const ANCHOR = "";
const HEAD = "";
const NODE = "";

export function stateOf(html: string) {
  const marked = html
    .replaceAll("|", CARET)
    .replaceAll("[", ANCHOR)
    .replaceAll("]", HEAD)
    .replaceAll("^", NODE);

  let doc = parseHtml(marked);
  const found: Record<string, number> = {};

  for (;;) {
    let hit: { pos: number; ch: string } | undefined;
    doc.descendants((node, pos) => {
      if (hit) return false;

      if (node.isText) {
        // SAFETY: isText holds only for TextNode instances.
        const { text } = node as TextNode;
        const i = text.search(/[-]/u);

        if (i >= 0) hit = { pos: pos + i, ch: text.charAt(i) };
      }

      return true;
    });

    if (!hit) break;
    const { pos, ch } = hit;
    found[ch] = pos;
    const { tr } = EditorState.create(doc);
    tr.delete(pos, pos + 1);
    doc = tr.doc;
  }

  const state = EditorState.create(doc);
  let { selection } = state;

  if (found[CARET] !== undefined) {
    selection = new TextSelection(found[CARET], found[CARET]);
  }

  if (found[ANCHOR] !== undefined && found[HEAD] !== undefined) {
    selection = new TextSelection(found[ANCHOR], found[HEAD]);
  }

  if (found[NODE] !== undefined) selection = new NodeSelection(found[NODE]);

  if (html.startsWith("ALL:")) selection = new AllSelection(doc.content.size);

  return new EditorState(doc, selection, null, state.bookmarks);
}

/** The document with the selection drawn back in. */
export function show(state: EditorState) {
  const { selection } = state;
  let doc: Node = state.doc;

  const insert = (pos: number, ch: string) => {
    const { tr } = new EditorState(
      doc,
      new TextSelection(pos, pos),
      null,
      new Map()
    );

    tr.insertText(ch, pos, pos);
    doc = tr.doc;
  };

  if (selection.kind === "text") {
    if (selection.empty) insert(selection.head, CARET);
    else if (selection.anchor < selection.head) {
      insert(selection.head, HEAD);
      insert(selection.anchor, ANCHOR);
    } else {
      insert(selection.anchor, ANCHOR);
      insert(selection.head, HEAD);
    }
  } else if (selection.kind === "node") insert(selection.from, NODE);

  const html = editorHtml(doc)
    .replaceAll(CARET, "|")
    .replaceAll(ANCHOR, "[")
    .replaceAll(HEAD, "]")
    .replaceAll(NODE, "^");

  return selection.kind === "all" ? `ALL:${html}` : html;
}

export function run(html: string, command: Command, times = 1) {
  let state = stateOf(html);

  for (let i = 0; i < times; i++) {
    let next = state;
    command(state, (tr) => {
      next = next.apply(tr);
    });
    state = next;
  }

  return show(state);
}
