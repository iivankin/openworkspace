/**
 * What the reader sends out of the page: a message to the print dialog, and
 * a file the app serves to the downloads. Services, so the reader's Commands
 * touch no `document` or `window`, and a test can provide its own Layer.
 */
import { Context, Effect, Layer, Schema } from "effect";

import { escapeHtml, quotedContextHtml } from "../../shared/mail-html.ts";

/** One message as it is printed: a plain header block, then its body. */
export const PrintPage = Schema.Struct({
  subject: Schema.String,
  /** The header block's rows: label, value. */
  rows: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  /** `document`: `body` is the reader's HTML document; `text`: plain text. */
  format: Schema.Literals(["document", "text"]),
  body: Schema.String,
  /** A quote kept apart from the body, printed after it. */
  quotedText: Schema.NullOr(Schema.String),
});

export type PrintPage = typeof PrintPage.Type;

export class MessagePrinter extends Context.Service<
  MessagePrinter,
  { readonly print: (page: PrintPage) => Effect.Effect<void> }
>()("mail/MessagePrinter") {
  /** Prints through a throwaway hidden iframe, removed after printing. */
  static readonly layerBrowser = Layer.sync(MessagePrinter)(() => ({
    print: (page) => Effect.sync(() => printInFrame(page)),
  }));
}

function printInFrame(page: PrintPage) {
  const header = `
    <h1 style="font:600 20px/1.3 system-ui,sans-serif;margin:0 0 12px">${escapeHtml(page.subject)}</h1>
    <table style="font:13px/1.5 system-ui,sans-serif;color:#444;border-collapse:collapse;margin-bottom:16px">
      ${page.rows.map(([label, value]) => `<tr><td style="padding-right:12px;color:#888">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join("")}
    </table>
    <hr style="border:0;border-top:1px solid #ddd;margin:0 0 16px">`;

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText =
    "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.append(frame);
  const doc = frame.contentDocument;

  if (!doc) {
    frame.remove();

    return;
  }

  doc.open();
  doc.write(
    page.format === "document"
      ? page.body
      : "<!doctype html><html><head><meta charset=utf-8></head><body></body></html>"
  );

  if (page.format === "document") {
    doc.body.insertAdjacentHTML(
      "beforeend",
      quotedContextHtml(page.quotedText)
    );
  } else {
    const pre = doc.createElement("pre");
    pre.style.cssText =
      "font:14px/1.6 system-ui,sans-serif;white-space:pre-wrap;margin:0";
    pre.textContent = [page.body, page.quotedText].filter(Boolean).join("\n\n");
    doc.body.append(pre);
  }

  doc.title = page.subject;
  doc.body.style.margin = "24px";
  doc.body.insertAdjacentHTML("afterbegin", header);
  doc.close();
  const cleanup = () => window.setTimeout(() => frame.remove(), 1000);
  frame.contentWindow?.addEventListener("afterprint", cleanup, {
    once: true,
  });
  // Let images in the copied body settle before the print dialog snapshots it.
  window.setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  }, 250);
}

export class LinkDownloads extends Context.Service<
  LinkDownloads,
  {
    /** Saves what `href` serves under `filename`, as a download link would. */
    readonly save: (href: string, filename: string) => Effect.Effect<void>;
  }
>()("mail/LinkDownloads") {
  static readonly layerBrowser = Layer.sync(LinkDownloads)(() => ({
    save: (href, filename) =>
      Effect.sync(() => {
        const link = document.createElement("a");
        link.href = href;
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
      }),
  }));
}
