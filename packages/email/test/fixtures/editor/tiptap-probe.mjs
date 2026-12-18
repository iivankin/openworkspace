// Golden fixtures for the composer editor, made with the Tiptap 3 setup the
// composer used before our own editor (composer-editor.tsx, composer-asset.tsx,
// rich-content.ts, composer-link-text.ts, composer-editor-document.ts).
//
//   bun test/fixtures/editor/tiptap-probe.mjs                 # writes golden.json
//   bun test/fixtures/editor/tiptap-probe.mjs cases.json      # prints a readable report
//
// Runs only while Tiptap is installed. The committed golden.json is what the
// editor's unit tests compare against (app/editor/test/golden.test.ts).
import { join } from "node:path";

const here = import.meta.dirname;
const R = join(here, "../../../node_modules/");
const B = join(here, "../../../../../node_modules/.bun/");
const { JSDOM } = await import(`${R}jsdom/lib/api.js`);

const dom = new JSDOM(
  "<!doctype html><html><body><div id=e></div></body></html>",
  { pretendToBeVisual: true }
);

for (const k of [
  "window",
  "document",
  "navigator",
  "Node",
  "HTMLElement",
  "Element",
  "DOMParser",
  "getComputedStyle",
  "MutationObserver",
  "Text",
  "DocumentFragment",
  "KeyboardEvent",
  "ClipboardEvent",
  "DragEvent",
  "InputEvent",
  "Range",
  "Selection",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  try {
    globalThis[k] = dom.window[k];
  } catch {
    // A read-only global (e.g. Bun's own navigator) keeps its value.
  }
}

const core = await import(
  `${R}@tiptap/react/node_modules/@tiptap/core/dist/index.js`
).catch(
  () =>
    import(
      `${
        B
      }@tiptap+core@3.35.2+c6abbeeb7362ba85/node_modules/@tiptap/core/dist/index.js`
    )
);

const { Editor, Node, mergeAttributes, getText, getTextSerializersFromSchema } =
  core;

const StarterKit = (await import(`${R}@tiptap/starter-kit/dist/index.js`))
  .default;

const { TableKit } = await import(`${R}@tiptap/extension-table/dist/index.js`);

// The session every case sees: what composerContent and renderText read.
const ASSETS = {
  a1: {
    id: "a1",
    uploadId: "up-a1",
    filename: "photo.png",
    intent: "inline",
    contentId: "a1@x",
  },
  a2: {
    id: "a2",
    uploadId: "up-a2",
    filename: "report.pdf",
    intent: "attachment",
    contentId: null,
  },
  a3: {
    id: "a3",
    uploadId: "up-a3",
    filename: "notes.txt",
    intent: "attachment",
    contentId: null,
  },
  x: {
    id: "x",
    uploadId: "up-x",
    filename: "x.png",
    intent: "inline",
    contentId: "x@x",
  },
  y: {
    id: "y",
    uploadId: null,
    filename: "y.png",
    intent: "inline",
    contentId: null,
  },
  big: {
    id: "big",
    uploadId: "up-big",
    filename: "big.png",
    intent: "inline",
    contentId: "big@x",
  },
  pending: {
    id: "pending",
    uploadId: null,
    filename: "draft.zip",
    intent: "attachment",
    contentId: null,
  },
};

const LINKED = new Set(["a2", "big", "pending"]);

const session = {
  getAsset: (id) => ASSETS[id],
  isLinked: (id) => LINKED.has(id),
};

const token = (uploadId) => `[[openworkspace-attachment:${uploadId}]]`;

const linkedText = (uploadId, filename) =>
  `\n\n${uploadId ? token(uploadId) : filename}\n\n`;

const ComposerAsset = Node.create({
  name: "composerAsset",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      assetId: { default: "", rendered: false },
      intent: { default: "attachment", rendered: false },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-composer-asset]",
        getAttrs: (el) => ({
          assetId: el.dataset.composerAsset ?? "",
          intent:
            el.dataset.composerAssetIntent === "inline"
              ? "inline"
              : "attachment",
        }),
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-composer-asset": node.attrs.assetId,
        "data-composer-asset-intent": node.attrs.intent,
      }),
    ];
  },
  renderText({ node }) {
    const a = session.getAsset(String(node.attrs.assetId));

    if (!a) return "";

    return session.isLinked(a.id)
      ? linkedText(a.uploadId, a.filename)
      : a.intent === "inline"
        ? a.filename
        : "";
  },
});

const StoredImage = Node.create({
  name: "storedImage",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      ownerId: {
        default: "",
        rendered: false,
        parseHTML: (e) => e.dataset.storedOwner ?? "",
      },
      contentId: {
        default: "",
        rendered: false,
        parseHTML: (e) =>
          e.dataset.cid ?? (e.getAttribute("src") ?? "").replace(/^cid:/u, ""),
      },
      src: {
        default: "",
        rendered: false,
        parseHTML: (e) => e.dataset.src ?? "",
      },
      alt: {
        default: "",
        rendered: false,
        parseHTML: (e) => e.getAttribute("alt") ?? "",
      },
    };
  },
  parseHTML() {
    return [{ tag: "img[data-stored-owner]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        "data-cid": String(node.attrs.contentId),
        alt: node.attrs.alt,
        title: node.attrs.alt,
        "data-stored-owner": node.attrs.ownerId,
      }),
    ];
  },
  renderText({ node }) {
    return String(node.attrs.alt);
  },
});

const mk = (content) =>
  new Editor({
    element: document.querySelector("#e"),
    extensions: [
      StarterKit.configure({
        code: false,
        codeBlock: false,
        heading: false,
        horizontalRule: false,
        link: { openOnClick: false, defaultProtocol: "https" },
        strike: false,
      }),
      TableKit,
      ComposerAsset,
      StoredImage,
    ],
    content,
  });

// composer-link-text.ts
function plain(editor) {
  let label = "";
  const ts = getTextSerializersFromSchema(editor.schema);
  ts.table = ({ node }) =>
    node.children
      .map((r) =>
        r.children.map((c) => getText(c, { textSerializers: ts })).join("\t")
      )
      .join("\n");
  ts.text = ({ node, parent, index }) => {
    const t = node.text ?? "";
    const l = node.marks.find((m) => m.type.name === "link");

    if (!l) return t;
    label += t;
    const n = parent.maybeChild(index + 1);

    if (n?.isText && l.isInSet(n.marks)) return t;
    const href = String(l.attrs.href ?? "");
    const s = href && label.trim() !== href ? ` (${href})` : "";
    label = "";

    return t + s;
  };

  return getText(editor.state.doc, { textSerializers: ts });
}

// composer-editor-document.ts composerContent + rich-content.ts takeStoredImages
function sent(editorHtml) {
  const inert = document.implementation.createHTMLDocument("");
  const wrapper = inert.createElement("div");
  wrapper.innerHTML = editorHtml;

  for (const image of wrapper.querySelectorAll("img[data-cid]")) {
    image.setAttribute("src", `cid:${image.dataset.cid ?? ""}`);
    delete image.dataset.cid;
  }

  const inlineAssetIds = [];
  const linkedAssetIds = [];

  for (const reference of wrapper.querySelectorAll("[data-composer-asset]")) {
    const asset = session.getAsset(reference.dataset.composerAsset ?? "");

    if (!asset?.uploadId) {
      reference.remove();
      continue;
    }

    if (session.isLinked(asset.id)) {
      linkedAssetIds.push(asset.id);
      const p = inert.createElement("span");
      p.dataset.linkedAttachment = asset.uploadId;
      p.dataset.linkedAttachmentFilename = asset.filename;
      p.textContent = asset.filename;
      reference.replaceWith(p);
      continue;
    }

    if (asset.intent === "inline" && asset.contentId) {
      inlineAssetIds.push(asset.id);
      const i = inert.createElement("img");
      i.setAttribute("src", `cid:${asset.contentId}`);
      i.alt = asset.filename;
      i.title = asset.filename;
      reference.replaceWith(i);
      continue;
    }

    reference.remove();
  }

  const storedImages = Array.from(
    wrapper.querySelectorAll("img[data-stored-owner]"),
    (image) => {
      const ownerId = image.dataset.storedOwner ?? "";
      const contentId = (image.getAttribute("src") ?? "").replace(/^cid:/u, "");
      delete image.dataset.storedOwner;

      return { ownerId, contentId };
    }
  );

  return {
    bodyHtml: wrapper.innerHTML,
    inlineAssetIds,
    linkedAssetIds,
    storedImages,
  };
}

const casesPath = process.argv[2] ?? join(here, "cases.json");
const cases = JSON.parse(await Bun.file(casesPath).text());
const results = [];

for (const entry of cases) {
  const [name, html, kind] = entry;
  const ed = mk(kind === "paste" ? "" : html);

  if (kind === "paste") {
    // What pasting this HTML into an empty composer gave (prosemirror-view clipboard parse + paste rules).
    const event = new dom.window.Event("paste");
    ed.view.pasteHTML(html, event);
    results.push({
      name,
      kind,
      input: html,
      html: ed.getHTML(),
      plain: plain(ed),
    });
    ed.destroy();
    continue;
  }

  const html0 = ed.getHTML();
  const plain0 = plain(ed);
  const sent0 = sent(html0);
  ed.commands.insertContentAt(1, "Z");
  results.push({
    name,
    kind: "load",
    input: html,
    html: html0,
    plain: plain0,
    ...sent0,
    afterEdit: { html: ed.getHTML(), plain: plain(ed) },
  });
  ed.destroy();
}

if (process.argv[2]) {
  for (const r of results) {
    console.log(
      `### ${r.name}\nIN : ${r.input}\nOUT: ${r.html}\nPLAIN: ${JSON.stringify(r.plain)}\n${r.bodyHtml === undefined ? "" : `SENT: ${r.bodyHtml}\nAFTER EDIT: ${r.afterEdit.html}\nAFTER PLAIN: ${JSON.stringify(r.afterEdit.plain)}\n`}`
    );
  }
} else {
  await Bun.write(
    join(here, "golden.json"),
    `${JSON.stringify(
      {
        generatedBy: "tiptap-probe.mjs (Tiptap 3.35.2)",
        session: { assets: ASSETS, linked: [...LINKED] },
        cases: results,
      },
      null,
      2
    )}\n`
  );
  console.log(`wrote ${results.length} cases`);
}
