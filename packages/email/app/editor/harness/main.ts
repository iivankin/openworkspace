/**
 * Editor harness: one RichTextEditor with a fake upload session, plus
 * `window.__editor` for tests to read the engine (content, selection).
 * Query: ?html=<initial html>&readonly=1
 */
import { Effect, Layer, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";

import { EditorSession, makeEditorSession } from "../editor-session.ts";
import type { EditorAsset, EditorAssetSource } from "../engine.ts";
import { RichTextEditor, richTextEditorProps } from "../rich-text-editor.ts";

class FakeUploads implements EditorAssetSource {
  assets: EditorAsset[] = [];
  linked = new Set<string>();
  private listeners = new Set<() => void>();
  getSnapshot = () => ({ assets: this.assets, linkedAssetIds: this.linked });
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => void this.listeners.delete(listener);
  };
  add(asset: EditorAsset) {
    this.assets = [...this.assets, asset];
    this.publish();
  }
  publish() {
    for (const listener of this.listeners) listener();
  }
}

// A 1×1 PNG, as a blob preview.
const PIXEL = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  ),
  (c) => c.charCodeAt(0)
);

const params = new URLSearchParams(location.search);
const uploads = new FakeUploads();
const session = makeEditorSession({ assets: uploads, reportDelay: 180 });
let counter = 0;

const HarnessMessage = UiSchema.TaggedEnum({
  ChangedEditor: { html: Schema.String, text: Schema.String },
  RequestedEditorSend: {},
});

const Harness = Html.component({
  name: "Harness",
  model: Schema.Struct({
    html: Schema.String,
    text: Schema.String,
    sends: Schema.Number,
  }),
  message: HarnessMessage,
}).make({
  init: () => ({ html: "", text: "", sends: 0 }),
  update: {
    ChangedEditor: ($, { html, text }) => $.evolve({ html, text }),
    RequestedEditorSend: ($) => $.evolve({ sends: (n) => n + 1 }),
  },
  view: (h, model) =>
    h.div.children(
      RichTextEditor(h, {
        props: richTextEditorProps({
          label: "Message body",
          placeholder: "Write a message",
          initialHtml: params.get("html") ?? "",
          readonly: params.get("readonly") === "1",
          inserts: [{ id: "snippet", label: "Insert snippet" }],
        }),
        onEmit: {
          Changed: ({ html, text }) =>
            HarnessMessage.ChangedEditor({ html, text }),
          RequestedSend: () => HarnessMessage.RequestedEditorSend(),
          RequestedInsertImage: () => undefined,
          RequestedInsert: () => undefined,
          StartedEdit: () => undefined,
          DraggedFiles: () => undefined,
        },
      }),
      h.pre.attrs({ "data-testid": "html", hidden: "" }).children(model.html),
      h.span
        .attrs({ "data-testid": "sends", hidden: "" })
        .children(String(model.sends))
    ),
});

const App = Harness.pipe(
  Component.provide(Layer.succeed(EditorSession)(session))
);

/** An element the harness page (index.html) always has. */
const pageElement = (selector: string) => {
  const found = document.querySelector(selector);

  if (!found) throw new Error(`The harness page has no ${selector}`);

  return found;
};

Layer.launch(BrowserHost.mount(App, {}, pageElement("#app"))).pipe(
  Effect.runFork
);

const addAsset = (intent: "inline" | "attachment", linked: boolean) => {
  const id = `asset-${++counter}`;

  const filename =
    intent === "inline" ? `pixel-${counter}.png` : `file-${counter}.pdf`;

  uploads.add({
    id,
    uploadId: `up-${counter}`,
    filename,
    size: 2048,
    intent,
    contentId: intent === "inline" ? `${id}@test` : null,
    previewUrl:
      intent === "inline"
        ? URL.createObjectURL(new Blob([PIXEL], { type: "image/png" }))
        : null,
    status: "uploaded",
  });
  session.engine().insertAssets([{ id, intent }]);

  if (linked) {
    uploads.linked = new Set([...uploads.linked, id]);
    uploads.publish();
  }
};

pageElement("#add-image").addEventListener("click", () =>
  addAsset("inline", false)
);

pageElement("#add-file").addEventListener("click", () =>
  addAsset("attachment", false)
);

pageElement("#link-file").addEventListener("click", () =>
  addAsset("attachment", true)
);

declare global {
  var __editor: ReturnType<typeof session.engine>;
  var __session: typeof session;
}

window.__editor = session.engine();

window.__session = session;
