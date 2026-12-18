# Rich-text editor

OpenWorkspace's own editor for the composer, signatures and auto-replies,
replacing Tiptap 3. Research and decisions: `.effect-ui-notes/editor-spec.md`.
The stored and sent HTML and the plain text are byte for byte what Tiptap
produced (golden fixtures in `test/fixtures/editor/golden.json`).

## Using it

```ts
import { EditorSession } from "./editor-session.ts";
import { RichTextEditor, richTextEditorProps } from "./rich-text-editor.ts";

// One session per composer, above the editor, so text and undo survive
// minimize and autosave can read the content after the editor unmounts.
// `assets` is the ComposerSession (getSnapshot/subscribe with assets and
// linkedAssetIds); `onAssetIdsChange` → session.setDocumentAssetIds.
export const Composer = ComposerNoDeps.pipe(
  Component.provide(
    EditorSession.layer({ assets, onAssetIdsChange, originalBody }),
    { local: true }
  )
);

// In the view:
RichTextEditor(h, {
  props: richTextEditorProps({
    label: "Message body",
    placeholder: "Write a message",
    initialHtml,
    readonly: busy,
    inserts,
  }),
  onEmit: {
    Changed: ({ html, text }) => Msg.ChangedBody({ html, text }), // 180 ms after edits, never on load
    RequestedSend: () => Msg.RequestedSendFromEditor(), // Mod-Enter
    RequestedInsertImage: () => Msg.ClickedInsertImage(), // open the image file picker
    RequestedInsert: ({ id }) => Msg.ClickedModuleInsert({ id }), // email.composerInserts entry
  },
});
```

`EditorSession` (Effect-returning unless noted):

|                                                                                                          |                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`                                                                                                | `ComposerContent`: `editorHtml`, `bodyHtml` (cid images, linked placeholders), `bodyText`, `inlineAssetIds`, `linkedAssetIds`, `storedImages`. While a mail app's body is untouched it returns `originalBody` as given. |
| `html`, `text`                                                                                           | editor HTML, plain text                                                                                                                                                                                                 |
| `flush`                                                                                                  | a pending change report now (it also flushes on blur and before Mod-Enter's `RequestedSend`)                                                                                                                            |
| `isUntouched`                                                                                            | no edit yet (loading, normalising and asset reconciliation don't count)                                                                                                                                                 |
| `focus`                                                                                                  | focus with the kept selection (deferred until the view exists)                                                                                                                                                          |
| `insertAssets(assets, pos?)`, `removeAsset(id)`, `replaceAsset(id, next)`, `assetIds`, `reconcileAssets` | uploads (§1.10): inline images as atoms, attachments as bookmarks; each insert/remove is its own undo step; reconcile before sending                                                                                    |
| `insert({ text } \| { link })`                                                                           | module insert at the selection; fails with the message to show                                                                                                                                                          |
| `insertSharedText(text)`                                                                                 | share target text, put first as an edit                                                                                                                                                                                 |
| `run(command)`, `applyLink(value)`, `toolbarState`                                                       | toolbar commands                                                                                                                                                                                                        |
| `changes`, `toolbar`, `files`                                                                            | Streams: debounced content, pressed states, files pasted/dropped on the text (`{ files, position }`)                                                                                                                    |
| `engine()`                                                                                               | the engine, synchronous (e.g. `engine().content()` in an unmount finaliser)                                                                                                                                             |

`EditorToolbar` is rendered by `RichTextEditor` (`toolbar: false` to hide it);
it can also be placed separately under the same session.

The HTML helpers work without any of this: `parseHtml`, `editorHtml`,
`sentHtml`, `plainText(doc, sentAtomText(assets))`.

## Layout

- `model/`: schema, immutable nodes with ProseMirror-style positions, slices, steps, maps, transforms
- `state/`: selection kinds, editor state, transactions, asset bookmarks, normalisation (trailing paragraph etc.)
- `parse/`: allowlist HTML parser (port of ProseMirror's DOMParser rules), link rules and URL detection, paste/copy
- `serialize/`: editor HTML, sent HTML, plain text
- `commands/`: editing commands (`(state, dispatch?) => boolean`)
- `history/`: undo with 500 ms adjacent grouping, depth 100
- `engine.ts`: per-editor engine (state + history + assets + change reports), outlives the view
- `view/`: DOM renderer (keyed by block identity, patching) and the input layer; plain TypeScript, documented at the top of `view/view.ts`
- `attach-editor.ts` (the Mount), `editor-session.ts`, `rich-text-editor.ts`, `editor-toolbar.ts`, `editor.css`
- `harness/`: a page with the editor alone; `e2e/`: Playwright on it; `test/`: unit tables

## Tests

```sh
cd packages/email/app/editor
bun test test/                           # golden fixtures, commands, engine, paste corpus
bunx playwright test -c e2e              # Chromium + WebKit (+ Firefox when installed)
bun ../../test/fixtures/editor/tiptap-probe.mjs   # regenerate golden.json (needs Tiptap installed)
```

## Deliberate differences from Tiptap (spec §5.2)

- No Markdown input or paste rules (`**x**`, `_x_`, `1. a` paste); block rules `- `, `* `, `+ `, `1. `, `> ` stay, Backspace right after undoes them.
- Links aren't inclusive at their end: typing after a link is plain text.
- Pasted or loaded links keep only `href` (no `class`, `title`, `target`; `rel` is always ours).
- Copied text has filenames, not `[[openworkspace-attachment:…]]` tokens.
- A spreadsheet's picture of a pasted table is ignored.
- Pasted stored images are kept only for owners the editor opened with; stored-image `src` is limited to our routes and `blob:`; form controls in pasted HTML are dropped.

## Known limitations / not done yet

- Not wired into the composer (mail/composer does that), nor `email.composerInserts` dialogs (the toolbar emits `RequestedInsert { id }`).
- Arrow keys across atoms are native (works in Chromium/WebKit tests; no custom handling of Chrome's skip-two-positions case).
- No visible drop caret; internal drag-move of text/atoms is implemented (custom MIME) but has no e2e test; file drops call `files` with the model position.
- Tables: Tab/Shift-Tab, Enter at the very start inserts a paragraph before a leading table; no ArrowUp escape from a leading table, no CellSelection.
- Read-back of foreign mutations replaces the changed top-level block range (minimal diff when possible); composition across blocks relies on deleting the selection first.
- Android (GBoard) and iOS dictation are handled by the documented strategy but untested (no device/emulator here); Firefox wasn't installed (disk), so it's untested.
- Undo of an asset insert after a reconciliation that showed its card restores the pre-insert document; the next reconciliation reprojects the session (no ProseMirror-style remapping of non-history steps).
