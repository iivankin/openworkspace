import { Icon } from "@open-workspace/core/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ChevronLeft,
  ChevronRight,
  Languages,
  Minus,
  Plus,
  Search,
} from "lucide";

import { TranslateSegments } from "./api.ts";
import type { PdfViewerEvent } from "./pdf-engine.ts";
import {
  BROWSER_LANGUAGE,
  languageChoices,
  languageName,
} from "./translation.ts";
import { ActionMenu } from "./ui.ts";

/* ------------------------------------------------------------------ */
/* The pdf.js mount                                                    */
/* ------------------------------------------------------------------ */

/** Something the toolbar asks the viewer to do; `seq` tells one request from the next. */
const ViewerRequest = Schema.Struct({
  seq: Schema.Number,
  kind: Schema.Literals(["goToPage", "zoomIn", "zoomOut", "fitWidth", "find"]),
  page: Schema.Number,
  query: Schema.String,
  again: Schema.Boolean,
  previous: Schema.Boolean,
});

type ViewerRequest = typeof ViewerRequest.Type;

/** The translation shown over the current page: its lines once they are translated. */
const ViewerTranslation = Schema.Struct({
  page: Schema.Number,
  language: Schema.String,
  texts: Schema.NullOr(Schema.Array(Schema.String)),
});

let engine: Promise<typeof import("./pdf-engine.ts")> | undefined;

/** pdf.js and its viewer, a chunk of their own loaded with the first PDF. */
function loadEngine() {
  engine ??= import("./pdf-engine.ts").catch((cause: unknown) => {
    engine = undefined;
    throw cause;
  });

  return engine;
}

/**
 * Shows a PDF in the element (the scrolling region) with pdf.js: carries out
 * the toolbar's requests, lays a page's translation over it, and reports
 * pages, zoom, matches, a page's lines to translate, and failures.
 */
export const ShowPdf = Mount.makeStream(
  "mail/ShowPdf",
  {
    args: {
      url: Schema.String,
      request: Schema.NullOr(ViewerRequest),
      translation: Schema.NullOr(ViewerTranslation),
    },
  },
  (node: HTMLDivElement, args, changes) =>
    Stream.callback<PdfViewerEvent>((queue) =>
      Effect.gen(function* () {
        const loaded = yield* Effect.tryPromise(() => loadEngine()).pipe(
          Effect.option
        );

        if (loaded._tag === "None") {
          Queue.offerUnsafe(queue, {
            _tag: "Failed",
            message: "Could not open this PDF",
          });

          return yield* Effect.never;
        }

        let opened = false;
        let { translation } = args;
        let measured = 0;
        let lastSeq = args.request?.seq ?? 0;

        const showTranslation = () => {
          if (!translation) {
            measured = 0;
            viewer.hideTranslation();

            return;
          }

          if (!opened) return;

          if (translation.page !== measured) {
            measured = translation.page;
            viewer.measure(translation.page);
          }

          if (translation.texts) {
            viewer.showTranslation(
              translation.page,
              translation.texts,
              translation.language
            );
          } else viewer.hideTranslation();
        };

        const carryOut = (request: ViewerRequest) => {
          switch (request.kind) {
            case "goToPage": {
              return viewer.goToPage(request.page);
            }

            case "zoomIn": {
              return viewer.zoomIn();
            }

            case "zoomOut": {
              return viewer.zoomOut();
            }

            case "fitWidth": {
              return viewer.fitWidth();
            }

            case "find": {
              return viewer.find(
                request.query,
                request.again,
                request.previous
              );
            }

            default: {
              return request.kind satisfies never;
            }
          }
        };

        const pages = document.createElement("div");
        pages.className = "pdfViewer";

        const viewer = yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.replaceChildren(pages);

            return loaded.value.openPdfViewer(
              node,
              pages,
              args.url,
              (event) => {
                if (event._tag === "Opened") {
                  opened = true;
                  // After this report: the page the translation measures is known.
                  queueMicrotask(showTranslation);
                }

                Queue.offerUnsafe(queue, event);
              }
            );
          }),
          (mounted) =>
            Effect.sync(() => {
              mounted.destroy();
              pages.remove();
            })
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.request && next.request.seq !== lastSeq) {
              lastSeq = next.request.seq;

              if (opened) carryOut(next.request);
            }

            translation = next.translation;
            showTranslation();
          })
        );

        return yield* Effect.never;
      })
    )
);

/* ------------------------------------------------------------------ */
/* The viewer with its toolbar                                         */
/* ------------------------------------------------------------------ */

/** Asks for a page's translation again after it failed. */
const RetryPageTranslation = Command.make(
  "mail/RetryPageTranslation",
  {
    args: {
      mailboxId: Schema.String,
      messageId: Schema.String,
      language: Schema.String,
      segments: Schema.Array(Schema.String),
    },
  },
  (args) => TranslateSegments.invalidate(args).pipe(Effect.as(Component.noop))
);

export const PdfViewerProps = Schema.Struct({
  /** The PDF (or an office file's PDF from the server's conversion). */
  url: Schema.String,
  filename: Schema.String,
  mailboxId: Schema.String,
  messageId: Schema.String,
  translationEnabled: Schema.Boolean,
});

const Measured = Schema.Struct({
  page: Schema.Number,
  segments: Schema.NullOr(Schema.Array(Schema.String)),
  error: Schema.NullOr(Schema.String),
});

/** The document: loading, open, or failed (also after it opened). */
const PdfDocument = UiSchema.TaggedEnum({
  Loading: {},
  Open: {},
  Failed: { message: Schema.String },
});

const PdfViewerModel = Schema.Struct({
  document: PdfDocument,
  page: Schema.Number,
  pageCount: Schema.Number,
  /** What the page field shows: the page, or what is being typed. */
  pageInput: Schema.String,
  scale: Schema.Number,
  query: Schema.String,
  matches: Schema.Struct({ current: Schema.Number, total: Schema.Number }),
  seq: Schema.Number,
  request: Schema.NullOr(ViewerRequest),
  translating: Schema.Boolean,
  language: Schema.String,
  languageMenu: Schema.Boolean,
  /** The current page's lines, as the viewer read them. */
  measured: Schema.NullOr(Measured),
  /** The page whose translation couldn't be drawn. */
  overlayFailed: Schema.NullOr(Schema.Number),
});

type PdfViewerModel = typeof PdfViewerModel.Type;

export const PdfViewerMessage = UiSchema.TaggedEnum({
  OpenedPdf: { pageCount: Schema.Number },
  TurnedPdfPage: { page: Schema.Number },
  ZoomedPdf: { scale: Schema.Number },
  FoundInPdf: { current: Schema.Number, total: Schema.Number },
  FailedPdf: { message: Schema.String },
  MeasuredPdfPage: {
    page: Schema.Number,
    segments: Schema.NullOr(Schema.Array(Schema.String)),
    error: Schema.NullOr(Schema.String),
  },
  DrewPdfTranslation: { page: Schema.Number },
  FailedPdfTranslation: { page: Schema.Number },
  ClickedPreviousPage: {},
  ClickedNextPage: {},
  UpdatedPageInput: { value: Schema.String },
  SubmittedPageInput: {},
  ClickedZoomOut: {},
  ClickedZoomIn: {},
  ClickedFitWidth: {},
  UpdatedFindQuery: { value: Schema.String },
  ClickedFindMatch: { previous: Schema.Boolean },
  ClickedTranslate: {},
  RequestedOpenLanguageMenu: {},
  RequestedCloseLanguageMenu: {},
  PickedLanguage: { value: Schema.String },
  ClickedRetryTranslation: {},
});

type Msg = typeof PdfViewerMessage.Type;

/** A request to the viewer, the next in sequence. */
const ask = (
  model: PdfViewerModel,
  request: Omit<
    ViewerRequest,
    "seq" | "page" | "query" | "again" | "previous"
  > &
    Partial<ViewerRequest>
) => ({
  seq: model.seq + 1,
  request: {
    page: 0,
    query: "",
    again: false,
    previous: false,
    ...request,
    seq: model.seq + 1,
  },
});

const pageArgs = (props: typeof PdfViewerProps.Type, model: PdfViewerModel) =>
  props.translationEnabled &&
  model.translating &&
  model.measured !== null &&
  model.measured.page === model.page &&
  model.measured.segments !== null &&
  model.measured.segments.length > 0
    ? {
        mailboxId: props.mailboxId,
        messageId: props.messageId,
        language: model.language,
        segments: model.measured.segments,
      }
    : undefined;

/**
 * A PDF in the attachment preview: pdf.js pages in a scrolling region, a
 * toolbar to turn pages, zoom and find, and (when the workspace translates)
 * the current page translated in place.
 */
export const PdfViewer = Html.component({
  name: "PdfViewer",
  props: PdfViewerProps,
  model: PdfViewerModel,
  message: PdfViewerMessage,
  queries: {
    translation: {
      query: TranslateSegments,
      dropPrevious: true,
      args: ({ props, model }) => pageArgs(props, model),
    },
  },
  // The viewer is opened afresh after history moves; so is its state.
  restore: false,
}).make({
  init: () => ({
    document: PdfDocument.Loading(),
    page: 1,
    pageCount: 0,
    pageInput: "1",
    scale: 1,
    query: "",
    matches: { current: 0, total: 0 },
    seq: 0,
    request: null,
    translating: false,
    language: BROWSER_LANGUAGE,
    languageMenu: false,
    measured: null,
    overlayFailed: null,
  }),
  update: {
    OpenedPdf: ($, { pageCount }) =>
      $.model.document._tag === "Failed"
        ? $.model
        : $.evolve({ document: PdfDocument.Open(), pageCount }),
    // Turning the page (scrolling, the arrows) replaces whatever was typed.
    TurnedPdfPage: ($, { page }) => $.evolve({ page, pageInput: String(page) }),
    ZoomedPdf: ($, { scale }) => $.evolve({ scale }),
    FoundInPdf: ($, { current, total }) =>
      $.evolve({ matches: { current, total } }),
    FailedPdf: ($, { message }) =>
      $.evolve({ document: PdfDocument.Failed({ message }) }),
    MeasuredPdfPage: ($, measured) => $.evolve({ measured }),
    DrewPdfTranslation: ($, { page }) =>
      $.model.overlayFailed === page
        ? $.evolve({ overlayFailed: null })
        : $.model,
    FailedPdfTranslation: ($, { page }) => $.evolve({ overlayFailed: page }),
    ClickedPreviousPage: ($) =>
      $.evolve(ask($.model, { kind: "goToPage", page: $.model.page - 1 })),
    ClickedNextPage: ($) =>
      $.evolve(ask($.model, { kind: "goToPage", page: $.model.page + 1 })),
    UpdatedPageInput: ($, { value }) => $.evolve({ pageInput: value }),
    SubmittedPageInput: ($) =>
      $.evolve(
        ask($.model, { kind: "goToPage", page: Number($.model.pageInput) })
      ),
    ClickedZoomOut: ($) => $.evolve(ask($.model, { kind: "zoomOut" })),
    ClickedZoomIn: ($) => $.evolve(ask($.model, { kind: "zoomIn" })),
    ClickedFitWidth: ($) => $.evolve(ask($.model, { kind: "fitWidth" })),
    // Highlighted matches sit in the original's text layer: finding shows the original.
    UpdatedFindQuery: ($, { value }) =>
      $.evolve({
        query: value,
        translating: false,
        ...ask($.model, { kind: "find", query: value }),
      }),
    ClickedFindMatch: ($, { previous }) =>
      $.evolve({
        translating: false,
        ...ask($.model, {
          kind: "find",
          query: $.model.query,
          again: true,
          previous,
        }),
      }),
    ClickedTranslate: ($) =>
      $.evolve({ translating: !$.model.translating, overlayFailed: null }),
    RequestedOpenLanguageMenu: ($) => $.evolve({ languageMenu: true }),
    RequestedCloseLanguageMenu: ($) => $.evolve({ languageMenu: false }),
    PickedLanguage: ($, { value }) =>
      $.evolve({ language: value, languageMenu: false, overlayFailed: null }),
    ClickedRetryTranslation: ($) => {
      const args = pageArgs($.props, $.model);

      return args ? $.run(RetryPageTranslation.make(args)) : $.model;
    },
  },
  view: (h, model) => {
    const { props } = h;
    const pdf = model.document;
    const disabled = pdf._tag !== "Open";
    const { translation } = h.queries;

    const texts =
      model.translating && AsyncResult.isSuccess(translation)
        ? translation.value
        : null;

    const busy =
      model.translating &&
      pageArgs(props, model) !== undefined &&
      (AsyncResult.isInitial(translation) || translation.waiting);

    const failure = AsyncResult.isFailure(translation)
      ? AsyncResult.error(translation)
      : null;

    const measuredHere =
      model.measured !== null && model.measured.page === model.page
        ? model.measured
        : null;

    const problem = model.translating
      ? model.overlayFailed === model.page
        ? "Could not render the translated page"
        : (measuredHere?.error ??
          (failure === null
            ? null
            : failure._tag === "Some"
              ? failure.value.message
              : "Could not translate this page"))
      : null;

    return h.div.class("pdf-preview").children(
      Toolbar(h, model, disabled),
      props.translationEnabled &&
        h.div.class("pdf-translate-bar").children(
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(disabled)
            .on("click", PdfViewerMessage.ClickedTranslate())
            .children(
              busy
                ? h.span.class("mx-spin pdf-spin").attr("aria-hidden", "true")
                : Icon(h, Languages),
              model.translating ? "Show original" : "Translate"
            ),
          ActionMenu(h, {
            key: "pdf-language",
            open: model.languageMenu,
            label: `PDF translation language: ${languageName(model.language)}`,
            icon: Languages,
            text: languageName(model.language),
            triggerClass: "mx-icon-btn mx-with-text pdf-language",
            heading: "Translation language",
            items: languageChoices(model.language).map((code) => ({
              value: code,
              label: languageName(code),
            })),
            onOpen: PdfViewerMessage.RequestedOpenLanguageMenu(),
            onClose: PdfViewerMessage.RequestedCloseLanguageMenu(),
            onPick: (value) => PdfViewerMessage.PickedLanguage({ value }),
          }),
          problem !== null &&
            h.div
              .class("pdf-translate-problem")
              .attr("role", "alert")
              .children(
                problem,
                failure !== null &&
                  model.overlayFailed !== model.page &&
                  measuredHere?.error == null &&
                  h.button
                    .class("btn btn-quiet btn-sm")
                    .attr("type", "button")
                    .disabled(busy)
                    .on("click", PdfViewerMessage.ClickedRetryTranslation())
                    .children("Retry")
              ),
          model.translating &&
            measuredHere !== null &&
            measuredHere.error === null &&
            measuredHere.segments === null &&
            h.span
              .class("pdf-translate-note")
              .attr("role", "status")
              .children("No selectable text on this page")
        ),
      h.div.class("pdf-stage").children(
        h.div
          .class("pdf-scroll")
          .attrs({
            role: "region",
            "aria-label": `PDF: ${props.filename}`,
            tabindex: "0",
          })
          .onMount(
            ShowPdf({
              url: props.url,
              request: model.request,
              translation: model.translating
                ? {
                    page: model.page,
                    language: model.language,
                    texts,
                  }
                : null,
            }).pipe(Mount.map(toMessage))
          ),
        disabled &&
          h.div
            .class("pdf-cover")
            .attr("role", "status")
            .children(
              pdf._tag === "Failed"
                ? pdf.message
                : [
                    h.span.class("mx-spin").attr("aria-hidden", "true"),
                    h.span.class("sr-only").children("Loading PDF"),
                  ]
            )
      )
    );
  },
});

function toMessage(event: PdfViewerEvent) {
  switch (event._tag) {
    case "Opened": {
      return PdfViewerMessage.OpenedPdf({ pageCount: event.pageCount });
    }

    case "TurnedPage": {
      return PdfViewerMessage.TurnedPdfPage({ page: event.page });
    }

    case "Zoomed": {
      return PdfViewerMessage.ZoomedPdf({ scale: event.scale });
    }

    case "Found": {
      return PdfViewerMessage.FoundInPdf({
        current: event.current,
        total: event.total,
      });
    }

    case "Failed": {
      return PdfViewerMessage.FailedPdf({ message: event.message });
    }

    case "MeasuredPage": {
      return PdfViewerMessage.MeasuredPdfPage({
        page: event.page,
        segments: event.segments === null ? null : [...event.segments],
        error: event.error,
      });
    }

    case "DrewTranslation": {
      return PdfViewerMessage.DrewPdfTranslation({ page: event.page });
    }

    case "FailedTranslation": {
      return PdfViewerMessage.FailedPdfTranslation({ page: event.page });
    }

    default: {
      return event satisfies never;
    }
  }
}

type H = Html.H<Msg>;

const ToolButton = (
  h: H,
  label: string,
  icon: Parameters<typeof Icon>[1],
  disabled: boolean,
  message: Msg
) =>
  h.button
    .class("mx-icon-btn pdf-tool")
    .attrs({ type: "button", "aria-label": label, title: label })
    .disabled(disabled)
    .on("click", message)
    .children(Icon(h, icon));

function Toolbar(h: H, model: PdfViewerModel, disabled: boolean) {
  const pages = model.pageCount;
  const noMatches = disabled || model.query === "" || model.matches.total === 0;

  // A group, not a toolbar: the page number and the search box are text
  // fields among its buttons, so Tab (not the arrow keys) moves between them.
  return h.div
    .class("pdf-toolbar")
    .attrs({ role: "group", "aria-label": "PDF controls" })
    .children(
      h.div.class("pdf-group").children(
        ToolButton(
          h,
          "Previous page",
          ChevronLeft,
          disabled || model.page <= 1,
          PdfViewerMessage.ClickedPreviousPage()
        ),
        h.input
          .class("pdf-page-input")
          .attrs({ "aria-label": "Page number", inputmode: "numeric" })
          .value(model.pageInput)
          .disabled(disabled)
          .on("input", ({ value }) =>
            PdfViewerMessage.UpdatedPageInput({ value })
          )
          .on("blur", PdfViewerMessage.SubmittedPageInput())
          .on(
            "keydown",
            ({ key }) =>
              key === "Enter"
                ? PdfViewerMessage.SubmittedPageInput()
                : undefined,
            { preventDefault: true }
          ),
        h.span.class("pdf-muted").children(`/ ${pages || "—"}`),
        ToolButton(
          h,
          "Next page",
          ChevronRight,
          disabled || model.page >= pages,
          PdfViewerMessage.ClickedNextPage()
        )
      ),
      h.div.class("pdf-group").children(
        ToolButton(
          h,
          "Zoom out",
          Minus,
          disabled,
          PdfViewerMessage.ClickedZoomOut()
        ),
        h.span
          .class("pdf-zoom")
          .attr("aria-label", "Zoom level")
          .children(`${Math.round(model.scale * 100)}%`),
        ToolButton(
          h,
          "Zoom in",
          Plus,
          disabled,
          PdfViewerMessage.ClickedZoomIn()
        ),
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .disabled(disabled)
          .on("click", PdfViewerMessage.ClickedFitWidth())
          .children("Fit width")
      ),
      h.div
        .class("pdf-find")
        .attr("role", "search")
        .children(
          Icon(h, Search),
          h.input
            .attrs({
              type: "search",
              "aria-label": "Find in PDF",
              placeholder: "Find in document",
            })
            .value(model.query)
            .disabled(disabled)
            .on("input", ({ value }) =>
              PdfViewerMessage.UpdatedFindQuery({ value })
            )
            .on(
              "keydown",
              ({ key, shift }) =>
                key === "Enter"
                  ? PdfViewerMessage.ClickedFindMatch({ previous: shift })
                  : undefined,
              { preventDefault: true }
            ),
          model.query !== "" &&
            h.span
              .class("pdf-muted pdf-count")
              .attr("role", "status")
              .children(`${model.matches.current} / ${model.matches.total}`),
          ToolButton(
            h,
            "Previous match",
            ChevronLeft,
            noMatches,
            PdfViewerMessage.ClickedFindMatch({ previous: true })
          ),
          ToolButton(
            h,
            "Next match",
            ChevronRight,
            noMatches,
            PdfViewerMessage.ClickedFindMatch({ previous: false })
          )
        )
    );
}
