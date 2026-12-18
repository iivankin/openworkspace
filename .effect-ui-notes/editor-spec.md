# Composer rich-text editor: spec for replacing Tiptap 3 with our own editor on Effect UI

Status: research only, no editor code yet. Written 2026-12-09 against worktree
`/Users/ilyai/Documents/openplatform-effect-ui` (branch `effect-ui`, base 83d446bb),
Tiptap 3.35.2, effect 4.2.1.

Paths below are relative to `packages/email/` unless they start with `node_modules/` (the
worktree root's `node_modules/.bun/...`). `file:N` means a line number. Every HTML example
marked "(probe)" is real Tiptap output: the configuration from `composer-editor.tsx:88-105`
was rebuilt headless (jsdom + the installed Tiptap packages) and fed each input (section 1.12).

---

## 0. One-paragraph summary

The composer edits one document that is stored and sent as **HTML produced by ProseMirror's
DOMSerializer for a small schema**: `p`, `br`, `strong`, `em`, `u`,
`a[target][rel][href]`, `ul`/`ol[start][type]`/`li > p`, `blockquote`, tables
(`table[style] > colgroup > col[style]`, `tbody > tr > th|td > p`), plus two app-specific
inline atoms: `span[data-composer-asset][data-composer-asset-intent]`, for uploads, and
`img[data-cid][data-stored-owner]`, for signature/auto-reply images. Before saving or
sending, the client turns these into a second "sent" HTML (`cid:` images, linked-attachment
placeholders) and a plain-text alternative made with Tiptap's `getText` rules plus our own
serializers. The Worker never parses the editor HTML structurally. It only does string or
HTMLRewriter replacements: `cid:` lookups, `data-linked-attachment` placeholders, appending
the forwarded or quoted section, and appending a signature for API callers. Quoted originals
are **never** inside the editor: the Worker appends them at send time. So the new editor only
has to (a) parse this HTML (and arbitrary pasted/mail-app HTML) into the same schema, (b)
emit structurally identical HTML, and (c) emit plain text with the same conventions. The
recommended build: our own document model and transactions (ProseMirror-like flat positions),
our own small DOM renderer and input layer inside an Effect UI `Mount` host element, with
the engine's state in a per-composer service so it outlives the element. Effect UI renders
only the chrome (toolbar, link popover, inserts dialog, attachment list).

---

## 1. Current data format

### 1.1 Where the editor is used

| Use                             | File                                                                                           | Notes                                                                                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New message, forward            | `src/mail/compose-window.tsx:476-488`                                                          | `<ComposerEditor ref={editor} {...editorProps} shared={shared} />`, label "Message body", placeholder "Write a message" (defaults `composer-editor.tsx:76-77`) |
| Reply box                       | `src/mail/conversation-reply.tsx:491-503`                                                      | label "Reply", placeholder "Reply to everyone" / `Reply to a, b` / "Write a reply"                                                                             |
| Signature settings              | `src/settings/signature-editor.tsx:102-110` via `src/settings/rich-content-editor.tsx:144-160` | label "Your signature"; images only (attachments rejected with a toast), 1 MB per image (`rich-content-editor.tsx:119-140`)                                    |
| Auto-reply settings (2 editors) | `src/settings/auto-reply-editor.tsx:151-159`                                                   | label `Message to <audience>`                                                                                                                                  |

All four are one component, `ComposerEditor` (`src/mail/composer-editor.tsx`), with the
handle `ComposerEditorHandle` (`composer-editor.tsx:30-37`): `content()`, `assetIds()`,
`insertAssets(assets, position?)`, `reconcileAssets()`, `removeAsset(id)`, `focus()`.

### 1.2 Schema (what Tiptap is configured with)

`composer-editor.tsx:88-105`: `StarterKit.configure({ code: false, codeBlock: false, heading:
false, horizontalRule: false, strike: false, link: { openOnClick: false, defaultProtocol:
"https" } })`, `Placeholder`, `TableKit` (default options: `resizable: false`,
`cellMinWidth: 25`, `node_modules/.bun/@tiptap+extension-table@3.35.2*/.../table/table.ts:273-280`),
`ComposerAsset` (`composer-asset.tsx:146-229`), `StoredImage` (`rich-content.ts:55-128`).

StarterKit therefore still contributes (`.../starter-kit/src/starter-kit.ts:184-268`):
Document, Paragraph, Text, HardBreak, Bold, Italic, Underline, Link, Blockquote, BulletList,
OrderedList, ListItem, ListKeymap, Dropcursor, Gapcursor, UndoRedo, TrailingNode.

Resulting node and mark types (ProseMirror content expressions):

| Type                    | Kind                                                                  | Content / attrs                                                                                                     | HTML out                                                                                                                           | Parsed from                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc                     | top                                                                   | `block+`                                                                                                            | none                                                                                                                               | none                                                                                                                                                      |
| paragraph               | block                                                                 | `inline*`                                                                                                           | `<p>`                                                                                                                              | `p` (and loose inline content anywhere, wrapped)                                                                                                          |
| blockquote              | block                                                                 | `block+`, `defining`                                                                                                | `<blockquote>`                                                                                                                     | `blockquote`                                                                                                                                              |
| bulletList              | block                                                                 | `listItem+`                                                                                                         | `<ul>`                                                                                                                             | `ul`                                                                                                                                                      |
| orderedList             | block                                                                 | `listItem+`; `start` (default 1), `type` (default null)                                                             | `<ol>`, `start` only if ≠1, `type` only if set and ≠"1"                                                                            | `ol`; `type` from the `type` attr, the CSS `list-style-type` of the `ol`, or of the first `li` (Google Docs) (`.../ordered-list/ordered-list.ts:111-179`) |
| listItem                | (list child)                                                          | `paragraph block*`, `defining`                                                                                      | `<li>`                                                                                                                             | `li`                                                                                                                                                      |
| table                   | block                                                                 | `tableRow+`                                                                                                         | `<table style="min-width: Npx;"><colgroup><col style="min-width: 25px;">…</colgroup><tbody>…</tbody></table>` (`table.ts:296-319`) | `table` (`thead`/`tfoot` rows flattened into `tbody`)                                                                                                     |
| tableRow                |                                                                       | `(tableCell \| tableHeader)*`                                                                                       | `<tr>`                                                                                                                             | `tr`                                                                                                                                                      |
| tableCell / tableHeader |                                                                       | `block+`, `isolating`; `colspan`=1, `rowspan`=1, `colwidth`=null, `align`=null                                      | `<td>`/`<th>`; `colspan`/`rowspan` only when ≠1; `colwidth="a,b"` when set; `style="text-align: x;"` when align                    | `td`/`th`; empty cells get an empty paragraph                                                                                                             |
| text                    | inline                                                                |                                                                                                                     | text                                                                                                                               | text                                                                                                                                                      |
| hardBreak               | inline                                                                | `selectable: false`                                                                                                 | `<br>`                                                                                                                             | `br`                                                                                                                                                      |
| composerAsset           | inline atom                                                           | `assetId`, `intent` ("inline"/"attachment"); both `rendered: false`                                                 | `<span data-composer-asset="ID" data-composer-asset-intent="inline\|attachment"></span>`                                           | `span[data-composer-asset]`                                                                                                                               |
| storedImage             | inline atom                                                           | `ownerId`, `contentId`, `src` (display URL), `alt`; all `rendered: false`                                           | `<img data-cid="CID" alt="A" title="A" data-stored-owner="OWNER">` (`rich-content.ts:99-109`)                                      | `img[data-stored-owner]`; contentId from `data-cid` or `src="cid:…"`; src from `data-src`                                                                 |
| bold (mark)             |                                                                       |                                                                                                                     | `<strong>`                                                                                                                         | `strong`, `b` (unless `font-weight:normal`), `font-weight: bold\|bolder\|500-900`; `font-weight=400` clears it (`.../extension-bold/src/bold.tsx:65-82`)  |
| italic (mark)           |                                                                       |                                                                                                                     | `<em>`                                                                                                                             | `em`, `i` (unless `font-style:normal`), `font-style: italic`; `font-style=normal` clears it                                                               |
| underline (mark)        |                                                                       |                                                                                                                     | `<u>`                                                                                                                              | `u`, any `text-decoration` containing `underline`                                                                                                         |
| link (mark)             | priority 1000, `inclusive: true` (because autolink is on), `exitable` | `href`, `target` (default `_blank`), `rel` (default `noopener noreferrer nofollow`), `class` (null), `title` (null) | `<a target rel [class] href [title]>`                                                                                              | `a[href]` whose href passes `isAllowedUri` (`.../extension-link/src/link.ts:176-212, 322-344`)                                                            |

Everything else is dropped or flattened: `img` without `data-stored-owner` disappears,
`h1-h6`/`div`/`pre`/`section` become paragraphs (`pre` keeps its newlines as `<br>`), `hr`
disappears, and `s`/`del`/`code`/`sup`/`sub`/`span[style]` keep only their text, apart from
the bold/italic/underline style rules (probe 1.12).

**Mark nesting order** (outermost first): link, bold, italic, underline. Link has priority 1000. The rest keep their StarterKit order. Probe: `<a …>a<strong>b</strong>c</a>`,
`<strong><em><u>all</u></em></strong>`. The serializer must open marks in this order, and
adjacent text nodes that share a mark must share one element (ProseMirror's DOMSerializer
merges them).

**Link href allowlist** (`link.ts:176-212`): schemes http, https, ftp, ftps, mailto, tel,
callto, sms, cid, xmpp, or anything that doesn't look like `scheme:` (relative paths,
`example.com`, `/x`). `javascript:`, `data:`, `vbscript:` and the like are rejected on parse
(the text stays, the link is dropped) and by `setLink`. The probe shows a pasted
`<a class="x" target="_self" title="t">` keeps class, target and title. That is a leak worth
narrowing (section 5).

### 1.3 The two HTML strings and the text the composer produces

`composerContent(editor, session)` (`composer-editor-document.ts:45-109`) returns
`ComposerContent` (`composer-editor-document.ts:8-17`):

```ts
{ bodyHtml, editorHtml: string | null, bodyText, inlineAssetIds, linkedAssetIds, storedImages }
```

1. **`editorHtml`** = `editor.getHTML()`, the schema serialization above. It is saved in
   drafts so a reopened editor puts the files back where they were
   (`compose-window.tsx:224-228`, `conversation-reply.tsx:194-199`). It is `null` while the
   body still comes untouched from a mail app (1.6).
2. **`bodyHtml`** = `editorHtml` re-parsed in an **inert document**
   (`document.implementation.createHTMLDocument("")`, so `cid:` URLs are never fetched,
   `composer-editor-document.ts:47-51`), then:
   - `img[data-cid]` → `src="cid:<cid>"`, `data-cid` removed (`:55-60`);
   - each `[data-composer-asset]` (`:65-97`):
     - asset missing or not uploaded yet → removed;
     - asset sent as a link (`session.isLinked`) →
       `<span data-linked-attachment="UPLOAD_ID" data-linked-attachment-filename="NAME">NAME</span>`;
     - inline image with a contentId → `<img src="cid:CID" alt="NAME" title="NAME">`;
     - otherwise (a plain attachment) → removed;
   - `takeStoredImages` (`rich-content.ts:41-52`) strips `data-stored-owner` from
     `img[data-stored-owner]` and returns `{ ownerId, contentId }[]`.
3. **`bodyText`** = `composerPlainText(editor)` (`composer-link-text.ts:8-42`):
   - Tiptap `getText`/`getTextBetween` (`node_modules/.bun/@tiptap+core*/.../helpers/getTextBetween.ts:13-51`):
     walk every node, and **before every block node whose position is > 0 emit `"\n\n"`**.
     Container blocks count too, so a list item gives `"\n\n\n\n"` before its text (probe:
     `"\n\n\n\none"`);
   - `hardBreak` → `"\n"`;
   - link text → `label (href)` when the label's trimmed text ≠ href. Several adjacent text
     nodes under the same link (split by bold) count as one label (`composer-link-text.ts:23-39`);
   - table → rows joined by `"\n"`, cells by `"\t"`, each cell via `getText(cell)`
     (`:13-21`);
   - composerAsset (`composer-asset.tsx:200-211`): linked → `"\n\n[[openworkspace-attachment:UPLOAD_ID]]\n\n"`
     (`composer-linked-attachment-text.ts:3-12`, token `shared/mail.ts:178-180`; before upload,
     the filename); inline image → filename; plain attachment → `""`;
   - storedImage → `alt`.

`sentBody(content)` (`composer-editor-document.ts:30-39`) sends `bodyHtml` only if
`hasMessageBody` (`:20-28`): an empty editor serializes `<p></p>`, which must not count as a body.

Limits (`shared/mail.ts:133-152`): text ≤ 150,000 chars, max(bodyHtml, editorHtml) ≤ 200,000
chars. Errors are shown in the footer and block saving and sending.

**Real examples**

- Empty editor: `<p></p>` (probe).
- New message with a signature (`src/mail/signature.ts:25-43`) opens with
  `<p></p>` + the signature HTML with `{name}` filled in (escaped, `shared/signature.ts:6-15`)
  and its images as stored images.
  Editor HTML, probe: `<p></p><p>Best,<br>Ann</p>`.
  Plain text: `"\n\nBest,\nAnn"`. After typing "Z" on the first line: `"Z\n\nBest,\nAnn"`.
- Two links (e2e `test/e2e/composer-links.spec.ts:57-59`): `bodyText` must be exactly
  `"Join meeting (https://example.com/meeting)\n\nSee also: https://example.com/contact"`.
- Pasted table (e2e `test/e2e/draft-navigation.spec.ts:72-144`): `bodyHtml` contains
  `<table`, and `bodyText` contains `"Team\tApril\nSales\t1200"`.
  Probe: `<p>x</p><table …>…</table>` → `"x\n\na\tL (https://e.com)\nc\td\n\n"`.
  The final `\n\n` is the trailing paragraph (1.5).
- Draft stack test fixtures: `test/stack/drafts.test.ts:519`
  `<p>See attached<span data-composer-asset="…" data-composer-asset-intent="inline"></span></p>`;
  `:920-933` editorHtml `<p>Hi</p><p><img src="cid:LOGO" data-stored-owner="USER"></p>` with
  bodyHtml `<p>Hi</p><p><img src="cid:LOGO"></p>`. That is the older stored-image form with
  `src="cid:"` rather than `data-cid`, and both must still load.
- Unit test `test/unit/draft-attachments.test.ts:11-49`: a MIME draft's
  `<p>See photo<img src="cid:pic%40example.test"></p>` reopens as
  `<p>See photo<span data-composer-asset="photo" data-composer-asset-intent="inline"></span></p>`.

### 1.4 Plain-text compatibility constraints (who reads `bodyText`)

- The Worker uses the text as the `text/plain` part. `resolveLinkedAttachmentPlaceholders`
  replaces `[[openworkspace-attachment:ID]]` with `name: url` and then collapses `\n{3,}` to
  `\n\n` (`worker/mail/outbound-content.ts:265-327`). So the extra newlines from list
  separators disappear **on send**, but drafts store them raw.
- `holdsOnlyInitialContent` (`src/mail/draft-attachments.ts:184-194`) decides whether a new
  composer that still holds only its signature is "untouched" and so creates no draft
  (e2e `test/e2e/mail.spec.ts:994-1051`). It compares the editor's `bodyText` to
  `openingText(html)` (`draft-attachments.ts:162-176`: DOM `textContent`, with `img` → alt and
  links + `" (href)"`) **after removing all whitespace**. **Our plain-text serializer must
  agree with `openingText` apart from whitespace**: same link-suffix rule, image alt, no extra
  characters. Otherwise opening and closing a composer that has a signature will save a draft.
- `hasMessageBody` (`composer-editor-document.ts:20-28`) uses `bodyText.trim()`.
- Recommendation: keep `getText`'s `"\n\n"`-per-block rule bit-for-bit (cheap, and the
  golden fixtures in 1.12 then hold). Improving it (one `\n\n` between paragraphs, `- ` bullets)
  is allowed by every consumer above but is a separate, deliberate change.

### 1.5 Structural normalisation rules Tiptap applies (we must reproduce or deliberately change)

- **Trailing paragraph** (TrailingNode, `node_modules/.bun/@tiptap+extensions*/.../trailing-node/trailing-node.ts`):
  after any transaction, if the last top-level block is not a paragraph, `<p></p>` is
  appended. Probe: `<p>a</p><ul><li><p>one</p></li></ul>` becomes `…</ul><p></p>` after one
  edit (not on load). The same goes for tables and blockquotes. This guarantees a place to
  type after a list, table or quote.
- **List items always wrap their text in `<p>`**: `<li>one</li>` → `<li><p>one</p></li>`;
  `<li></li>` → `<li><p></p></li>`.
- **Empty table cells** get `<p></p>`.
- **Loose inline content** at block level is wrapped in `<p>`
  (`<span data-composer-asset…>` alone → `<p><span …></span></p>`; bare text → `<p>text</p>`).
- **Whitespace on parse** (not preserved): runs of spaces, tabs and newlines collapse to one
  space, and leading/trailing spaces in a block are trimmed. `&nbsp;` survives as U+00A0
  (`<p>a&nbsp;&nbsp;b</p>` round-trips). `pre` keeps whitespace and newlines (→ `<br>`).
- **Typed whitespace** is kept as ordinary spaces in the doc (`white-space: break-spaces`
  on `.ProseMirror`, `node_modules/.bun/@tiptap+core*/.../style.ts:5-12`), so `getHTML()`
  emits `a  b` with two plain spaces. Recipients' clients collapse them. That is the current
  behaviour (5.3 has an optional fix).
- **Empty paragraph** is `<p></p>`, never `<p><br></p>`. But a `<br>` loaded from HTML stays a
  hardBreak: `<p><br></p>` round-trips as `<p><br></p>`, and `<p>a<br>b<br></p>` keeps
  its trailing br (probe).
- **`dir`, `class`, `style`, `id` on blocks are dropped** (probe: `<p dir="rtl">` → `<p>`).

### 1.6 How documents are loaded

`useComposerCore` computes the opening once (`src/mail/use-composer-core.ts:37-66, 92-100`):

- **Reopened draft:** `restoredDraftHtml(draft)` (`src/mail/draft-attachments.ts:93-136`).
  The source is `draft.editorHtml ?? draft.bodyHtml ?? textHtml(draft.bodyText)`; `textHtml`
  (`:71-85`) makes a `<p>` per blank-line-separated block and `<br>` per line. Every
  `img[data-stored-owner]` or `img[src^="cid:" i]` is matched to a draft attachment (stored
  image copy by owner+contentId, or inline upload by normalised content id,
  `shared/rich-content.ts:21-35`) and replaced by `span[data-composer-asset][data-composer-asset-intent=inline]`.
  Unmatched images are removed. Assets come back via `restoredComposerAssets`
  (`draft-attachments.ts:32-68`), which **regex-scans** the HTML for `data-composer-asset="…"`
  (double quotes, browser serialization), so our serializer must keep that exact attribute
  spelling. `restoredDraftContent` (`:144-159`) makes the initial `ComposerContent`, so
  opening a draft changes nothing and doesn't save.
- **New composer:** signature HTML or `""` (above).
- **Signature/auto-reply settings:** `storedImagesHtml(saved.html, ownerId, imageUrl)`
  (`src/mail/rich-content.ts:15-35`): every `cid:` img gets `data-stored-owner` and
  `data-src=<display URL>`; any other img is removed.
- **Mail-app (JMAP) drafts with HTML only** (`editorHtml === null`): the editor loads
  `bodyHtml`, and it is lossy (tables survive, styles don't). `ComposerEditor` keeps reporting
  the **original** content (`uneditedBody`, `composer-editor.tsx:83, 204-215, 246`) until the
  first transaction that goes into history (an edit). Asset reconciliation on open uses
  `addToHistory: false` and must **not** count. e2e: `test/e2e/draft-navigation.spec.ts:758-859`
  (close, recipient change and send keep the original `bodyHtml`, `editorHtml: null`,
  `bodyText: ""`; Cmd+A, typing and closing saves `<p>Revised budget</p>`).
- **Share target** (`/share`): `shared.text` is inserted **as an edit** at position 1 (start of
  the first paragraph, before the signature) as text with `hardBreak` per newline
  (`composer-editor.tsx:230-241`, `composer-inserts.tsx:26-35`), so the composer counts as
  written. e2e `test/e2e/share-target.spec.ts:28-31`.

Initial selection is at the start of the document, so a signature-opened composer puts the
caret on the empty first line.

### 1.7 Replies and forwards: where the quoted original lives

- **Forward:** the original is **not** in the editor. The composer shows
  `ForwardedMessageNotice` above the editor (`compose-window.tsx:476-486`) and sends
  `kind: "forward", sourceEmailId, forwardedAttachmentIds`. The Worker's
  `appendForwardedMessage` (`worker/mail/outbound-content.ts:74-143`) appends
  `<section data-forwarded-message><strong>Forwarded message</strong><div>From: …</div>…ORIGINAL…</section>`
  to the note's `bodyHtml`. The original is sanitized with `sanitize-html` to a small tag set
  (`worker/mail/forward-html.ts:6-85`), or wrapped as `<pre style="white-space:pre-wrap">` when
  it is plain text. A note without HTML becomes `<pre>` too (`:141`). Not editable.
- **Reply:** no quote in the editor. The Worker adds context **only when the reply adds new
  recipients** (`worker/mail/outbound.ts:323-333`, `outgoing-context.ts:138`):
  `quotedContextHtml` = `<blockquote><pre style="white-space:pre-wrap">…</pre></blockquote>`
  (`shared/mail-html.ts:11-15`) and `> `-prefixed text (`outbound-content.ts:145-157`).
- A mail app's own reply draft may contain its quote (`blockquote type=cite`, `.gmail_quote`)
  in `bodyHtml`. Loaded into the editor it becomes an ordinary editable blockquote, and it is
  sent untouched until edited (1.6).

### 1.8 Signatures and auto-replies: storage

- Saved as `{ html, text, images: { contentId, uploadId? }[], uploadMailboxId }`
  (`src/settings/rich-content-editor.tsx:19-26, 83-117`): `html` = **bodyHtml** (cid images,
  no `data-stored-owner`), `text` = bodyText. New uploads are `{ uploadId, contentId }`; kept
  images are `{ contentId }` (only if owned by this owner).
- The Worker stores the HTML as given (`worker/mail/signature-routes.ts:51-80`). It finds
  referenced images by **substring** `html.includes("cid:" + contentId)`
  (`worker/mail/rich-content.ts:25-38`), so `src="cid:…"` must be emitted literally (inline
  content ids look like `inline-<uuid>@openworkspace.local`, `composer-session.ts:240-241`,
  and need no escaping). "Empty" means no text and no referenced image (`:33-38`).
- API/MCP callers get the signature appended server-side (`includeSignature`,
  `worker/mail/signatures.ts:86-102`). The web composer instead puts it in the editor, and
  `storedImages` tell the Worker which saved images to copy in.
- The settings editors report `content.editorHtml ?? content.bodyHtml` to the form on each
  change (`rich-content-editor.tsx:150`).

### 1.9 Where sent composer HTML is displayed again (constraints on output)

`sanitizeEmailHtml` builds `composerHtml` for showing our own sent mail in the app document
(`src/mail/sanitize-email-html.ts:388-406`) with the allowlist `COMPOSER_TAGS` /
`COMPOSER_ATTRIBUTES` (`:37-82`): a, b, blockquote, br, caption, code, div, em, i, img, li,
ol, p, pre, s, section, span, strong, table, tbody, td, tfoot, th, thead, tr, u, ul; attrs alt,
colspan, data-forwarded-message, data-mail-quote, data-linked-attachment-card, href, loading,
referrerpolicy, rel, rowspan, src, srcset, target, title. `colgroup`, `col`, `style` and
`class` are stripped on display. CSS: `.composer-message-body` (`src/mail/mail-layout.css:151` onwards),
table borders `:142-145`. **Anything new the editor emits must fit this allowlist, or it
won't show in Sent.**

### 1.10 ComposerAsset: the upload atom and its "bookmarks"

This is the most app-specific part and must be re-specified exactly.

- One `ComposerSession` per composer owns every upload (`src/mail/composer-session.ts:86-132`).
  Assets: `{ id, uploadId, filename, contentType, size, intent: inline|attachment, contentId, previewUrl, status: uploading|uploaded|error, error }`.
  The editor stores **only `assetId` and `intent`** in the document. Everything else is read
  from the session at render time (`composer-editor-document.ts:41-44`).
- **Visible nodes:** inline images, plus attachments that are linked (sent as a 30-day link
  because of size) or whose upload failed (`composer-asset-bookmarks.ts:188-191`).
  Rendering (`composer-asset.tsx:57-139`):
  - inline image, not linked: `<span class="inline-block max-w-full align-middle" data-drag-handle><img class="composer-inline-image" src=previewUrl alt=filename title=filename draggable=false></span>`;
  - linked or failed: a full-width card `span[data-linked-attachment-node][role=group][aria-label="NAME, linked attachment"]`
    with a grip icon, file icon, filename, size, status ("Uploading" with spinner / "Upload
    failed" / "30-day link") and a **Remove button** (`aria-label="Remove NAME"`,
    `contentEditable=false`) that deletes the node in its own history step (`closeHistory`).
  - asset not in the session: an empty hidden span.
- **Bookmarks** (`composer-asset-bookmarks.ts`): every asset the message holds, inline or
  not, has a bookmarked document position kept in plugin state. Positions are mapped through
  each transaction with assoc +1 (`:112-117`), added and removed by a custom history-aware
  `AssetBookmarkStep` (`:33-76`). Bookmarks of removed visible nodes are dropped unless the
  transaction says `PreserveRemoved` (`:24-27, 122-129`). So:
  - plain attachments are invisible but have a position, and **undo/redo brings them back**
    (`use-composer-core.ts:73-76`; e2e `mail.spec.ts:2386-2430`: undo removes ten added files
    in one step, then the next undo restores a removed one);
  - when preflight decides an attachment goes as a link, `reconcileComposerAssetNodes`
    (`:149-239`) **materialises a card at the bookmark position** with
    `addToHistory: false`. It also hides nodes that should no longer show (keeping their
    bookmarks) and deletes nodes whose asset is gone. e2e `mail.spec.ts:2256-2320`: an
    attachment added after "After" shows its card in the "After" paragraph once preflight
    links it, even though the person typed earlier in the document.
  - reconciliation is queued in a microtask whenever the session's `assets` or
    `linkedAssetIds` change (`:286-312`), and run synchronously before sending
    (`use-composer-submission.ts:44-57`), so what is sent is what is shown.
  - `onAssetsChanged([...bookmark keys])` → `session.setDocumentAssetIds` (`:273-284`,
    `use-composer-core.ts:219`): **the files the message holds are exactly the bookmarked
    ones**. Only these count against limits, are saved in drafts and are sent. Removing a node
    keeps the upload in the session (for undo) until the composer closes
    (`composer-session.ts:448-460`).
  - Initial bookmarks: nodes in the opening HTML where they are; other restored assets at the
    end of the document (`:250-264`).
- **Inserting** (`insertComposerAssets`, `:332-394`): one history step (`closeHistory` first).
  Inline assets get a node and a bookmark at the insertion position; attachments get a
  bookmark only. With any inline asset, the selection moves to just after the inserted atoms
  (`Selection.near(…, 1)`). The editor then scrolls into view and focuses
  (`composer-editor.tsx:248-258`). e2e checks that the caret is collapsed **directly after the
  atom** (DOM: anchorNode = the `<p>`, offset = atom index + 1) and that the atom is **not**
  node-selected (`mail.spec.ts:2023-2054`, `:2175-2207`).
- **Removing** (`removeComposerAsset`, `:396-408`): delete the visible node, or step a bookmark
  removal, both in their own history step. The attachment list's Remove calls this first and
  falls back to `session.remove` (`use-composer-core.ts:154-157`).
- **Paste filtering** (`filterPastedAssets`, `:414-443`, called in `composer-editor.tsx:146-165`):
  a pasted `composerAsset` survives only if its asset is in this session **and not currently
  in the document**, and only once. So cut and paste moves it, while copy and paste,
  cross-composer paste and forged spans are dropped. e2e `draft-navigation.spec.ts:5-70`
  (select all, cut, type, paste, the image is back and stays in the reopened draft).
- **Dragging an atom inside the editor** moves it (`draggable: true`, `data-drag-handle`). e2e
  `mail.spec.ts:2221-2225` drags a linked card to the first paragraph and expects its block
  index to change.

### 1.11 StoredImage atom

Inline atom, draggable, selectable (`rich-content.ts:55-128`). It is shown from `src` (the
signature image route `/api/mail/signature-images/OWNER/CID`, `src/mail/signature.ts:5-8`),
serialized with `data-cid` (never a `cid:` src in the live document) and `data-stored-owner`,
and its plain text is its `alt`. `composerContent` turns it into `src="cid:…"` and lists
`storedImages`. On reopening a draft it becomes a normal inline composerAsset, because the
draft holds its own copy (`draft-attachments.ts:87-136`).

### 1.12 Golden round-trip fixtures (probe output; use as unit-test table)

The probe used Tiptap 3.35.2 with exactly the composer's extensions. `IN` → `OUT` is
load-then-`getHTML()`. Lines marked _after edit_ are after one transaction (TrailingNode).

| Case                                 | IN                                                                                                                                                                                                                                                                                                       | OUT                                                                                                                                                                                                                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| empty                                | ``                                                                                                                                                                                                                                                                                                       | `<p></p>`                                                                                                                                                                                                                                                                                                         |
| text                                 | `hello`                                                                                                                                                                                                                                                                                                  | `<p>hello</p>`                                                                                                                                                                                                                                                                                                    |
| signature opening                    | `<p></p><p>Best,<br>Ann</p>`                                                                                                                                                                                                                                                                             | same                                                                                                                                                                                                                                                                                                              |
| marks                                | `<p><b>b</b> <strong>s</strong> <i>i</i> <em>e</em> <u>u</u> <s>strike</s> <code>c</code> <span style="font-weight:bold">sb</span> <span style="text-decoration:underline">su</span> <b style="font-weight:normal">gdocs</b></p>`                                                                        | `<p><strong>b</strong> <strong>s</strong> <em>i</em> <em>e</em> <u>u</u> strike c <strong>sb</strong> <u>su</u> gdocs</p>`                                                                                                                                                                                        |
| nesting                              | `<p><strong><em><u>all</u></em></strong></p>`                                                                                                                                                                                                                                                            | same                                                                                                                                                                                                                                                                                                              |
| links                                | `<a href="https://example.com" title="t" class="x" target="_self">ex</a> <a href="javascript:alert(1)">bad</a> <a href="mailto:a@b.c">m</a> <a href="example.com">rel</a> <a>noh</a>`                                                                                                                    | `<a target="_self" rel="noopener noreferrer nofollow" class="x" href="https://example.com" title="t">ex</a> bad <a target="_blank" rel="noopener noreferrer nofollow" href="mailto:a@b.c">m</a> <a target="_blank" rel="noopener noreferrer nofollow" href="example.com">rel</a> noh` (in a `<p>`)                |
| link split by bold                   | `<p><a href="https://e.com">a<b>b</b>c</a></p>`                                                                                                                                                                                                                                                          | `<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">a<strong>b</strong>c</a></p>`                                                                                                                                                                                                      |
| lists                                | `<ul><li>one</li><li><p>two</p><ul><li>nested</li></ul></li></ul><ol start="3" type="a"><li>x</li></ol><ol style="list-style-type:upper-roman"><li>r</li></ol>`                                                                                                                                          | `<ul><li><p>one</p></li><li><p>two</p><ul><li><p>nested</p></li></ul></li></ul><ol start="3" type="a"><li><p>x</p></li></ol><ol type="I"><li><p>r</p></li></ol>`                                                                                                                                                  |
| empty li                             | `<ul><li></li></ul>`                                                                                                                                                                                                                                                                                     | `<ul><li><p></p></li></ul>`                                                                                                                                                                                                                                                                                       |
| blockquote                           | `<blockquote>bare text</blockquote><blockquote><p>q</p><blockquote><p>nested</p></blockquote></blockquote>`                                                                                                                                                                                              | `<blockquote><p>bare text</p></blockquote><blockquote><p>q</p><blockquote><p>nested</p></blockquote></blockquote>`                                                                                                                                                                                                |
| unsupported blocks                   | `<h1>Title</h1><h3>Sub</h3><hr><pre>code\n  block</pre><div>div text</div><div><div>nested div</div></div>`                                                                                                                                                                                              | `<p>Title</p><p>Sub</p><p>code<br>  block</p><p>div text</p><p>nested div</p>`                                                                                                                                                                                                                                    |
| whitespace                           | `<p>  a   b  </p><p>a&nbsp;&nbsp;b</p><p>line1\nline2</p><p>tab\there</p>`                                                                                                                                                                                                                               | `<p>a b</p><p>a&nbsp;&nbsp;b</p><p>line1 line2</p><p>tab here</p>`                                                                                                                                                                                                                                                |
| br                                   | `<p>a<br>b<br></p><p><br></p><p>x<br><br></p>`                                                                                                                                                                                                                                                           | same                                                                                                                                                                                                                                                                                                              |
| table                                | `<table><tr><th>H</th><th>I</th></tr><tr><td>a</td><td colspan="2" style="text-align:right">b</td></tr><tr><td></td><td width="100">w</td></tr></table>`                                                                                                                                                 | `<table style="min-width: 50px;"><colgroup><col style="min-width: 25px;"><col style="min-width: 25px;"></colgroup><tbody><tr><th><p>H</p></th><th><p>I</p></th></tr><tr><td><p>a</p></td><td colspan="2" style="text-align: right;"><p>b</p></td></tr><tr><td><p></p></td><td><p>w</p></td></tr></tbody></table>` |
| thead                                | `<table><thead><tr><th>h</th></tr></thead><tbody><tr><td><b>x</b><br>y</td></tr></tbody></table>`                                                                                                                                                                                                        | `<table style="min-width: 25px;"><colgroup><col style="min-width: 25px;"></colgroup><tbody><tr><th><p>h</p></th></tr><tr><td><p><strong>x</strong><br>y</p></td></tr></tbody></table>`                                                                                                                            |
| assets                               | `<p>see <span data-composer-asset="a1" data-composer-asset-intent="inline"></span> and <span data-composer-asset="a2"></span></p>`                                                                                                                                                                       | `<p>see <span data-composer-asset="a1" data-composer-asset-intent="inline"></span> and <span data-composer-asset="a2" data-composer-asset-intent="attachment"></span></p>`                                                                                                                                        |
| asset at top level                   | `<span data-composer-asset="a1" data-composer-asset-intent="inline"></span>`                                                                                                                                                                                                                             | `<p><span data-composer-asset="a1" data-composer-asset-intent="inline"></span></p>`                                                                                                                                                                                                                               |
| stored image                         | `<p></p><p>Ann <img data-stored-owner="usr_1" data-src="/api/x" src="cid:sig1@x" alt="logo"></p>`                                                                                                                                                                                                        | `<p></p><p>Ann <img data-cid="sig1@x" alt="logo" title="logo" data-stored-owner="usr_1"></p>`                                                                                                                                                                                                                     |
| plain img                            | `<p>a <img src="https://e.com/x.png" alt="x"> b</p>`                                                                                                                                                                                                                                                     | `<p>a b</p>`                                                                                                                                                                                                                                                                                                      |
| linked placeholder (from a bodyHtml) | `<p>x <span data-linked-attachment="up1" …>f.pdf</span></p>`                                                                                                                                                                                                                                             | `<p>x f.pdf</p>`                                                                                                                                                                                                                                                                                                  |
| forwarded section                    | `<p>note</p><section data-forwarded-message><strong>Forwarded message</strong><div>From: a</div><pre style="white-space:pre-wrap">hi</pre></section>`                                                                                                                                                    | `<p>note</p><p><strong>Forwarded message</strong></p><p>From: a</p><p>hi</p>`                                                                                                                                                                                                                                     |
| Word                                 | `<p class=MsoNormal><b><span style='font-size:12pt;…'>Bold<o:p></o:p></span></b></p><p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span>Item</p>`                                                                                   | `<p><strong>Bold</strong></p><p>·&nbsp;&nbsp;Item</p>` (Word lists are not recognised)                                                                                                                                                                                                                            |
| Google Docs                          | `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;font-style:italic">bi</span><span style="text-decoration:underline">u</span></p><ul><li dir="ltr" style="list-style-type:disc"><p dir="ltr"><span>it</span></p></li></ul></b>` | `<p><strong><em>bi</em></strong><u>u</u></p><ul><li><p>it</p></li></ul>`                                                                                                                                                                                                                                          |
| script                               | `<p>a<script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)>b</p>`                                                                                                                                                                                                                       | `<p>ab</p>`                                                                                                                                                                                                                                                                                                       |
| rtl                                  | `<p dir="rtl">שלום</p>`                                                                                                                                                                                                                                                                                  | `<p>שלום</p>`                                                                                                                                                                                                                                                                                                     |
| markdown-looking text                | `**bold** _it_ - item`                                                                                                                                                                                                                                                                                   | `<p>**bold** _it_ - item</p>` (parse doesn't apply input rules)                                                                                                                                                                                                                                                   |
| atoms inside marks                   | `<p><strong>a<span data-composer-asset="x" data-composer-asset-intent="inline"></span>b</strong> <a href="https://e.com">l<span data-composer-asset="y" data-composer-asset-intent="inline"></span></a></p>`                                                                                             | same, with the `<a>` getting `target="_blank" rel="noopener noreferrer nofollow"`                                                                                                                                                                                                                                 |
| list last, _after edit_              | `<p>a</p><ul><li><p>one</p></li></ul>`                                                                                                                                                                                                                                                                   | `<p>Za</p><ul><li><p>one</p></li></ul><p></p>`                                                                                                                                                                                                                                                                    |

Plain text (composerPlainText) for some of them, _after inserting "Z" at the start_:
list `"\n\n\n\nZ\n\n\n\none\n\n\n\ntwo\n\nafter"`; links
`"Zsite (https://e.com) and https://e.com ab (https://e.com)"`; table
`"Zx\n\na\tL (https://e.com)\nc\td\n\n"`; blockquote `"Za\n\n\n\nq\n\n"`.
(Note "Zsite": the link mark is **inclusive**, so text typed at a link's start or end joins
the link. See 2.4.)

To regenerate or extend: rebuild the probe (jsdom + `@tiptap/core` `Editor` with the same
extensions, then `getHTML()` and the `composerPlainText` serializers) **before Tiptap is
removed from the repo**, and commit the output as a literal fixture table.

---

## 2. Every feature the composer UI exposes today

### 2.1 Toolbar (`src/mail/composer-toolbar.tsx`)

The toolbar sits below the text. In order: Bold, Italic, Underline (toggles, pressed =
`isActive`); Link (popover trigger, `data-pressed` inside a link); separator; Bulleted list,
Numbered list, Quote (toggles); Insert inline image (opens the image file input via
`onChooseInlineImage`); separator; Undo; Redo; Clear formatting; then module inserts
(2.6). Every command runs `editor.chain().focus()…`: focus comes back to the editor with its
previous selection. Tooltips repeat the labels. All are disabled while `disabled`.

Semantics to reproduce:

- **Bold/Italic/Underline** (Tiptap `toggleMark`): with a non-empty selection, if the whole
  selection already has the mark, remove it; otherwise add it to all of it. With an empty
  selection, toggle a **stored mark** for the next typed text. Pressed state: the mark is
  active at the caret (stored or inherited) or covers the whole selection.
- **Bulleted/Numbered list** (`toggleBulletList`/`toggleOrderedList`): in the same list type,
  lift the items out to paragraphs; in the other list type, switch the type; otherwise wrap
  the selected blocks into one list (one item per block).
- **Quote** (`toggleBlockquote`): wrap the selected blocks in a blockquote, or lift out if
  inside one.
- **Clear formatting**: `unsetAllMarks().clearNodes()`. Removes bold, italic, underline
  **and links** from the selection, and turns the selected blocks (list items, quotes) into
  top-level paragraphs.
- **Undo/Redo**: history (2.8).
- **Link popover** (`composer-toolbar.tsx:110-164, 192-260`): opening fills the input with
  the current link's href (`getAttributes("link").href`). Enter or Apply:
  - empty value → `extendMarkRange("link").unsetLink()` (remove the link around the caret);
  - otherwise the href is the value if it starts with `scheme:`, else `https://` + value;
    `extendMarkRange("link")` (a caret inside a link selects the whole link);
    `setLink({ href })` (refused if `isAllowedUri` fails, e.g. `javascript:`). With an
    **empty selection** the href text itself is inserted as the link label, then the link
    mark is unset so typing continues as plain text.
  - Applying returns focus to the editor (`finalFocus` false); Close/Escape returns it to the
    Link button. e2e `composer-links.spec.ts:19-46` (select a line with End, Shift+Home, apply,
    focus is back in the body; caret at a line end, apply, the URL is inserted as a link).

### 2.2 Keyboard (complete list of what is bound today)

From the extensions in `node_modules/.bun/@tiptap+*` plus `composer-editor.tsx:125-136`:

| Keys                                                                                                                                          | Action                                                                                                                                                                                                                                                                             | Source                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Mod-Enter                                                                                                                                     | **submit** (`form.requestSubmit()`), overriding HardBreak's Mod-Enter; swallowed while disabled                                                                                                                                                                                    | `composer-editor.tsx:128-133`, `use-composer-core.ts:225` |
| Enter                                                                                                                                         | new paragraph; in a list `splitListItem` (an empty item exits the list / lifts one level); in an empty quote paragraph `liftEmptyBlock` exits the quote                                                                                                                            | core keymap `keymap.ts:65-71`, list-item `:219-224`       |
| Shift-Enter                                                                                                                                   | hard break `<br>` (keeps marks)                                                                                                                                                                                                                                                    | hard-break `:115-120`                                     |
| Backspace / Mod-Backspace / Shift-Backspace                                                                                                   | undo the last input rule if right after one; empty first block of a non-paragraph → clear nodes; delete selection; `joinBackward`; `selectNodeBackward`; plus list-specific join/lift (list keymap) and blockquote split/merge (`.../extension-blockquote/src/handleBackspace.ts`) | `keymap.ts:28-62`                                         |
| Delete / Mod-Delete                                                                                                                           | delete selection; `deleteCurrentNode`; `joinForward`; `selectNodeForward`; list keymap                                                                                                                                                                                             | `keymap.ts:57-63`, list-keymap `:44-73`                   |
| Mac only: Ctrl-h, Alt-Backspace (Backspace), Ctrl-d, Ctrl-Alt-Backspace, Alt-Delete, Alt-d (Delete), Ctrl-a / Ctrl-e (to textblock start/end) |                                                                                                                                                                                                                                                                                    | `keymap.ts:86-96`                                         |
| Mod-a                                                                                                                                         | select all                                                                                                                                                                                                                                                                         | `keymap.ts:80`                                            |
| Mod-b / Mod-i / Mod-u                                                                                                                         | toggle bold / italic / underline                                                                                                                                                                                                                                                   | bold, italic, underline extensions                        |
| Mod-Shift-b                                                                                                                                   | toggle blockquote                                                                                                                                                                                                                                                                  | blockquote `:128-133`                                     |
| Mod-Shift-7 / Mod-Shift-8                                                                                                                     | toggle ordered / bullet list                                                                                                                                                                                                                                                       |                                                           |
| Mod-Alt-0                                                                                                                                     | set paragraph                                                                                                                                                                                                                                                                      | paragraph `:134-138`                                      |
| Tab / Shift-Tab                                                                                                                               | in a list: sink/lift the item; in a table: next/previous cell, Tab in the last cell adds a row; **elsewhere not handled, so focus moves** (required for keyboard users)                                                                                                            | list-item, table `:576-595`                               |
| Mod-z / Shift-Mod-z / Mod-y                                                                                                                   | undo / redo / redo                                                                                                                                                                                                                                                                 | undo-redo `:77-79`                                        |

**Not bound today:** Mod-k (no link shortcut), Mod-Shift-x/strike, Mod-e/code, headings. Cmd+click
on a link does nothing (`openOnClick: false`); a click just places the caret.

Global page shortcuts ignore events whose target `isContentEditable`
(`src/mail/mail-app-bar.tsx:57-63`). Alt+Mod+U (open original, `conversation-view.tsx:228-245`)
needs Alt, so it doesn't clash with Mod-u.

### 2.3 Input rules and paste rules (active today, through StarterKit)

- Typing at the start of a block: `- `, `+ `, `* ` → bullet list; `1. ` (any number,
  start kept) → ordered list; `> ` → blockquote. `# ` stays text, because heading is off
  (asserted in e2e `mail.spec.ts:1946-1948`).
- Inline: `**x**` / `__x__` → bold; `*x*` / `_x_` → italic. Each needs whitespace or the
  block start before it (`bold.tsx:35-50`, `italic.ts:37-52`).
- Backspace right after a rule fires undoes it (`undoInputRule`).
- Paste rules: the same `**`/`*`/`__`/`_` patterns in pasted text become marks; plain URLs in
  pasted text become links (`link.ts:500-509`); pasting a single URL **over a non-empty
  selection** links the selection (`helpers/pasteHandler.ts`); plain text that looks like
  `1. a\n2. b` becomes an ordered list (`ordered-list.ts:292-327`, plain-text paste only).
- **Autolink while typing** (`helpers/autolink.ts`): when whitespace is typed after a URL-like
  word, it becomes a link (needs `scheme://`, or a dot in the hostname; IPs and single-label
  hosts without a scheme don't qualify, `link.ts:270-292`). Spaces typed later inside
  autolinked text unlink trailing parts.
- The link mark is **inclusive** (`link.ts:250-252`): typing at the end of a link extends it.
  The toolbar and the inserts explicitly `unsetMark("link")` after inserting a link for this
  reason (`composer-toolbar.tsx:156-159`, `composer-inserts.tsx:91`).

### 2.4 Paste (`composer-editor.tsx:137-174` + ProseMirror defaults)

1. Disabled → swallowed.
2. Files in `clipboardData.files` (screenshots, Finder copies, Office): images
   (png/jpeg/gif/webp, `shared/mail.ts:164-176`) → `onAddInlineFiles` (upload, inline atom at
   the selection after the text); others → `onAddAttachmentFiles`. **Text or HTML in the
   same clipboard is inserted as well** (e2e `mail.spec.ts:2056-2084`: text/plain "Pasted
   caption" plus a PNG gives both).
3. HTML present (and Shift not held) → parsed with the schema (1.2), composer assets filtered
   (1.10). If the HTML comes from ProseMirror itself, `data-pm-slice` tells the parser the open
   depths, so a copied list item pastes as a list item.
4. Text only, or Mod-Shift-V (plain paste) → split on newline runs, **one paragraph per
   non-empty line** (blank lines collapse), carrying the marks at the caret
   (`node_modules/.bun/@tiptap+pm*/node_modules/prosemirror-view/src/clipboard.ts:44-67`).
   A single line pastes inline.
5. Paste rules from 2.3, then `replaceSelection(slice).scrollIntoView()`.
6. Safari: `Apple-converted-space` spans restored to spaces (`clipboard.ts:71`).

### 2.5 Drag and drop

- **Files dropped on the text** (`composer-editor.tsx:175-202`): the drop position is
  `posAtCoords(clientX, clientY)`; images go inline there, other files become attachments
  bookmarked there. Text and HTML drags from outside go through ProseMirror's normal drop
  (insert at the drop point).
- **Files dropped anywhere else on the form** (`use-composer-core.ts:242-282`): the
  overlay "Drop images into the message · other files attach below" shows while
  `dataTransfer.types` includes `"Files"` (`composer-editor.tsx:294-298`). Drops outside the
  text add files at the selection. Drops on `[data-composer-editor-content]` are left to the
  editor.
- **Inside the editor:** dragging a selection or an atom moves it (copy with Alt/Option on
  macOS, Ctrl on Windows). A drop cursor marks the target. e2e drags a linked card
  (`mail.spec.ts:2221-2225`).
- e2e for files dropped on the text: `mail.spec.ts:1986-2054` (after the drop the image is in
  a `<p>`, the editor has focus, the caret is right after the image and the image isn't
  node-selected).

### 2.6 Inserts from other modules (`email.composerInserts`)

`src/mail/composer-inserts.tsx`, contract `src/extensions.ts:142-163`: each extension has
`{ id, label, Icon, Component }`. One extension shows as a button; several show as a "+"
menu. Its Component opens in a dialog and calls
`insert({ text } | { link: { url, text } })`. A link is allowed only for http, https and
mailto (`:23, 41-66`), and is rejected with a toast otherwise. Text keeps its line breaks as
hard breaks (`textNodes`, `:26-35`). The content is inserted **after the dialog has
closed** and focus is back in the editor, at the selection the editor had (`:86-92`),
replacing it, followed by `unsetMark("link")`. The dialog's `finalFocus` goes to the editor
after an insert and to the trigger otherwise (`:148-153`). The dialog stops submit events from
reaching the composer form (`:159`).

### 2.7 Placeholder, focus, disabled, accessibility

- Placeholder: shown only when the **whole document is one empty paragraph** and the editor
  is editable (`is-editor-empty:first-child::before { content: attr(data-placeholder) }`,
  `composer-editor.tsx:118`). A composer with a signature shows none.
- Root attributes (`composer-editor.tsx:107-124`): `role="textbox"`, `aria-label=<label>`,
  `aria-multiline="true"`, `data-composer-editor-content`. The scrolling parent has
  `data-composer-editor-surface` (`:280-283`). Tests select by role and name ("Message body",
  "Reply", "Your signature").
- Focus:
  - Opening Reply or a reply draft from Drafts focuses `[data-composer-editor-content]` with
    `preventScroll` after scrolling the reply region into view
    (`src/mail/conversation-view.tsx:214-224`).
  - The compose window's initial focus is the Minimize button or the To field
    (`compose-window.tsx:384-430`); the body isn't auto-focused.
  - Inserting assets focuses the editor (`composer-editor.tsx:257`).
  - After toolbar commands, link Apply and inserts, focus returns to the editor with the
    saved selection.
  - Minimizing keeps the editor mounted (hidden); its text and **undo history** survive
    (e2e `mail.spec.ts:710-741`: type, minimize, restore, Mod-z removes the typed text).
- Disabled (while preflighting or submitting, `use-composer-core.ts:159, 227`):
  `setEditable(false)` without an update event (`composer-editor.tsx:218-221`),
  `pointer-events-none`, all keys, paste and drop swallowed. The placeholder hides
  (`showOnlyWhenEditable`).
- Styling (`composer-editor.tsx:108-119`, `mail-layout.css:137-145`): paragraphs have no
  margin, with 0.75rem between consecutive paragraphs; lists disc/decimal with 1.5rem
  padding; blockquote with a left border and muted text; links in the info colour,
  underlined; images max 18rem tall, rounded, with an outline when node-selected; table cells
  bordered. The caret uses the primary colour, and the gap cursor is themed.

### 2.8 Undo history

ProseMirror history (`UndoRedo`: depth 100, `newGroupDelay` 500 ms,
`node_modules/.bun/@tiptap+extensions*/.../undo-redo/undo-redo.ts:51-52`):

- Adjacent edits less than 500 ms apart group into one undo step. Fast typing undoes as one
  step (e2e `mail.spec.ts:739-740`).
- `closeHistory` forces a boundary before asset inserts and removals
  (`composer-asset-bookmarks.ts:344, 400, 406`, `composer-asset.tsx:87`). Inserting N files is
  one step (`mail.spec.ts:2425-2427`).
- Transactions marked `addToHistory: false` (asset reconciliation) are remapped into history
  without becoming undoable. Undo of an insert also removes a card that reconciliation added
  later, because `AssetBookmarkStep` wins over the doc-derived projection
  (`composer-asset-bookmarks.ts:133-140`).
- Undo restores the selection.
- Native browser undo is fully replaced: ProseMirror handles `historyUndo`/`historyRedo`
  beforeinput and Mod-z.

### 2.9 Change reporting and autosave triggers (outside the editor, but the editor must feed them)

- `onChange(content)` is debounced **180 ms** after each transaction
  (`composer-editor.tsx:211-214`). `content()` always reads the live state synchronously, even
  after the editor is gone (`use-composer-core.ts:111-132` reads the last handle in a
  try/catch).
- Autosave (`src/mail/use-draft-autosave.ts`): a save 2 s after the reported content stops
  changing (`:15, 224-229`); immediately with `keepalive` on `visibilitychange` → hidden and on
  `pagehide` (`:232-270`); on unmount (`:274-279`); `beforeunload` asks first while something
  is unsaved; explicit close → `flush()`; navigation → `beforeLeave()`. Every save reads
  `current()` (= the live `content()`), not the debounced copy. e2e:
  `draft-navigation.spec.ts:712-756` (typing during an in-flight save; closing during a save).
- Background attachment preflight runs on content changes (debounced 750 ms,
  `use-composer-attachment-preflight.ts:112-130`) and may change `linkedAssetIds`. The editor
  reconciles cards from that.
- The settings editors report HTML (`rich-content-editor.tsx:150`).

---

## 3. Edge-case catalogue for our own contenteditable editor

Each entry says **what goes wrong** and **what we do**. "Model" means our document model;
"view" means our DOM renderer; "DOM read-back" means diffing what the browser changed in one
block against the model (4.4).

### 3.1 Input events: the strategy baseline

- Use `beforeinput` as the primary channel (Chrome/Edge ≥ 60, Safari ≥ 10.1, Firefox ≥ 87;
  all in our support range). For every cancelable `inputType` we handle, `preventDefault()`,
  build a transaction from the model selection (or from `event.getTargetRanges()` when the
  browser decides the range: word deletion, autocorrect, spellcheck replacement), apply it, and
  re-render the affected blocks.
- Non-cancelable or unreliable inputs (composition, Android): let the browser mutate the
  DOM, then reconcile through DOM read-back on `input`, `compositionend` or MutationObserver
  flush.
- `keydown` only for shortcuts we own (Mod-b/i/u, Mod-Enter, Tab, Mod-z, Mod-Shift-7/8/b),
  and never while composing (3.2).

inputTypes and handling:

| inputType                                                                                                                                                                                                                                                            | Fired by                                                                                           | Cancelable                                                                           | Handling                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| insertText                                                                                                                                                                                                                                                           | typing, `page.keyboard.insertText`, Playwright `fill`, emoji picker, Windows dead keys             | yes (but see Android, 3.3)                                                           | replace the selection with text and stored marks; run input rules and autolink afterwards                                                                      |
| insertReplacementText                                                                                                                                                                                                                                                | spellcheck menu, macOS autocorrect, iOS autocorrect/predictive (Safari), Grammarly via execCommand | yes                                                                                  | target range from `getTargetRanges()`, text from `event.dataTransfer?.getData("text/plain") ?? event.data`; keep the marks of the replaced range's start       |
| insertParagraph                                                                                                                                                                                                                                                      | Enter                                                                                              | yes                                                                                  | our Enter command (split / list / quote exit)                                                                                                                  |
| insertLineBreak                                                                                                                                                                                                                                                      | Shift-Enter; also Enter in some IMEs on Safari                                                     | yes                                                                                  | hard break; ignore while composing                                                                                                                             |
| insertFromPaste / insertFromPasteAsQuotation                                                                                                                                                                                                                         | paste                                                                                              | yes, but we handle the `paste` event instead (it carries `clipboardData` everywhere) | `preventDefault` in the `paste` listener; also `preventDefault` the beforeinput                                                                                |
| insertFromDrop                                                                                                                                                                                                                                                       | drop                                                                                               | yes                                                                                  | handled in `drop`                                                                                                                                              |
| insertFromYank                                                                                                                                                                                                                                                       | macOS Ctrl-Y (kill ring)                                                                           | yes                                                                                  | insert `event.data`                                                                                                                                            |
| insertTranspose                                                                                                                                                                                                                                                      | macOS Ctrl-T                                                                                       | yes                                                                                  | swap the two graphemes around the caret using the target range, or let DOM read-back handle it                                                                 |
| insertCompositionText / deleteCompositionText                                                                                                                                                                                                                        | IME composition updates                                                                            | **no**                                                                               | DOM read-back after compositionend; don't touch the composing text node meanwhile                                                                              |
| insertFromComposition / deleteByComposition                                                                                                                                                                                                                          | Safari at composition commit/cancel                                                                | yes (Safari)                                                                         | treat like insertText / delete of the target range, or leave to read-back (simpler: read-back)                                                                 |
| deleteContentBackward / Forward                                                                                                                                                                                                                                      | Backspace / Delete, Android GBoard                                                                 | yes (desktop), unreliable on Android                                                 | our delete commands (grapheme-aware, atom-aware, block join, list/quote rules)                                                                                 |
| deleteWordBackward / Forward                                                                                                                                                                                                                                         | Alt/Ctrl+Backspace/Delete                                                                          | yes                                                                                  | target range from `getTargetRanges()` (the browser knows word boundaries for the locale)                                                                       |
| deleteSoftLineBackward / Forward, deleteHardLineBackward / Forward, deleteEntireSoftLine                                                                                                                                                                             | Cmd+Backspace (macOS), Ctrl+Shift+Backspace etc.                                                   | yes                                                                                  | target ranges; clamp to the current textblock                                                                                                                  |
| deleteByCut                                                                                                                                                                                                                                                          | cut                                                                                                | yes                                                                                  | handled in `cut` (write the clipboard, then delete)                                                                                                            |
| deleteByDrag                                                                                                                                                                                                                                                         | moving a dragged selection                                                                         | yes                                                                                  | handled in `drop` (move)                                                                                                                                       |
| historyUndo / historyRedo                                                                                                                                                                                                                                            | Edit menu, Mod-z when not caught at keydown, iOS shake, three-finger swipe                         | yes                                                                                  | run our undo/redo; always `preventDefault` so the native stack never acts                                                                                      |
| formatBold / formatItalic / formatUnderline                                                                                                                                                                                                                          | Safari/Chrome Edit menu, macOS touch bar, iOS B/I/U menu                                           | yes                                                                                  | our toggles                                                                                                                                                    |
| formatStrikeThrough, formatSuperscript, formatSubscript, formatJustify*, formatIndent/Outdent, formatRemove, formatSetBlockTextDirection, formatBackColor, formatFontColor, formatFontName, insertLink, insertOrderedList, insertUnorderedList, insertHorizontalRule | menus, extensions calling `execCommand`                                                            | yes                                                                                  | `preventDefault` and ignore, except: formatRemove → Clear formatting; insertOrderedList/UnorderedList → list toggle; formatIndent/Outdent → sink/lift in lists |
| (anything unknown)                                                                                                                                                                                                                                                   |                                                                                                    |                                                                                      | `preventDefault` if cancelable; otherwise read back                                                                                                            |

Browser gaps to plan for:

- `getTargetRanges()` returns `[]` for some inputTypes in Firefox and for composition events.
  Fall back to the model selection, or to read-back.
- Firefox fires no `beforeinput` for some deletions inside non-editable content, and uses a
  `<br>` placeholder in empty blocks. Our view always renders the placeholder itself (3.6).
- Safari ≤ 16 doesn't fire `beforeinput` for `insertReplacementText` from some autocorrect
  paths, so keep the MutationObserver read-back as a safety net for any unexplained mutation.
- Chrome Android (GBoard, Samsung): `keydown` has `key: "Unidentified"`, `keyCode: 229`.
  Most typing is composition. `beforeinput insertText` and `deleteContentBackward` can be
  ignored by the IME when cancelled, and the IME then retries or desyncs (3.3).

### 3.2 IME and composition (CJK, dead keys, accent menus)

- **Never re-render the block being composed** during `compositionstart…compositionend`. That
  includes no selection writes, no mark-wrapper changes and no placeholder toggles. Any DOM
  change under the composition kills it (Chrome commits or cancels it; Safari duplicates text).
  Queue model and view updates, such as autosave reports or session-driven reconciliation,
  until `compositionend`. Reconciliation from `ComposerSession` (1.10) must wait too.
- At `compositionstart` with a non-collapsed selection: delete the selection through the model
  **first**, render, then let the composition start. Otherwise the browser deletes across our
  block structure. Chrome fires `compositionstart` before deleting, so do it synchronously in
  that handler.
- Composition that starts **next to a mark boundary or a stored mark**: the browser picks
  which text node to extend. Before composition starts, make sure the caret sits in a text
  node carrying the intended marks (create an empty text node wrapper if a stored mark is
  pending, or a zero-width text node, removed at the end). At compositionend, assign the marks
  from the model (stored marks), not from where the browser put the text.
- Composition at a **block start / in an empty paragraph**: our empty-block placeholder
  `<br>` (3.6) must be replaced by a text node **before** composition (Chrome on macOS will
  otherwise insert text before the `<br>`, which is fine, but Safari can insert into a
  sibling).
- **Enter / Cmd+Enter / Tab / Escape during composition** confirm candidates. They must not
  run our commands. Check `event.isComposing || event.keyCode === 229`. Safari fires the
  `keydown` for Enter **after** `compositionend` with `isComposing: false`, so also ignore a
  keydown Enter within ~1 frame of compositionend on Safari (ProseMirror uses a 500 ms
  window via `compositionEndedAt`). This matters for **Mod-Enter submit**: a Japanese user
  confirming with Enter must not send or split.
- **Dead keys** (macOS Option+E then E; Windows/Linux `´` then `e`): macOS gives a
  composition (`insertCompositionText "´"` then `"é"`); Windows gives `keydown key="Dead"`
  then `insertText "é"`. Both work if we follow the rules above. Don't treat `key === "Dead"`
  as a shortcut.
- **macOS press-and-hold accent menu**: a composition with `insertReplacementText` or
  `insertCompositionText` replacing the previous character. Handle via target ranges or
  read-back.
- **Korean (Hangul)** recomposes the last syllable on every keystroke, and Backspace inside
  a composition edits the jamo (no `deleteContentBackward` beforeinput, or a non-cancelable
  one). Never handle Backspace while composing.
- **Chinese pinyin / Japanese** show long inline compositions with an underline. Selection
  changes inside the composition fire `selectionchange`; don't map them to model selection
  writes.
- **Composition across an inline atom or a hard break**: forbid it by keeping atoms as
  `contenteditable=false` elements with text nodes on both sides (3.5).
- At **compositionend**: read back the dirty text node(s), diff against the model text of the
  block (common prefix/suffix, in UTF-16 units), produce a single `replace` transaction marked
  as one history group, then re-render the block only if the DOM differs from what the
  model renders (usually it doesn't, and re-rendering would move the caret).
- Chrome sometimes fires `compositionend` **without** the final `input` (focus loss,
  toolbar click during composition). On `blur` and before running any command, force a
  read-back flush. A toolbar `mousedown` must `preventDefault` (keep focus) and flush first.
- **Undo during composition**: ignore it, or flush then undo. Never undo half a composition.

### 3.3 Android (GBoard, Samsung Keyboard, SwiftKey)

- Typing is composition-based even for Latin text: the current word is a composition, with
  suggestions underlined. `keydown` is `229`/"Unidentified" for almost everything, Enter
  included on some keyboards (`insertParagraph` beforeinput does arrive).
- Backspace may arrive as `deleteContentBackward` with a target range, as
  `deleteCompositionText` + `insertCompositionText` (shrinking the word), or as a selection
  change plus deletion. **Cancelling a `deleteContentBackward` on Android can make GBoard
  repeat or desync**. Tiptap ships a dedicated fix (`node_modules/.bun/@tiptap+core*/.../extensions/createAndroidDeletePlugin.ts`)
  that force-flushes ProseMirror's DOM observer on Android `deleteContentBackward`.
  Rule for us: on Android, **don't preventDefault** deletions **within a single text node**;
  let them happen and read back. Do preventDefault and handle ourselves only deletions that
  cross a block boundary, an atom or a mark wrapper (where native behaviour would corrupt the
  structure), then restore the DOM and selection synchronously.
- GBoard **auto-capitalisation and autocorrect** re-send the whole word: `insertCompositionText`
  covers the replaced range. Read-back handles it.
- **Enter with a pending composition** first commits (`compositionend`), then fires
  `insertParagraph`. Commit the read-back **before** applying the split.
- **Swipe/glide typing** inserts whole words plus an automatic space. A double space or a
  space before punctuation gets fixed up by deleting a character, which arrives as a
  composition change. Read-back.
- **Voice typing** (GBoard mic) inserts via composition. It can replace earlier words
  asynchronously, after compositionend. The MutationObserver safety net must catch these
  late mutations and read them back.
- Selection handles and the floating cursor (long-press space) produce plain `selectionchange`
  events. Map them DOM → model only when not composing.
- Test on a real device or an emulator. CDP emulation doesn't reproduce GBoard.

### 3.4 iOS / iPadOS Safari

- Autocorrect and predictive suggestions: `insertReplacementText`, or `insertText` with a
  target range covering the word, sometimes after a `deleteContentBackward`. Smart punctuation
  (double space → ". ", straight → curly quotes) arrives as replacements. Handle by target
  ranges, and read back as a fallback.
- **Dictation** inserts text as a composition (or `insertText`) and can **revise already
  inserted text seconds later** with no `beforeinput` (Safari < 17), or with
  `insertReplacementText`. It also inserts U+FFFC object replacement characters while
  listening on some versions. Read-back must strip U+FFFC.
- The B/I/U callout menu sends `formatBold` and friends (3.1). Shake to undo and three-finger
  swipe send `historyUndo`/`historyRedo`.
- **The keyboard opens only from focus inside a user gesture.** Programmatic `focus()` from a
  timer or after an await doesn't open it. Opening Reply on iOS should focus in the click
  handler's synchronous path (the current code focuses in an effect, so iOS shows the caret
  without the keyboard; parity is acceptable, improvement optional).
- Scroll into view: the visual viewport shrinks under the keyboard. Use
  `window.visualViewport` to keep the caret above the keyboard inside our own scroll container
  (`[data-composer-editor-surface]`). `scrollIntoView` on a range (via a temporary span or
  `range.getBoundingClientRect()`) after each transaction, but only if the caret is outside
  the visible area minus a margin.
- **Text loupe and selection handles**: no special handling, as long as we don't re-render
  during selection.
- iOS doesn't fire `keydown` for most virtual-keyboard input. Never depend on keydown for text.

### 3.5 Inline non-editable atoms (inline image, linked card, stored image)

- Render each atom as `<span contenteditable="false" data-atom=…>`, wrapping the image or the
  card. Never put the caret inside it. A DOM selection that lands inside (click on the card,
  triple-click) maps to the position before or after the atom (whichever side is nearer to
  the point), or to a node selection when the atom itself was clicked.
- **Caret before or after an atom at a block's start or end**: Chrome and Safari can't place
  a caret after a trailing `contenteditable=false` element, or before a leading one. Render a
  text anchor on each side that lacks one: an empty text node won't do in Chrome, so use
  ProseMirror's trick of an `<img class="separator">` (zero size, inline) **plus a trailing
  `<br>`** after an atom at the line end, and/or a zero-width text node. Strip anchors from
  read-back and never let them into the model. e2e requires the caret **directly after** an
  inserted atom (`mail.spec.ts:2026-2054`). The current assertion checks DOM
  `anchorNode === <p>` and `anchorOffset === index + 1`. Our view may legitimately place it in
  a following anchor text node at offset 0, in which case the test is rewritten to check the
  model position (via a test hook) or caret geometry.
- **Arrow keys** across an atom: Chrome sometimes skips two positions or gets stuck at an
  atom between two text nodes. Handle ArrowLeft/Right ourselves when the next grapheme is an
  atom: move the model selection across it in one step and render the selection. Shift+Arrow
  extends across it.
- **Backspace/Delete next to an atom** deletes the whole atom in one step (a normal edit,
  undoable; the session keeps the upload).
- **Node selection**: clicking an atom selects it (outline). Typing replaces it, Delete
  removes it, copy copies it (then paste filtering applies), and dragging moves it.
- **Remove button inside the card**: a real `<button>` in a `contenteditable=false` subtree.
  Our mousedown/selection handlers must ignore events whose target is inside an atom's
  interactive controls. The button handles its click itself (removal in its own history step).
  Keyboard: today the button is a normal focusable `<button>`, so Tab from the editor reaches
  it. Keep that (parity, and screen-reader users need a way to remove a card), and also let
  Delete/Backspace remove a node-selected atom. When the button has focus, keys must not
  reach the editor's handlers (check `event.target` is inside an atom's controls).
- Atoms must be `draggable` (the drag handle is the whole atom). Use the HTML5 DnD
  `dragstart` with a custom MIME type carrying the atom's position, so a drop inside the
  editor is a model move; a drop outside carries text/plain of the atom's plain text.
- The atom DOM is **owned by its node view** (image, or card driven by the session). The view
  re-renders atoms when session data changes (status, previewUrl, linked) **without
  touching the surrounding text nodes**, and never during composition.
- `img` inside the editor: `draggable=false` on the img itself (the wrapper is the drag
  handle), and `alt`/`title` = filename (e2e locates `img[alt="pixel.png"]`, `getByRole("img", { name })`).

### 3.6 Empty blocks, trailing `<br>`, whitespace and nbsp

- An empty paragraph or list-item paragraph must have height and accept the caret: render
  `<p><br data-placeholder></p>`. A trailing hardBreak at the end of a paragraph
  (`<p>a<br></p>`) needs an **extra** placeholder `<br>` after it, or the second line has no
  height. Placeholder brs are never part of the model, and read-back ignores them.
- Typing into an empty block: the browser inserts the text before or in place of the `<br>`.
  With beforeinput-first we insert it ourselves and re-render the block.
- Whitespace: style the root `white-space: break-spaces` (or `pre-wrap`), so typed spaces are
  ordinary U+0020 in the DOM and the model, consecutive spaces show, and trailing spaces are
  visible. Don't convert to nbsp in the model.
  - Parsing external HTML: collapse whitespace like a browser (1.5). `pre` and
    `white-space: pre*` sources keep newlines → hard breaks.
  - Read-back: browsers sometimes write U+00A0 for a typed space (Chrome at the end of a text
    node without pre-wrap, Safari on paste). With break-spaces this mostly doesn't happen.
    Model U+00A0 stays U+00A0 (round-trip of loaded `&nbsp;`). Don't normalise.
- Serialization: emit text as-is (`a  b`). Optional improvement in 5.3.
- Tab characters are never typed (Tab is navigation). A pasted `\t` in plain text becomes a
  space when parsing HTML, but stays as `\t` in plain-text paste. Keep it.

### 3.7 Selection mapping model ↔ DOM

- Model positions: flat integers (ProseMirror-style, 4.1). Each rendered DOM node keeps a
  back-pointer (WeakMap DOM node → view descriptor with its model start and size).
- DOM → model: for `(node, offset)`:
  - in a text node: descriptor start + offset, with offset counted in UTF-16 units; clamp out
    of the middle of a surrogate pair;
  - in an element: map via the child at that offset (or the end of the previous child);
  - inside an atom subtree: before or after the atom;
  - on a placeholder `<br>`, separator img or zero-width anchor: the nearest model boundary;
  - outside the editor root: ignore.
- Model → DOM: find the descriptor for the position, then the text node and offset. For a
  position between two inline nodes, prefer the end of the previous text node when the stored
  marks match it, else the start of the next. This decides which marks typing inherits in
  browsers that read the DOM (composition).
- Write the DOM selection only when it differs from the current one (compare mapped
  positions), and **never during composition**. Writing an identical selection resets the
  Safari IME and the iOS autocorrect state.
- `selectionchange` is document-level and async. Ignore it while we are writing a selection
  (a flag cleared on the next `selectionchange`) and while composing. Firefox fires it late
  after a click; Safari doesn't fire it for programmatic changes in some versions.
- Selection kinds: TextSelection (anchor, head; backwards selections preserved), NodeSelection
  (an atom), AllSelection (Mod-a: whole doc, including a table at either end), and table
  CellSelection (optional; we can drop it, see 3.21).
- **Selection while blurred**: keep it in the model. On focus by keyboard or `focus()`,
  restore it. On focus by mouse, let the click decide. Toolbar buttons must not take focus
  (mousedown preventDefault) so the DOM selection survives. Popovers and dialogs (link,
  inserts) do take focus, so commands from them use the model selection.
- **Triple-click** selects a paragraph; in Chrome the DOM selection then **ends at the start
  of the next block**. Map that to the end of the clicked block, or replacing it would join
  blocks. Double-click word selection is native.
- Shift+click and drag-select across atoms and table cells: map both ends independently.
- Read the selection after the browser handles native caret movement (arrows, Home/End,
  PageUp/Down, word jumps): let these happen natively and pick up `selectionchange`. Handle
  natively broken cases ourselves (atoms, 3.5; gapcursor-like spots before or after a table,
  3.21).

### 3.8 Select all then type / delete

- Mod-a → AllSelection over the doc. Typing replaces everything with one paragraph holding
  the text. e2e `draft-navigation.spec.ts:851-858` expects `<p>Revised budget</p>` after
  Mod-a and typing over an HTML-only draft that was a table. Delete or Backspace leaves
  `<p></p>`.
- Native select-all in a contenteditable can stop at a leading or trailing atom or table.
  Handle Mod-a ourselves (and `selectAll` from the Edit menu, which arrives as a
  `selectionchange` covering the root, mapped to AllSelection).
- Everything deleted → clear block types (Tiptap's clearDocument rule, `keymap.ts:106-140`):
  the doc becomes `<p></p>`, never an empty list or quote.

### 3.9 Lists

- Enter in a non-empty item: split the item at the caret (marks carry over). Enter in an
  **empty** item: nested → lift one level; top-level → leave the list as a paragraph after it
  (splitting the list if items follow).
- Backspace at the start of an item: first item of a top-level list → lift it to a paragraph;
  otherwise join with the previous item (the text goes to the end of the previous item's last
  textblock, and nested children follow it). Backspace at the start of a paragraph right after
  a list joins into the last item. Match `ListKeymap`
  (`node_modules/.bun/@tiptap+extension-list*/.../keymap/listHelpers/handleBackspace.ts`).
- Delete at the end of an item joins the next item, or the next block, into it.
- Tab → sink (the item becomes a child of the previous item; impossible for the first item, so
  then it is a no-op, **consumed** so focus doesn't leave). Shift-Tab → lift (top-level → leave
  the list). With a range spanning items, act on all of them. Outside lists and tables, Tab is
  not consumed.
- List type switch on a nested list changes only the innermost list containing the selection.
- `ol start` and `type` are preserved. Renumbering is visual (CSS).
- Pasted list into a list: items merge at the caret's level. Pasted paragraphs into an item:
  the first goes into the current item and the rest become items (ProseMirror "open slice"
  behaviour). Keep it simple: paste of block content into an item splits the item and inserts
  the blocks as items.
- Input rules `- ` and `1. ` at a block start (2.3); Backspace right after undoes them.
- An empty list (all items deleted) must not remain. Doc-level normalisation drops empty lists.

### 3.10 Blockquote

- Enter on an empty last paragraph inside a quote → lift it out (exit the quote). Enter in the
  middle → split inside the quote.
- Backspace at the start of the first paragraph in a quote → lift it out. At the start of a
  later paragraph in the quote → split the quote around it and lift it
  (`handleBackspace.ts:19-48`). A paragraph right after a quote, Backspace at its start →
  merge its text into the quote's last paragraph (`:49-79`).
- Nested quotes stay (from loaded mail). Toggle acts on the innermost.
- A quote at the end of the doc gets a trailing `<p></p>` (TrailingNode), so there is always
  a way out.

### 3.11 Links

- Link toolbar semantics (2.1). Optional Mod-k opens the popover (new, cheap, conventional).
- Autolink on typing whitespace after a URL-like word, and on paste (2.3). Use one URL
  detector (`linkifyjs` is what Tiptap uses; a small regex-based detector plus the
  `shouldAutoLink` rules in `link.ts:270-292` is enough: needs a scheme, or a dotted hostname
  that isn't an IPv4). Autolinked hrefs get the default protocol (`https`, from
  `defaultProtocol`) when there is no scheme. Trailing punctuation (`.`, `,`, `)`, `!`, `?`)
  is excluded.
- Inclusive link mark: typing at the end of a link extends it (current behaviour; part of
  what autolink depends on). **Recommendation:** make links non-inclusive at the end, so
  typing after a link is plain text, but keep autolink re-scanning the word. It is less
  surprising and removes the `unsetMark("link")` workarounds. Only `bodyText` link labels
  change, and only when someone types right after a link.
- Removing a link: empty value in the popover, or Clear formatting.
- Cmd/Ctrl+click: today nothing. Optional: open in a new tab with `noopener`. Plain click
  only places the caret.
- Link hover or popover showing the href: not present today. Skip.
- href validation: the same allowlist as `isAllowedUri`. Reject `javascript:`, `data:`,
  `vbscript:` and `file:` everywhere (paste, typing in the popover, inserts). The popover's
  scheme detection is `^[a-z][a-z0-9+.-]*:` (`composer-toolbar.tsx:143-145`). Note
  `localhost:3000` is treated as a scheme (current behaviour; keep it, or prepend https when
  the "scheme" isn't in the allowlist).
- Marks on atoms: today inline atoms **do** carry marks (ProseMirror's default for inline
  nodes). Probe: `<p><strong>a<span data-composer-asset="x" …></span>b</strong> <a href="https://e.com">l<span data-composer-asset="y" …></span></a></p>`
  round-trips unchanged, so an inline image inside a link is sent as `<a><img src="cid:…"></a>`
  (a clickable image) and an atom inside bold text keeps the `<strong>` unbroken.
  **Decision:** keep marks on atoms (parity, and the serializer's mark-run logic then treats
  atoms like text). Hard breaks carry marks too (`keepMarks`).

### 3.12 Copy, cut, paste, drop (sanitize to our schema)

- **Copy out:** write `text/html` (our serialization of the selected slice, with a
  `data-ow-slice="openStart openEnd"` marker on the first element so that pasting back into
  our editor restores list or quote depth) and `text/plain` (our plain-text serializer,
  **minus** linked-attachment tokens: use filenames, not `[[openworkspace-attachment:…]]`.
  Today's clipboard text leaks the token, because Tiptap's clipboardTextSerializer uses
  `renderText`). Also consider `application/x-ow-editor+json` with the model slice, for
  lossless internal paste (asset atoms keep their ids, and paste filtering still applies).
- **Cut:** copy, then delete as one history step.
- **Paste routing order:** disabled → swallow; files → uploads (2.4); our own MIME/JSON →
  model slice; `text/html` (unless plain paste, i.e. Shift held at paste time; track Shift via
  keydown, as ProseMirror does) → HTML sanitizer/parser → slice; `text/plain` → paragraphs per
  line (2.4), with marks at the caret; then autolink and paste rules, then filter composer
  assets (1.10), then replace the selection.
- **HTML parsing must be schema-driven and inert:** parse with `DOMParser` (no script
  execution, no image loading) or `document.implementation.createHTMLDocument`, walk the tree
  and build model nodes from an allowlist (1.2 rules). **Never assign untrusted HTML to the
  live document's innerHTML**, not even transiently. Ignore `<head>`, `<style>`, `<script>`,
  `<template>`, comments, `<o:p>`, `<xml>`, `<meta>`, `<title>`, conditional comments, and
  `<!--StartFragment-->` markers.
- **Sources to test** (fixtures from real clipboards; capture them once with a small page
  that dumps `clipboardData` types):
  - Word (Windows/macOS): `class=MsoNormal`, `mso-list` paragraphs (lists arrive as
    paragraphs with bullet glyphs in `mso-list:Ignore` spans; Tiptap doesn't convert them;
    optional improvement: recognise `mso-list:l0 levelN` → nested lists and drop the
    `Ignore` spans), `<o:p>`, `font-weight:bold` spans, and image files in
    `clipboardData.files` with `file:///` img srcs in the HTML.
  - Outlook (Windows/web): Word HTML plus `<div>`-wrapped lines and `<br>`. Outlook web uses
    `<div>` per line, so each div becomes a paragraph (spacing increases: today's behaviour).
  - Google Docs: the `<b style="font-weight:normal" id="docs-internal-guid-…">` wrapper
    (must NOT become bold), spans with `font-weight:700`, `font-style:italic`,
    `text-decoration:underline`, `<p dir="ltr">`, lists with `list-style-type` on `li`,
    `<br>` between paragraphs, and images as remote `googleusercontent` srcs (dropped; no file
    in the clipboard).
  - Google Sheets / Excel / Numbers: `<table>` with `<td>` styles, `<colgroup>`. **Excel and
    Numbers also put a PNG of the range in `clipboardData.files`.** Today the table is
    inserted **and** the PNG is uploaded inline. Improvement: when the HTML has a `<table>`
    and comes from a spreadsheet (`<meta name=Generator content="Microsoft Excel">`,
    `xmlns:x="urn:schemas-microsoft-com:office:excel"`, Numbers/Sheets markers), ignore the
    image file.
  - Web pages: arbitrary nesting, `div`s, `span` styles, `h1-h6` → paragraphs (bold? Tiptap
    loses the bold; optional: headings → bold paragraphs), `pre`/`code`, `img` (dropped),
    `a` with relative hrefs (kept as-is; consider resolving against nothing, i.e. dropping
    relative hrefs, since a relative link in an email is useless), `<br>` inside inline
    elements, `&nbsp;` runs.
  - Apple Mail / macOS Notes / TextEdit: `Apple-converted-space`, `Apple-interchange-newline`
    (a trailing `<br class="Apple-interchange-newline">` means "end with a new block"; drop it).
  - Slack, Teams: `<span>`-heavy HTML with `data-stringify-*`; code blocks as `pre` → lines.
  - Plain text with Markdown: not converted (today only the `**`/`*`/`_` paste rules and
    `1. ` lists apply). Recommendation: drop the inline Markdown paste rules (snake_case and
    `*footnote*` pasted from code or plain mail get mangled); keep URL linkification.
  - Our own Sent messages (reader HTML): `section[data-forwarded-message]`,
    `span[data-linked-attachment-card]` with a link: becomes paragraphs and links (fine).
- **Drop:** files → uploads at `posAtCoords` (our implementation:
  `document.caretPositionFromPoint` (Firefox) / `caretRangeFromPoint` (Chrome/Safari) →
  DOM point → model position; over an atom → before or after it). Text or HTML from outside
  → insert at the point. Internal drag → move (delete the source range, map the target
  position through the deletion, insert), one history step. Alt/Ctrl → copy. Show our own
  drop caret (a positioned element) during `dragover`. Dragging into a `contenteditable=false`
  card must resolve to before or after it.

### 3.13 Undo/redo and native history interference

- Our history: an undo stack of inverted steps, plus selection before and after. Grouping:
  merge into the previous group if less than 500 ms passed **and** the change is adjacent
  (ProseMirror's rule), never across `closeHistory` boundaries. Typing, Enter and paste each
  start a new group if the previous action was different (paste always starts a new group).
  Composition commits as one group. Depth 100.
- `addToHistory: false` transactions (asset reconciliation) are applied and the stack
  **remapped** through them (rebase: map the stored steps through the new step's mapping;
  drop steps that no longer apply).
- Asset bookmark steps are invertible history steps (1.10).
- **Native undo must never run**: every DOM change we make goes through our renderer, so the
  browser's native undo stack would contain garbage. Intercept Mod-z/Mod-Shift-z/Mod-y at
  keydown, and `historyUndo`/`historyRedo` at beforeinput (menus, shake, Grammarly). Because
  we `preventDefault` most input, the native stack is mostly empty anyway. Chrome still
  records composition and read-back mutations, so intercepting is essential.
- Undo after the editor is disabled then re-enabled keeps the history. Minimizing keeps it
  (the engine outlives the view, 4.2).
- Undo of a transaction that inserted an asset that was later removed from the session
  (failed upload removed via the list): reconciliation hides it (asset missing → node
  removed). Same as today.

### 3.14 Spellcheck, Grammarly, LanguageTool, translators, password managers (foreign DOM mutation)

- Native spellcheck replacement: `insertReplacementText` (3.1).
- **Grammarly** (extension) adds `<grammarly-extension>` / `<grammarly-desktop-integration>`
  siblings **outside** the contenteditable (fine), sets `data-gramm*` attributes on the root,
  and applies suggestions through `execCommand('insertText')` or by direct text-node edits.
  Older versions wrap words in spans. **LanguageTool** similarly. Chrome's built-in translate
  replaces text nodes with `<font>` elements. Password managers inject icons.
- Defence: a MutationObserver on the root (subtree, characterData, childList, attributes on
  our own elements only). After our own render we discard our own records (take them with
  `takeRecords()` right after rendering). Any **foreign** record → read back the affected
  block(s) and produce a transaction (text changes are accepted), then **re-render those
  blocks from the model**, removing foreign elements (font wrappers, spans). Attribute
  changes on the root (data-gramm) are ignored.
- Set `translate="no"` on the root (prevents Chrome page translation from rewriting the
  editor). Keep `spellcheck="true"`. `autocapitalize="sentences"` and `autocorrect="on"`
  (Safari) to match native textareas. Optionally `data-gramm="false"`? Recommendation: don't
  block Grammarly; reconcile instead.
- Read-back throttling: process foreign mutations in a microtask (batch), but **flush
  synchronously** before handling any key, beforeinput, command or serialization
  (`content()`).

### 3.15 RTL / bidi

- No `dir` is stored today (1.5). Render each block with `dir="auto"` in the **view only**
  (not serialized), so Hebrew or Arabic paragraphs align and order correctly while being
  edited. Optional: also add `dir="auto"` to blocks in `bodyHtml`. It's a format addition the
  reader allowlist doesn't keep (`dir` isn't in `COMPOSER_ATTRIBUTES`), so the in-app Sent view
  would lose it. Defer it.
- Arrow keys in bidi text are visual in Chrome and Safari (native movement, read back via
  selectionchange). Don't implement our own visual movement.
- Mixed-direction text with atoms: atoms are neutral (inline-block).
- `formatSetBlockTextDirection` (Chrome/Firefox Ctrl+Shift+X / context menu): ignore (no
  `dir` in the schema), or map to a view-only override. Ignore for now.

### 3.16 Emoji, surrogate pairs, grapheme clusters

- Model offsets are UTF-16 code units, matching DOM offsets.
- **Backspace and Delete delete a grapheme cluster**, not a code unit: 👍🏽 (4 units),
  👨‍👩‍👧 (ZWJ sequence, 8 units), 🇫🇷 (2 regional indicators), é as e + U+0301, Hangul,
  Devanagari conjuncts. Prefer `getTargetRanges()` (the browser knows), or
  `Intl.Segmenter("und", { granularity: "grapheme" })` when computing ranges ourselves.
- ArrowLeft/Right are native. Never set the DOM selection inside a surrogate pair (clamp when
  mapping).
- Emoji picker (macOS Ctrl+Cmd+Space, Windows Win+.): `insertText` (sometimes via composition
  on Windows). Both work.
- Variation selectors (U+FE0F) and skin tones are part of the grapheme. Word deletion uses
  target ranges.

### 3.17 Performance with long documents

- Limits: 200,000 HTML chars / 150,000 text chars (`shared/mail.ts:133-134`). A big pasted
  table (thousands of cells) or a mail-app draft near the limit should stay responsive.
- **Re-render only changed blocks.** Keyed per block (stable block identity from the model),
  and per text run inside a block. A keystroke touches one text node. Typing in a 3,000-block
  document must not walk all blocks: compute dirty ranges from the transaction's steps.
- Serialization (HTML, text) is O(n) and runs on the 180 ms debounce and on save, not on every
  keystroke. Cache per block (immutable blocks → memoised HTML and text per block object).
- The plain-text length check and the HTML limit run off the debounced report (as today).
- Read-back diffs only the dirty block.
- The asset bookmark mapping is O(#assets) per transaction (≤ 10 assets).
- Avoid layout thrash: batch DOM writes; read caret geometry for scroll-into-view once per
  frame.

### 3.18 Keyboard navigation and focus

- Tab leaves the editor (outside lists and tables). Shift-Tab back into the toolbar/fields.
- Escape: not used by the editor. It bubbles to the dialog (the compose window closes on
  Escape only from inside it, `compose-window.tsx:407-421`). Don't stopPropagation. While
  composing, Escape cancels the IME (the browser's job); don't let it close the dialog then
  (check `isComposing`).
- PageUp/PageDown, Home/End, Mod-Home/End: native (e2e uses `End`, `Shift+Home`,
  `ControlOrMeta+Home`, `ControlOrMeta+ArrowLeft`: `composer-links.spec.ts:30-31`,
  `mail.spec.ts:2307`, `draft-navigation.spec.ts:104`). Native movement must work inside our
  DOM, so the rendered DOM must be plain (p, br, inline wrappers), with no flex or grid layout
  on text containers.
- Focus restore: the model selection survives blur (3.7). `focus()` restores it and scrolls
  the caret into view without scrolling the page (`preventScroll`, then our own scroll inside
  the surface).

### 3.19 Screen readers

- Root: `role="textbox"`, `aria-multiline="true"`, `aria-label`, plus `aria-disabled="true"`
  (or `aria-readonly`) while disabled. Optional `aria-placeholder` when the placeholder
  shows. `aria-describedby` the footer error if any.
- Keep a native contenteditable (not a hidden textarea): VoiceOver, NVDA and JAWS read
  contenteditable content, caret moves and selection. Our renderer must keep text in real
  text nodes in reading order (no CSS reordering), lists as real `ul`/`ol`/`li`, and quotes as
  `blockquote`.
- Atoms: image `alt` = filename; card `role="group"` + `aria-label="NAME, linked attachment"`,
  with the Remove button labelled. Inside `contenteditable=false`, SRs still read them.
- Placeholder text via CSS `::before` isn't read. Add `aria-placeholder` for SRs.
- Announce nothing on formatting toggles (the toolbar toggles have `aria-pressed`).
- Don't steal focus on re-render. Don't re-create the root node (SRs lose the virtual cursor).

### 3.20 Mobile virtual keyboard and scroll into view

- The editor scrolls inside `[data-composer-editor-surface]` (`overflow-y-auto`). After
  each transaction, scroll that container (not the window) so the caret rect is visible, with
  a margin. On mobile, also account for `visualViewport.height` (keyboard).
- The phone composer is a full-screen modal (`compose-window.tsx:418-433`). With
  `interactive-widget=resizes-content` in the viewport meta, Chrome Android resizes the
  layout. iOS doesn't, so use `visualViewport` `resize`/`scroll` events to keep the toolbar
  above the keyboard. That's layout work in the shell, outside the editor.
- Tapping the toolbar must not dismiss the keyboard: toolbar buttons `preventDefault` on
  `pointerdown`/`mousedown` (keeps focus in the contenteditable).

### 3.21 Tables: minimum scope

Tables must stay: pasted spreadsheets (e2e `draft-navigation.spec.ts:72-144`) and mail-app
HTML drafts (`:758-859`) both depend on them. There is no UI to create tables.

Minimal support:

- Render as `table > tbody > tr > th|td`, each cell containing paragraphs (and possibly
  lists or quotes from paste; allow `block+` like today). colspan/rowspan render as attributes.
  `align` → `style="text-align"`. `colwidth` kept as data.
- Edit text inside cells normally. Enter → a new paragraph inside the cell. Backspace at a
  cell start → nothing (cells are isolating; never join across cells).
- Tab/Shift-Tab: next/previous cell (Tab in the last cell → add a row, parity; optional to
  drop). The caret goes to the end of the target cell's text (ProseMirror selects the cell
  content; either is fine).
- Arrow keys native. ArrowUp from the first row or ArrowDown from the last row must be able
  to leave the table. If the table is the first or last block, provide a gap: either the
  gapcursor behaviour (a caret line before/after the table) or, simpler, **Enter/ArrowUp at
  the very start of the first cell inserts a paragraph before the table**, and the trailing
  paragraph rule handles the end.
- Selection across cells: allow a DOM text selection across cells to be deleted
  **cell-content-wise** (empty the cells' contents, keep the structure), never unbalancing the
  grid. AllSelection + Delete removes the whole table (`deleteTableWhenAllCellsSelected`).
  Skip CellSelection (rectangular selection), merge/split and column resize.
- Copy from a table: HTML of the selected cells (as a table if more than one cell) plus text
  rows with tabs.
- Paste into a cell: inline content only if the slice is inline; block slices insert as
  paragraphs in the cell; a pasted table inside a cell → flatten to tab-separated paragraphs
  (avoid nested tables).
- Serialization exactly as 1.2/1.12 (`style="min-width: Npx;"` = 25 × columns,
  `colgroup` of `col style="min-width: 25px;"`, or `width: Npx` when every column has a
  `colwidth`). Byte-equality isn't required by any consumer, but keeping it makes the
  golden tests trivial.
- Plain text: rows `\n`, cells `\t` (1.3).

### 3.22 Readonly / disabled states

- Disabled: `contenteditable="false"` on the root (so the IME and keyboard close),
  `aria-disabled`, pointer-events none (parity), and ignore all input. Don't fire a change
  report when toggling (parity: `setEditable(…, false)`). Keep the selection and history.
- Composition in progress when disabling (send clicked mid-composition): flush the read-back
  first, then disable.
- Disabled doesn't hide content and keeps atoms rendered (cards show Uploading/Upload failed).

### 3.23 Sanitization and XSS

- Inputs: draft `editorHtml`/`bodyHtml` (a mail app can write arbitrary HTML via JMAP), saved
  signatures and auto-replies (our own output, stored as given), pasted HTML, dropped HTML,
  module inserts (text/link only).
- Rules:
  - Never put untrusted HTML into the live document. Parse in an inert document, build the
    model from an allowlist, and render the model ourselves with `textContent` and
    `setAttribute` on known attributes only.
  - href: allowlist (3.11). Atom ids: `assetId` is only rendered via the session (an unknown
    id renders nothing). `storedImage.src`: **restrict to our signature-image route**
    (`/api/mail/signature-images/…`) or `blob:`/same-origin URLs; never a remote URL from
    pasted HTML. Today a pasted `img[data-stored-owner][data-src=https://tracker]` would show
    a remote image in the editor and be sent as a stored-image ref the Worker then rejects.
    Also drop `storedImage` from pasted content unless its owner is one the composer opened
    with.
  - Inline images: `previewUrl` is a `blob:` URL or `/api/mail/drafts/files/…`
    (`composer-session.ts:244-247`, `draft-attachments.ts:58-61`).
  - Link attributes in output: `target="_blank" rel="noopener noreferrer nofollow" href`.
    Recommendation: don't carry pasted `class`, `title` or `target` (1.2 notes the leak).
  - The Worker doesn't sanitize composer HTML on send (it relies on the recipients and on
    the app's reader sanitizer, `sanitize-email-html.ts:388-406`). Our serializer is the only
    gate on structure, so it must emit nothing outside the schema.
- `contenteditable` ignores pasted scripts natively, but with our paste handling the
  browser's own sanitizer isn't involved. Our parser must drop event-handler attributes,
  `style`, `srcset`, and anything not in the allowlist by construction (allowlist, not
  denylist).

### 3.24 Printing

The composer isn't printed. Printing uses the reader (`src/mail/print-message.ts`, e2e
`mail.spec.ts:2800-2882`). No requirement beyond not breaking `@media print` (the editor sits in
a dialog). Skip.

### 3.25 Firefox / Safari / Chrome contenteditable differences (summary)

| Topic                                          | Chrome/Edge                                                | Safari                                                                        | Firefox                                          | Our answer                                                            |
| ---------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| Empty block placeholder                        | needs `<br>`                                               | needs `<br>`                                                                  | inserts `<br>` itself (historically `type=_moz`) | always render our own `<br>`                                          |
| Caret after trailing non-editable inline       | impossible without an anchor                               | impossible                                                                    | possible but buggy                               | separator img + br / zero-width anchor (3.5)                          |
| Native block merge on Backspace                | wraps merged text in `<span style>`                        | similar                                                                       | inserts `<br>`                                   | always handle block joins ourselves (beforeinput)                     |
| `beforeinput` `getTargetRanges`                | good                                                       | good                                                                          | since 87, empty for some types                   | fall back to model selection                                          |
| Composition `compositionend` vs `input` order  | input then compositionend                                  | compositionend can precede the last input; keydown Enter after compositionend | input then compositionend                        | flush read-back on both; guard Enter                                  |
| Undo via Edit menu                             | historyUndo beforeinput                                    | historyUndo beforeinput                                                       | historyUndo beforeinput                          | intercept                                                             |
| Selection after triple-click                   | extends to the next block start                            | same                                                                          | stays in the block                               | clamp                                                                 |
| `caretPositionFromPoint`                       | `caretRangeFromPoint` (`caretPositionFromPoint` since 128) | `caretRangeFromPoint`                                                         | `caretPositionFromPoint`                         | feature-detect                                                        |
| Drag image of a selection                      | fine                                                       | fine                                                                          | needs `setDragImage` for atoms                   | set an explicit drag image for atoms                                  |
| Spaces                                         | pre-wrap keeps them                                        | pastes `Apple-converted-space`                                                | pre-wrap keeps them                              | break-spaces + paste normalisation                                    |
| Default paragraph separator for native Enter   | `div`                                                      | `div`                                                                         | `div` (since 60; `br` before)                    | we never let native Enter run                                         |
| `contenteditable=false` children receive focus | yes, if focusable                                          | yes                                                                           | yes                                              | buttons in cards: `tabindex=-1`; handle clicks before selection logic |

Run the editor e2e subset on all three Playwright browsers (today only Chromium desktop and
an iPhone-sized Chromium run, `packages/core/testing/e2e.ts:34-38`).

### 3.26 Things specific to our app around the editor

- **The "unedited mail-app body" rule** (1.6): only transactions that enter history count as
  edits. Reconciliation, initial normalisation (trailing paragraph) and selection changes
  must not.
- **The signature-only composer is "blank"** (1.4). Our first render must not modify the
  document. If normalisation is needed on load, apply it without reporting a change.
- **No change report on load.** `onChange` fires only after transactions; opening a draft
  doesn't save.
- **`content()` after unmount** must work (4.2: the engine lives in a service).
- **Session-driven atom re-renders** (upload progress, status, linked) while the user types:
  re-render only the atom DOM, and defer while composing.
- **Two composers on one page** (reply box plus compose window, e2e `mail.spec.ts:1232-1290`):
  no global singletons (selection listeners are per-instance and filter on `root.contains`).
- **Several editors in settings** (auto-reply has two): same.

---

## 4. Recommended architecture

### 4.1 Document model

Mirror ProseMirror's model, written ourselves and kept small:

- **Immutable tree**: `Node { type, attrs, content: Node[] | text, marks }` with the node and
  mark types of 1.2. Content rules are validated by the parser and the commands (a tiny
  content-expression check per type; no general regex engine needed: doc→block+,
  listItem→paragraph block*, tableRow→cell*, cell→block+, paragraph→inline*).
- **Flat integer positions** (ProseMirror semantics: entering or leaving a non-leaf node costs
  1, a text character 1 per UTF-16 unit, a leaf or atom 1). This makes **position mapping**
  (selection, asset bookmarks, history rebasing, drop targets) a plain step-map problem. The
  alternative, paths with offsets, makes mapping through structural edits much harder.
  `resolve(pos)` → `{ depth, path of (node, index, offset), parentOffset }`, cached per doc.
- **Marks** as a sorted set (by mark rank: link, bold, italic, underline) on text nodes.
  Adjacent text with equal marks is merged on construction (canonical form makes equality and
  serialization simple).
- **Stable block identity** for rendering: give each block node object a generated id (a
  `WeakMap<Node, id>` or an `id` attr that isn't serialized), and reuse unchanged block objects
  across transactions (structural sharing). The view keys on object identity.
- **Selection**: `TextSelection(anchor, head)`, `NodeSelection(pos)` (atoms only),
  `AllSelection`. Stored marks: `Mark[] | null`.
- **Asset bookmarks**: `Map<assetId, { intent, pos }>` in editor state, mapped with
  assoc +1 per transaction (1.10). Derived visible set = atoms in the doc.

Fallback if the schedule slips: `prosemirror-model` + `prosemirror-transform` +
`prosemirror-state` are pure TS, have no DOM, are MIT-licensed and well tested
(~60 KB minified). Using them for the model and transforms only, with our own view and input
layer (where all the browser pain is), keeps "our own editor" for the hard part and removes
the riskiest correctness work (mapping, structural replace). Decide before building. The rest
of this spec works either way.

### 4.2 Where the state lives (Effect UI integration)

Constraints from Effect UI (`.effect-ui-notes/effect-ui-guide.md` §13,
`node_modules/.bun/effect@4.2.1/.../ai-docs/src/90_ui/07_browser/10_mounts.ts`,
`src/ui/Mount.ts:380-452`):

- The Model must be serialisable (no class instances, DOM or functions), and data shouldn't
  live in the Model. An editor document with history and live DOM doesn't belong there.
- There are no parent→child messages. Imperative "toggle bold now" or "insert these assets"
  must go through a service, args or a mount.
- A mount body runs once per element, in a Scope that closes when the element goes. Args
  updates arrive through `changes`. The renderer leaves the children of a mount host it didn't
  render alone (the docs' CodeMirror example uses `h.div.onMount(...)` with no children). The
  reconciler counts and clears children (`src/ui/html/internal/dom.ts:1068-1076`), so **we
  must never let Effect UI render children inside the editable root**.
- Unmount interrupts Commands. A child that isn't placed loses its DOM, focus and uncontrolled
  text (guide §3.8).

Design:

1. **`ComposerEditor` service, one per composer instance** (`Component.provide(..., { local: true })`
   on the composer component, or keyed by draft id). It owns the **engine**: `EditorState`
   (doc, selection, stored marks, bookmarks, history), the session reference and the
   commands. API (Effect-wrapped, synchronous inside):
   `exec(command)`, `content(): ComposerContent`, `assetIds()`, `insertAssets(assets, pos?)`,
   `reconcileAssets()`, `removeAsset(id)`, `focus()`, `insertInserted(content)`,
   `uiState: SubscriptionRef<{ bold, italic, underline, link: href|null, bulletList, orderedList, blockquote, canUndo, canRedo }>`,
   `changes: Stream<ComposerContent>` (debounced 180 ms, emitted only for document-changing
   transactions, with the unedited-body rule applied). Because the engine lives in a service,
   it survives the view's element being replaced (minimize, keyed re-render), and
   `content()` works during and after unmount, as the autosave unmount path needs.
2. **`AttachEditorView` mount** on a stable host: `h.div.class(...).attr("data-composer-editor-surface", "").onMount(AttachEditorView({ disabled, placeholder, label }))`.
   The body acquires an `EditorView(node, engine)` with `acquireRelease`. The view creates the
   `contenteditable` root **inside** the host and renders the doc with our renderer. Args
   changes toggle disabled, placeholder and label. Releasing destroys only the view: it
   removes listeners and the MutationObserver and keeps the engine. The mount needs the
   `ComposerEditor` service (mount bodies may require services; they start once the Layer is
   ready). Keep the host element's position and key stable in the composer's view. A
   structural change around it remounts the view; that's correct but costs a re-render and
   loses DOM focus.
3. **Toolbar** = an Effect UI component reading `uiState` (a Subscription or shared read)
   and calling `exec` through a `Command.Service` whose layer captures the `ComposerEditor`
   service. Buttons `preventDefault` on mousedown/pointerdown (keep the DOM selection and the
   mobile keyboard). Keyboard activation (Tab to the toolbar, Space/Enter) runs `exec`, which
   restores focus and the model selection.
4. **Link popover / inserts dialog** = kit Popover/Dialog. When they open, nothing needs
   saving (the model keeps the selection while blurred). Apply → `exec(setLink)`, then
   `focus()`. Inserts → `insertInserted` after the dialog closes (keep today's ordering,
   `composer-inserts.tsx:86-92`).
5. **Atoms (cards)**: render with plain DOM inside the view, from session snapshots. That's
   simplest, and the engine subscribes to `ComposerSession`. Alternative: a custom element
   published with `BrowserHost.defineElement` rendering the card with the kit. Each custom
   element mounts its own root with its own Scope and query cache (guide §12), which is fine
   for a presentational card fed via properties, but it's more machinery than a dozen DOM
   nodes. Recommend plain DOM.
6. **`ComposerSession`** stays a framework-free class (already "React and ProseMirror only
   read projections", `composer-session.ts:86-89`). The engine subscribes to it for
   reconciliation and atom re-renders. `useComposerSession`/`useSyncExternalStore` become a
   Subscription in Effect UI.
7. **Autosave / leave guards** consume `ComposerEditor.changes` and call `content()`
   synchronously, exactly like `readContent()` today.

Why not render the document through Effect UI's `h` view? (a) The browser mutates the
editable DOM itself (IME, spellcheck, Android, extensions), and Effect UI's reconciler assumes
it owns its children (child counts, `clear()`, node identity). Any foreign mutation desyncs it.
(b) Composition requires that **no** DOM write touches the composing text node. A Model→view
cycle runs on Effect UI's scheduler after the event, so it can't guarantee "skip this text
node" or keep selection writes synchronous with `beforeinput`. (c) The caret must be restored
in the same task as the DOM write. A batched, asynchronous render would flash or jump the
caret on every keystroke. (d) Per-keystroke Model updates of a 200 KB document through
Schema-validated Models and logging are far too slow. Effect UI is right for the chrome and
wrong for the editable surface.

### 4.3 Transactions and steps

- `Transaction` = list of steps + selection + stored marks + meta (`addToHistory`,
  `closeHistory`, `uiEvent: "input"|"paste"|"drop"|"composition"|...`, `preserveRemovedAssets`).
- Step types (each with `apply(doc) → doc | fail`, `invert(docBefore)`, `getMap()`):
  - `ReplaceStep(from, to, slice)`: the workhorse (typing, delete, paste, split, join);
  - `ReplaceAroundStep`: wrap/lift (lists, quotes) without rewriting content; or express
    wrap/lift as Replace of the whole affected range (simpler, slightly larger history
    entries; fine at our sizes);
  - `AddMarkStep(from, to, mark)` / `RemoveMarkStep`;
  - `SetAttrsStep(pos, attrs)` (list type, ordered start);
  - `AssetBookmarkStep(bookmark, add)`: identity doc map, affects bookmarks (1.10).
- **Mapping**: each step yields a StepMap (ranges replaced). Mapping a position through a
  transaction composes the maps (with assoc −1/+1).
- Commands are pure functions `(state, dispatch?) → boolean` (ProseMirror-style), so the
  toolbar's pressed and disabled state can ask `can()` without applying.
- Normalisation (`appendTransaction` equivalent) after each user transaction: trailing
  paragraph, no empty lists, merged adjacent text. Normalisation steps join the same history
  group and aren't counted as "edits" on their own.

### 4.4 Input handling: beforeinput first, MutationObserver fallback

Pipeline per event:

1. `keydown`: if composing (or Safari post-composition window) → return. Match our keymap
   (2.2) with exact modifier semantics (Mod = Cmd on Apple, Ctrl elsewhere; macOS
   emacs-style Ctrl bindings left to native or handled per 2.2). Handled → `preventDefault`.
2. `beforeinput`: if composing and the type is a composition type → return (let it happen).
   Otherwise flush any pending read-back, map the inputType (3.1) to a command, `preventDefault`,
   dispatch the transaction, render dirty blocks synchronously, write the selection.
3. `input`: if the change wasn't prevented (composition, Android, unknown) → schedule a
   read-back of the dirty block(s) (from MutationObserver records).
4. `compositionstart` / `compositionupdate` / `compositionend`: track `composing`; at start
   delete a non-empty selection through the model and prepare the caret text node (3.2). At
   end, read back and dispatch as one history group, then render if needed.
5. `selectionchange` (document): if the target is inside our root, not composing and not our
   own write → map DOM → model selection and update `uiState` (toolbar pressed state).
6. MutationObserver: collect records. Ours are filtered by a render epoch (`takeRecords()`
   after each render). Foreign ones → read-back (3.14).
7. `paste` / `copy` / `cut` / `dragstart` / `dragover` / `drop` / `dragend`: 3.12.
8. `focus` / `blur`: restore or keep the selection; flush on blur; reflect `uiState`.

**Read-back** (one block): walk the block's DOM, skipping placeholders and anchors, and
collect inline content (text with marks inferred from wrapper elements we rendered: strong,
em, u, a; unknown wrappers count as no marks, which strips foreign spans), atoms by their
descriptor, and `br` as hardBreak. Diff it against the model block's inline content (common
prefix and suffix over a flat token stream) → a minimal ReplaceStep. If the block structure
itself was broken (the browser created a new `div`/`p`, which happens if something slipped
past beforeinput), read back the whole range of affected blocks and replace them, then
re-render from the model.

**Render**: a reconciler keyed by block object identity. For a changed block, rebuild its inline
DOM, reusing text nodes where the text and marks are unchanged, and updating `textContent` in
place when only the text changed (keeps spellcheck state and avoids caret jumps). Never
replace the root. Never touch the composing block.

### 4.5 Serialization

- **toEditorHtml(doc)**: our DOM-free string serializer reproducing DOMSerializer output for the
  schema (escape `& < > "` in text and attributes like `innerHTML` does: text escapes `&`,
  `<`, `>`, U+00A0 → `&nbsp;`; attributes escape `&`, `"`, U+00A0). Attribute order as in 1.12
  (cosmetic, but it keeps the golden tests exact). Void elements `br`, `img`, `col` without
  closing tags.
- **fromHtml(html, context)**: inert parse + allowlist walk (3.12, 3.23) → doc (or slice,
  for paste). One parser for drafts, signatures and paste, with flags: `paste: true` enables
  asset filtering and stored-image restrictions.
- **toBodyHtml(doc, session)** (1.3 step 2): produce it **directly from the model** instead of
  re-parsing `editorHtml` in an inert document. It's the same mapping (asset → cid img or
  linked placeholder or nothing; storedImage → cid img), and it avoids the round trip. The
  output must match `composerContent` structurally.
- **toPlainText(doc, session)** (1.3 step 3): Tiptap's block-separator rule plus our
  serializers. It must agree with `openingText` modulo whitespace (1.4).
- **storedImages** list and **inlineAssetIds / linkedAssetIds** gathered in the same walk.

### 4.6 History

As 3.13: per-instance stack in the engine, grouping by time and adjacency, closeHistory,
non-history transactions rebase the stack, bookmark steps are invertible, selection restored.
Expose `canUndo`/`canRedo` for the toolbar (today the buttons are always enabled; parity
allows that).

### 4.7 Test plan

Per AGENTS.md: unit tests only for pure functions with tricky inputs, as input → literal
output tables. E2E for browser behaviour, selected by role and label.

Unit tables (bun test, jsdom only where DOMParser is needed):

1. **Parse → serialize golden table**: every row of 1.12 (plus a captured clipboard corpus:
   Word, Outlook, Google Docs, Sheets, Excel, Numbers, Notes, Slack, a web page). Expected
   output is the literal Tiptap output captured before removal, except rows where we
   deliberately change behaviour (link class and title dropped, Excel image ignored), which get
   their own literal expectations.
2. **Plain text table**: doc HTML → `bodyText`, with literals from 1.12 and the e2e strings
   (`"Join meeting (https://example.com/meeting)\n\nSee also: https://example.com/contact"`,
   `"Team\tApril\nSales\t1200"`), assets (linked token, inline filename, attachment empty) and
   stored-image alt. Also a table asserting `squeeze(toPlainText(parse(html))) === squeeze(openingText(html))`
   for signature-like HTML (links, images, br, tables). This guards the "untouched composer"
   coupling.
3. **bodyHtml table**: editor doc + session fixture → bodyHtml / storedImages /
   inlineAssetIds / linkedAssetIds (cid images, linked placeholder span, removal of plain
   attachments and not-yet-uploaded assets).
4. **Commands table** in a compact notation (`<p>a|b</p>` caret, `<p>[ab]</p>` selection,
   `<p>a@</p>` node selection): Enter, Backspace and Delete in paragraphs, lists (empty item,
   first item, nested), quotes (empty last paragraph, first paragraph), around atoms and hard
   breaks, at table cell edges; Tab/Shift-Tab in lists and tables; toggles with partial
   selections; clear formatting; setLink with empty and non-empty selections; select-all
   replace; input rules (`- `, `1. `, `> `, Backspace undoing them); autolink cases (scheme,
   dotted host, IP, localhost, trailing punctuation); grapheme deletion (👍🏽, 👨‍👩‍👧, 🇫🇷, e +
   U+0301).
5. **Paste-filter table**: slice with asset ids × session state (in the doc / not in the doc /
   unknown / duplicated) → kept ids.
6. **Mapping and bookmarks table**: transaction steps × bookmark positions → mapped positions;
   reconcile (show linked, hide unlinked, remove missing) → resulting doc and bookmarks.
7. **href allowlist table** (`javascript:` spellings with whitespace and entities, `JaVaScRiPt:`,
   `data:`, relative, `mailto:`, `cid:`, `localhost:3000`).

Playwright (keep the existing specs green; they already cover most parity):

- Existing: `composer-links.spec.ts`, `draft-navigation.spec.ts` (inline image cut and paste,
  pasted table, HTML-only draft, typing during save), `mail.spec.ts` (formatting, uploads,
  drop, paste with files, linked card undo/redo/drag/remove, minimized undo, signature-only
  blank, limits), `share-target.spec.ts`, `settings-save.spec.ts` (signature images).
  Rewrite only selectors that depend on ProseMirror internals:
  `ProseMirror-selectednode` (`mail.spec.ts:2024, 2177`) → `aria-selected`/`data-selected` on
  the atom; the DOM-offset caret assertions (`mail.spec.ts:2026-2054, 2178-2207`) → a model
  check through a test hook (`data-caret-after-asset` attribute set by the view in test
  builds, or `window.__composerEditor.selection()`).
- New, Chromium (CDP):
  - **IME**: `const cdp = await page.context().newCDPSession(page)`;
    `cdp.send("Input.imeSetComposition", { text: "ｎ", selectionStart: 1, selectionEnd: 1 })`
    … `{ text: "日本" }` … `cdp.send("Input.insertText", { text: "日本語" })` (commit). Assert
    text, a single undo step, the caret after the text, bold stored mark applied to the composed
    text, Enter during composition not splitting or sending (dispatch `keydown` with
    `isComposing` via `page.keyboard` while a composition is active), composition at a block
    start, after an atom, and inside a link.
  - Composition with a non-empty selection replaces it. A session update (upload completes)
    during composition doesn't break it: start a composition, release an upload route, commit,
    assert the text.
  - **Paste corpus**: dispatch `ClipboardEvent("paste")` with captured Word, Docs and Sheets
    HTML (+ the PNG file for Sheets/Excel); assert the structure via roles (table, list,
    link) and the sent `bodyHtml`.
  - Plain-text paste with Shift (dispatch keydown Shift, then the paste event).
  - Copy: select, `ClipboardEvent("copy")` with a DataTransfer, read `text/plain` (no attachment
    token) and `text/html`.
  - Undo/redo: typing groups, paste group, Edit-menu undo (dispatch
    `new InputEvent("beforeinput", { inputType: "historyUndo", cancelable: true })`), closeHistory
    around asset inserts.
  - Grammarly-like foreign mutation: `evaluate` that wraps a word in `<font>` and edits a text
    node directly → assert the model picked up the text, the wrapper is gone and the draft
    saves the text.
  - Keyboard: Tab leaves the editor outside lists; Tab and Shift-Tab nest list items; Enter on
    an empty item exits; Backspace at a quote start lifts it; Mod-a + type over a table.
  - Triple-click a paragraph, then type: replaces only that paragraph.
  - Drag a text selection within the editor (Playwright `dragTo` on a selection is unreliable,
    so dispatch `dragstart`/`drop` with a DataTransfer) moves the text.
- New projects: run `composer-*.spec.ts` and the editor-tagged tests also on **Firefox and
  WebKit** (add projects to `e2eConfig` for these files). Mobile WebKit emulation for iOS
  layout. Real-device checks for GBoard, iOS dictation and Samsung Keyboard stay a manual
  checklist (CDP can't emulate them).
- Stack tests: unchanged (the Worker contract doesn't change). Add one stack test that sends
  a golden `bodyHtml`/`bodyText` pair through `/api/mail/messages` with a linked attachment, if
  not already covered.

---

## 5. Prioritised scope

### 5.1 Must-have for parity (grounded in the UI and tests)

1. Schema, parser and serializer for 1.2, with output matching the golden table 1.12
   (paragraph, br, strong/em/u, links, ul/ol[start,type]/li>p, blockquote, tables, both
   atoms). All four editor uses and every draft/send e2e depend on this.
2. `ComposerContent` exactly as 1.3: editorHtml, bodyHtml (cid, linked placeholders,
   stored images), bodyText (Tiptap rules, link suffix, table tabs, asset tokens), asset ids,
   storedImages. e2e `composer-links.spec.ts:57-59`, `draft-navigation.spec.ts:137-140`,
   signature stack tests, autosave tests.
3. Loading: drafts (editorHtml, bodyHtml, text), mail-app HTML-only drafts with the
   **unedited-body** rule, signature opening with the caret at the start, settings HTML with
   stored images, share text inserted as an edit. e2e `draft-navigation.spec.ts:758-859`,
   `share-target.spec.ts`, `mail.spec.ts:994-1051`.
4. Typing, delete (grapheme-aware), Enter / Shift-Enter, selection, select-all, native caret
   movement, IME/composition (CJK, dead keys), mobile (iOS, Android) input. Users depend on
   it daily, even where no test exists.
5. Toolbar: Bold, Italic, Underline, Link popover (2.1 semantics), Bulleted and Numbered list,
   Quote, Insert inline image, Undo, Redo, Clear formatting, inserts. Keyboard: Mod-b/i/u,
   Mod-z/Shift-Mod-z/Mod-y, **Mod-Enter submit**, Tab/Shift-Tab in lists (and tables), Tab
   leaving the editor elsewhere. e2e `mail.spec.ts:1949-1952`, `composer-links.spec.ts`,
   `mail.spec.ts:2214-2238`.
6. Lists and blockquote editing behaviour (3.9, 3.10), including the trailing paragraph.
7. Assets: inline image atom, linked/failed card with Remove, bookmarks for invisible
   attachments, reconcile on session changes and before send, closeHistory around insert and
   remove, the caret after an inserted atom, paste filtering (cut+paste moves), drag-move of
   atoms, stored images. e2e `mail.spec.ts:1923-2085, 2136-2432`,
   `draft-navigation.spec.ts:5-70`.
8. Paste (HTML sanitized to the schema, plain text as paragraphs, files → uploads with text
   kept) and drop (files at the drop point, overlay, internal move). e2e as above.
9. Undo history with 500 ms grouping, survival across minimize, and no native undo. e2e
   `mail.spec.ts:710-741`.
10. Tables: render, edit text in cells, keep through edit, save, reopen and send, Tab
    navigation, plain text with tabs. e2e `draft-navigation.spec.ts:72-144, 758-859`.
11. Placeholder (empty doc only), `role=textbox` + `aria-label` + `aria-multiline`,
    `data-composer-editor-content`/`-surface` hooks (`conversation-view.tsx:223`,
    `use-composer-core.ts:275`), disabled state, focus restoring after toolbar and dialogs,
    scroll into view.
12. Autolink on typing and on paste (users expect URLs to become links; cheap with one
    detector), and paste-a-URL-over-a-selection linking.
13. Change reporting: 180 ms debounced `changes`, synchronous `content()` that also works after
    unmount, no report on load or reconcile.
14. Sanitization rules in 3.23 (including restricting stored-image src).
15. Foreign-mutation reconciliation (spellcheck, Grammarly, translate). Without it, text
    silently diverges from what is saved.

### 5.2 Can drop or defer (with justification)

| Feature (today)                                              | Decision                                                                      | Why                                                                                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inline Markdown input rules `**x**`, `__x__`, `*x*`, `_x_`   | **Drop**                                                                      | No test or UI mentions them. In email they mangle snake_case and `*emphasis*` habits, and they are invisible to most users.                         |
| Markdown paste rules (same patterns in pasted text)          | **Drop**                                                                      | Same reasons, plus it silently changes pasted plain text.                                                                                           |
| Plain-text "1. a\n2. b" paste → ordered list                 | Drop (or defer)                                                               | Niche, untested. Paragraphs are a fine result.                                                                                                      |
| Block input rules `- `, `* `, `+ `, `1. `, `> `              | **Keep** (cheap; common muscle memory)                                        | Undo-by-Backspace included.                                                                                                                         |
| Mod-Shift-7/8/b, Mod-Alt-0                                   | Keep (one line each)                                                          | Cheap; parity.                                                                                                                                      |
| macOS emacs bindings Ctrl-a/e/h/d                            | Leave native (no custom handling)                                             | Native contenteditable already does them on macOS.                                                                                                  |
| Dropcursor                                                   | Keep a minimal drop caret                                                     | Needed for usable internal drag (the e2e drag test doesn't assert it).                                                                              |
| Gapcursor                                                    | Replace with the "paragraph before a leading table" rule + trailing paragraph | The only gaps in our schema are around tables at doc edges.                                                                                         |
| Table: add a row on Tab in the last cell                     | Optional                                                                      | Untested. Tab → leave the table is acceptable, but parity is cheap.                                                                                 |
| Table CellSelection, merge/split, column resize, insertTable | Not present / drop                                                            | No UI creates tables. resizable is off today.                                                                                                       |
| Link `class`/`title`/`target` from paste                     | **Drop** (narrowing)                                                          | Leaks sender CSS classes into outgoing mail, and the reader strips class anyway. Output keeps `target="_blank" rel="noopener noreferrer nofollow"`. |
| Clipboard text containing `[[openworkspace-attachment:…]]`   | Fix (use the filename)                                                        | Today's leak via renderText.                                                                                                                        |
| Inclusive link end                                           | Recommend changing to non-inclusive                                           | Removes the workarounds. Only affects text typed right after a link.                                                                                |
| Excel/Numbers PNG uploaded alongside the pasted table        | Fix (ignore the image when a spreadsheet table is present)                    | A surprise for users. Behaviour change; mention in the changelog.                                                                                   |
| Mod-k for links, Cmd+click to open                           | Optional additions                                                            | Not present today.                                                                                                                                  |
| `dir` attribute                                              | View-only `dir="auto"` now; output later                                      | Output change needs the reader allowlist updated.                                                                                                   |
| Print                                                        | Nothing to do                                                                 | The composer isn't printed.                                                                                                                         |

### 5.3 Optional improvements to the output format (each is a deliberate, separate change)

- Emit `<p><br></p>` for empty paragraphs in **bodyHtml only**: empty `<p></p>` collapses to
  zero height in most mail clients, so blank lines typed in the composer vanish for
  recipients. editorHtml stays `<p></p>`. bodyText is unaffected.
- Emit alternating `&nbsp;` for runs of spaces in bodyHtml only (preserves typed double
  spaces for recipients).
- Cleaner plain text (one blank line between blocks, `- `/`1. ` prefixes for list items,
  `> ` for quotes). Changing only the separators is safe, because `holdsOnlyInitialContent`
  squeezes whitespace. Adding prefix characters is not: change `openingText`
  (`draft-attachments.ts:162-176`) in the same commit, or a signature containing a list
  would make every untouched composer save a draft.
- Recognise Word `mso-list` paragraphs as lists. Headings pasted from web pages or Docs →
  bold paragraphs.

---

## Appendix A. File index (what to port, what goes away)

Goes away with Tiptap: `src/mail/composer-editor.tsx` (rewritten as the Effect UI composer
part + mount), `composer-asset.tsx` (node view → engine atom renderer),
`composer-asset-bookmarks.ts` (→ engine bookmarks + `AssetBookmarkStep`),
`composer-link-text.ts` (→ plain-text serializer; keep `linkTargetSuffix`, used by
`draft-attachments.ts:5, 171`), `composer-editor-document.ts` (keep the `ComposerContent` type,
`hasMessageBody` and `sentBody`; `composerContent` → engine serializer),
`rich-content.ts` (keep `storedImagesHtml` and `takeStoredImages`; `StoredImage` node → engine),
`composer-toolbar.tsx`, `composer-inserts.tsx` (rewrite in Effect UI; keep `textNodes`
semantics and `insertedNodes` validation), the `.ProseMirror-gapcursor` CSS rule
(`mail-layout.css:137-140`), and the `@tiptap/*` dependencies (`package.json:53-57`).

Stays as is (framework-free): `composer-session.ts` (minus the React hook),
`draft-attachments.ts`, `composer-linked-attachment-text.ts`, `shared/mail.ts`,
`shared/rich-content.ts`, `shared/signature.ts`, `signature.ts`, the whole Worker.

## Appendix B. Probe used for section 1.12

The probe was a scratch script (not committed): jsdom globals, `new Editor({ extensions:
[StarterKit.configure(<composer options>), TableKit, ComposerAsset, StoredImage] })` (node
definitions copied from `composer-asset.tsx:146-198` and `rich-content.ts:55-109`, without
node views), `content: <input>`, then `getHTML()`, then
`commands.insertContentAt(1, "Z")` + `getHTML()` + the `composerPlainText` serializers
copied from `composer-link-text.ts`. Re-create it under `packages/email/test/fixtures/` to
generate the committed golden table before deleting Tiptap.
