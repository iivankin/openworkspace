import {
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  version,
} from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
// oxlint-disable-next-line import/default -- Vite's ?url import has a default export
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  LinkTarget,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";

import "pdfjs-dist/web/pdf_viewer.css";

import { pdfjsAssetUrls } from "../../shared/pdfjs-assets.ts";
import {
  getPdfTranslationLayout,
  withTranslations,
} from "./pdf-translation-layout.ts";
import type { PdfTranslationLayout } from "./pdf-translation-layout.ts";

GlobalWorkerOptions.workerSrc = workerUrl;

/** What the viewer tells the preview about itself as it goes. */
export type PdfViewerEvent =
  | { readonly _tag: "Opened"; readonly pageCount: number }
  | { readonly _tag: "TurnedPage"; readonly page: number }
  | { readonly _tag: "Zoomed"; readonly scale: number }
  | {
      readonly _tag: "Found";
      readonly current: number;
      readonly total: number;
    }
  | { readonly _tag: "Failed"; readonly message: string }
  | {
      readonly _tag: "MeasuredPage";
      readonly page: number;
      /** The lines to translate; null when the page has no selectable text. */
      readonly segments: readonly string[] | null;
      readonly error: string | null;
    }
  | { readonly _tag: "DrewTranslation"; readonly page: number }
  | { readonly _tag: "FailedTranslation"; readonly page: number };

export type PdfViewerHandle = ReturnType<typeof openPdfViewer>;

/**
 * A pdf.js viewer in `container` (scrolling) around `pages`: opens `url`,
 * fits it to the width, and reports pages, zoom, find matches and failures.
 * Read-only: no form editing, document scripts or automatic downloads.
 */
export function openPdfViewer(
  container: HTMLDivElement,
  pages: HTMLDivElement,
  url: string,
  emit: (event: PdfViewerEvent) => void
) {
  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };
  const eventBus = new EventBus();

  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
  });

  const findController = new PDFFindController({ eventBus, linkService });

  const viewer = new PDFViewer({
    container,
    viewer: pages,
    eventBus,
    linkService,
    findController,
    annotationMode: AnnotationMode.ENABLE,
    maxCanvasPixels: 16_777_216,
  });

  linkService.setViewer(viewer);
  let document: PDFDocumentProxy | null = null;

  // Re-fit when the viewport changes: PDFViewer's own observer updates
  // dimensions, but doesn't recalculate named zoom levels.
  const resize = new ResizeObserver(() => {
    if (!viewer.pdfDocument) return;

    if (viewer.currentScaleValue === "page-width") {
      viewer.currentScaleValue = "page-width";
    }

    viewer.update();
  });

  resize.observe(container);

  eventBus.on(
    "pagesinit",
    () => {
      viewer.currentScaleValue = "page-width";
      emit({ _tag: "Opened", pageCount: viewer.pagesCount });
    },
    listen
  );
  eventBus.on(
    "pagechanging",
    ({ pageNumber }: { pageNumber: number }) =>
      emit({ _tag: "TurnedPage", page: pageNumber }),
    listen
  );
  eventBus.on(
    "scalechanging",
    ({ scale }: { scale: number }) => emit({ _tag: "Zoomed", scale }),
    listen
  );

  const matches = ({
    matchesCount,
  }: {
    matchesCount: { current: number; total: number };
  }) =>
    emit({
      _tag: "Found",
      current: matchesCount.current,
      total: matchesCount.total,
    });

  eventBus.on("updatefindmatchescount", matches, listen);
  eventBus.on("updatefindcontrolstate", matches, listen);
  eventBus.on(
    "pagerendered",
    ({ error }: { error?: Error }) => {
      if (error) emit({ _tag: "Failed", message: "Could not render this PDF" });
    },
    listen
  );

  const task = getDocument({
    url,
    ...pdfjsAssetUrls(version),
    enableXfa: false,
  });

  void task.promise
    .then(async (pdf) => {
      if (lifetime.signal.aborted) return;
      document = pdf;
      linkService.setDocument(pdf);
      viewer.setDocument(pdf);
      // PDFViewer reports initialization failures via its pages promise.
      await viewer.pagesPromise;
    })
    .catch((cause: unknown) => {
      if (lifetime.signal.aborted) return;
      emit({
        _tag: "Failed",
        message:
          cause instanceof Error && cause.name === "PasswordException"
            ? "This PDF requires a password"
            : "Could not open this PDF",
      });
    });

  /* ---------------- translation overlay ---------------- */

  const layouts = new Map<number, Promise<PdfTranslationLayout>>();

  const layoutOf = (page: number) => {
    let layout = layouts.get(page);

    if (!layout && document) {
      const pdf = document;
      layout = pdf.getPage(page).then(getPdfTranslationLayout);
      layouts.set(page, layout);
      // A failure is reported, not kept: asking again tries again.
      layout.catch(() => layouts.delete(page));
    }

    return layout;
  };

  let overlay: {
    readonly page: number;
    readonly texts: readonly string[];
    readonly language: string;
    dispose: () => void;
  } | null = null;

  const drawOverlay = (
    page: number,
    texts: readonly string[],
    language: string
  ) => {
    overlay?.dispose();
    const view = viewer.getPageView(page - 1);
    const pdf = document;

    if (!view || !pdf) {
      overlay = null;

      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | undefined;
    const section = window.document.createElement("section");
    section.className = "pdf-translation-overlay";
    section.setAttribute("aria-label", "PDF translation");
    section.lang = language;
    const canvas = window.document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    section.appendChild(canvas);

    const current = {
      page,
      texts,
      language,
      dispose: () => {
        cancelled = true;
        renderTask?.cancel();
        section.remove();
        view.div.classList.remove("pdf-page-translated");
      },
    };

    overlay = current;

    void (async () => {
      const source = await layoutOf(page);

      if (!source) throw new Error("PDF is not loaded");
      const layout = withTranslations(source, texts);
      const pdfPage = await pdf.getPage(page);

      if (cancelled) return;
      const viewport = view.viewport.clone();

      const ratio = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(16_777_216 / (viewport.width * viewport.height))
      );

      canvas.width = Math.ceil(viewport.width * ratio);
      canvas.height = Math.ceil(viewport.height * ratio);
      const omitted = new Set(layout.omittedOperations);
      renderTask = pdfPage.render({
        canvas,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        annotationMode: AnnotationMode.DISABLE,
        operationsFilter: (index: number) => !omitted.has(index),
      });
      await renderTask.promise;

      if (cancelled) return;

      const layer = window.document.createElement("div");
      layer.className = "pdf-translated-text";
      layer.style.width = `${layout.width}px`;
      layer.style.height = `${layout.height}px`;
      // PDF.js rounds page dimensions to device pixels. Match the canvas CSS size.
      layer.style.transform = `scale(${view.div.clientWidth / layout.width}, ${view.div.clientHeight / layout.height})`;
      const measure = window.document.createElement("canvas").getContext("2d");

      if (!measure) throw new Error("No 2D canvas to measure text");

      for (const block of layout.blocks) {
        const span = window.document.createElement("span");
        span.textContent = block.text;
        span.dir = "auto";
        const font = `${block.italic ? "italic" : "normal"} ${block.bold ? "bold" : "normal"}`;
        measure.font = `${font} ${block.fontSize}px ${block.fontFamily}`;

        // Stay inside the source line's bounds so a longer translation cannot
        // overwrite neighbouring table cells. Preserve its vertical centre.
        const size =
          block.fontSize *
          Math.min(
            1,
            block.width / Math.max(1, measure.measureText(block.text).width)
          );

        Object.assign(span.style, {
          left: `${block.x}px`,
          top: `${block.y + (block.fontSize - size) / 2}px`,
          width: `${block.width}px`,
          font: `${font} ${size}px / 1 ${block.fontFamily}`,
        });
        layer.appendChild(span);
      }

      section.appendChild(layer);
      view.div.appendChild(section);
      view.div.classList.add("pdf-page-translated");
      emit({ _tag: "DrewTranslation", page });
    })().catch(() => {
      if (cancelled) return;
      current.dispose();

      if (overlay === current) overlay = null;
      emit({ _tag: "FailedTranslation", page });
    });
  };

  // A page drawn again (zoom, scrolling back) loses the overlay: lay it over again.
  eventBus.on(
    "pagerendered",
    ({ pageNumber }: { pageNumber: number }) => {
      if (overlay && overlay.page === pageNumber) {
        drawOverlay(overlay.page, overlay.texts, overlay.language);
      }
    },
    listen
  );

  return {
    goToPage(target: number) {
      if (
        Number.isInteger(target) &&
        target >= 1 &&
        target <= viewer.pagesCount
      ) {
        viewer.currentPageNumber = target;
      }

      // Reported even when unchanged, so a typed page number snaps back.
      emit({ _tag: "TurnedPage", page: viewer.currentPageNumber || 1 });
    },
    zoomIn: () => viewer.increaseScale(),
    zoomOut: () => viewer.decreaseScale(),
    fitWidth: () => {
      viewer.currentScaleValue = "page-width";
    },
    find(query: string, again: boolean, previous: boolean) {
      eventBus.dispatch("find", {
        source: container,
        type: again ? "again" : "",
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
      });
    },
    /** Reports the page's lines to translate (or why it can't be translated). */
    measure(page: number) {
      const layout = layoutOf(page);

      if (!layout) return;
      void layout.then(
        (value) =>
          emit({
            _tag: "MeasuredPage",
            page,
            segments:
              value.blocks.length === 0
                ? null
                : value.blocks
                    .filter((block) => block.translate)
                    .map((block) => block.text),
            error: null,
          }),
        (cause: unknown) =>
          emit({
            _tag: "MeasuredPage",
            page,
            segments: null,
            error:
              cause instanceof Error
                ? cause.message
                : "Could not read this page's text",
          })
      );
    },
    showTranslation(page: number, texts: readonly string[], language: string) {
      if (
        overlay &&
        overlay.page === page &&
        overlay.language === language &&
        overlay.texts.join("\u0000") === texts.join("\u0000")
      ) {
        return;
      }

      drawOverlay(page, texts, language);
    },
    hideTranslation() {
      overlay?.dispose();
      overlay = null;
    },
    get ready() {
      return document !== null;
    },
    destroy() {
      overlay?.dispose();
      overlay = null;
      resize.disconnect();
      lifetime.abort();

      // SAFETY: PDF.js accepts null to detach (setDocument checks for it);
      // its generated declaration omits null.
      const detach = viewer.setDocument as (
        document: PDFDocumentProxy | null
      ) => void;

      detach.call(viewer, null);
      linkService.setDocument(null);
      void task.destroy();
    },
  };
}
