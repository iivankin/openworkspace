import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

const MIN_FRAME_HEIGHT = 48;

// Bounds a runaway document; real emails render at full height without an
// inner scrollbar.
const MAX_FRAME_HEIGHT = 20_000;

/**
 * Shows a message's sanitized document (`SanitizeMessage`, or its
 * translation) in its sandboxed iframe, fitted to its content's height, and
 * a fixed-width newsletter scaled down to the pane. `hideQuote` toggles the
 * quoted part in place, keeping images and scroll; `focusQuote` scrolls the
 * quote into view (a search hit inside it). A new `srcDoc` (translated or
 * back) loads in the same frame.
 */
export const ShowMessageHtml = Mount.makeStream(
  "ShowMessageHtml",
  {
    args: {
      srcDoc: Schema.String,
      hideQuote: Schema.Boolean,
      focusQuote: Schema.Boolean,
    },
  },
  (frame: HTMLIFrameElement, args, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        let current = args;
        let observer: ResizeObserver | null = null;
        let loaded = false;

        const showQuote = () => {
          const document = frame.contentDocument;
          document?.documentElement.toggleAttribute(
            "data-hide-quote",
            current.hideQuote
          );

          if (current.focusQuote && !current.hideQuote) {
            document
              ?.querySelector("[data-mail-quote]")
              ?.scrollIntoView({ block: "start" });
          }
        };

        // Fixed-width newsletters (often 600–700px) are scaled down to the
        // pane, like desktop mail clients do, instead of being clipped.
        let scale = 1;

        const fitHeight = () => {
          const body = frame.contentDocument?.body;

          if (!body) return;
          const height = Math.max(body.scrollHeight, body.offsetHeight);
          frame.style.height = `${Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.ceil(height * scale)))}px`;
        };

        const fit = () => {
          const body = frame.contentDocument?.body;

          if (!body) return;

          for (const property of [
            "transform",
            "transform-origin",
            "width",
            "max-width",
          ]) {
            body.style.removeProperty(property);
          }

          const available = frame.clientWidth;
          let natural = body.scrollWidth;

          if (available > 0 && natural > available) {
            // The sanitizer pins the body to 100% with !important, so widen
            // it the same way, then measure again: tables capped at 100% grow.
            body.style.setProperty("max-width", "none", "important");
            body.style.setProperty("width", `${natural}px`, "important");
            natural = Math.max(natural, body.scrollWidth);
            body.style.setProperty("width", `${natural}px`, "important");
          }

          scale =
            available > 0 && natural > available ? available / natural : 1;

          // Scaled, it still lays out at its full height: the frame would scroll
          // by the rest, instead of the page.
          frame.contentDocument?.documentElement.style.setProperty(
            "overflow",
            scale < 1 ? "hidden" : "",
            "important"
          );

          if (scale < 1) {
            body.style.setProperty("transform-origin", "0 0");
            body.style.setProperty("transform", `scale(${scale})`);
          }

          fitHeight();
        };

        const onLoad = () => {
          loaded = true;
          showQuote();
          fit();
          observer?.disconnect();
          let lastWidth = frame.clientWidth;
          observer = new ResizeObserver((entries) => {
            // A new frame width needs a new fit; changes inside the body
            // (late images, fonts) only change the height.
            if (
              entries.some((entry) => entry.target === frame) &&
              frame.clientWidth !== lastWidth
            ) {
              lastWidth = frame.clientWidth;
              fit();
            } else {
              fitHeight();
            }
          });
          observer.observe(frame);
          const body = frame.contentDocument?.body;

          if (body) observer.observe(body);
        };

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            frame.addEventListener("load", onLoad);
            frame.srcdoc = args.srcDoc;
          }),
          () =>
            Effect.sync(() => {
              frame.removeEventListener("load", onLoad);
              observer?.disconnect();
            })
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            const previous = current;
            current = next;

            if (next.srcDoc !== previous.srcDoc) {
              loaded = false;
              frame.srcdoc = next.srcDoc;
            } else if (
              loaded &&
              (next.hideQuote !== previous.hideQuote ||
                next.focusQuote !== previous.focusQuote)
            ) {
              showQuote();
              fit();
            }
          })
        );

        return yield* Effect.never;
      })
    )
);
