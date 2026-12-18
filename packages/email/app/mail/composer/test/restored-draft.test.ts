/// <reference types="bun" />
import { expect, it } from "bun:test";

import { JSDOM } from "jsdom";

import type { SavedDraft } from "../../../../shared/api/groups/compose.ts";
import { restoredDraftHtml, restoredFiles } from "../opening.ts";

it("retains a MIME draft's referenced inline upload through the editor's next save", () => {
  const { window } = new JSDOM();
  Reflect.set(globalThis, "DOMParser", window.DOMParser);

  try {
    const draft: SavedDraft = {
      id: "draft",
      kind: "compose",
      sourceEmailId: null,
      forwardedAttachmentIds: null,
      conversationId: null,
      replyMode: null,
      to: [],
      cc: [],
      bcc: [],
      replyTo: null,
      subject: "",
      editorHtml: null,
      bodyText: "See photo",
      bodyHtml: '<p>See photo<img src="cid:pic%40example.test"></p>',
      attachments: [
        {
          assetId: "photo",
          uploadId: "upload-photo",
          disposition: "inline",
          filename: "photo.png",
          size: 84,
          contentType: "image/png",
          contentId: "pic@example.test",
        },
      ],
      version: 1,
      updatedAt: "2026-12-10T00:00:00.000Z",
    };

    const html = restoredDraftHtml(draft);
    expect(html).toBe(
      '<p>See photo<span data-composer-asset="photo" data-composer-asset-intent="inline"></span></p>'
    );
    expect(
      restoredFiles("box", draft, html).map((file) => [
        file.id,
        file.uploadId,
        file.intent,
        file.contentId,
      ])
    ).toEqual([["photo", "upload-photo", "inline", "pic@example.test"]]);
  } finally {
    Reflect.deleteProperty(globalThis, "DOMParser");
    window.close();
  }
});
