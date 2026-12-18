/**
 * The handle between the conversation list and the reader: dragged, or
 * moved with the arrow keys, it sets the list's width (`--mx-list-width`
 * on the mail screen), which this browser remembers. A double click puts
 * it back. Phones have no handle: the reader covers the list there.
 */
import { Effect } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

const STORAGE_KEY = "openworkspace.mail.list-width";
const MIN_WIDTH = 320;

/** The reader keeps at least this much room beside the list. */
const READER_MIN_WIDTH = 416;
const KEY_STEP = 32;

function storedWidth() {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));

    return Number.isFinite(stored) && stored >= MIN_WIDTH ? stored : null;
  } catch {
    return null;
  }
}

function storeWidth(width: number | null) {
  try {
    if (width === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(Math.round(width)));
  } catch {
    // A preference only: the next visit starts at the default.
  }
}

const ResizeList = Mount.make("mail/ResizeList", {}, (node: HTMLElement) =>
  Effect.callback<never>(() => {
    const screen = node.closest<HTMLElement>(".mx-screen");

    /** The list as laid out: narrower than asked for when the window is. */
    const rendered = () =>
      screen?.querySelector<HTMLElement>(":scope > .mx-list-pane")
        ?.offsetWidth ?? MIN_WIDTH;

    const clamp = (width: number) =>
      Math.round(
        Math.max(
          MIN_WIDTH,
          Math.min(width, (screen?.clientWidth ?? 0) - READER_MIN_WIDTH)
        )
      );

    const show = () => node.setAttribute("aria-valuenow", String(rendered()));

    const apply = (width: number | null) => {
      if (width === null) screen?.style.removeProperty("--mx-list-width");
      else screen?.style.setProperty("--mx-list-width", `${width}px`);
      show();
    };

    apply(storedWidth());

    let start: { readonly x: number; readonly width: number } | null = null;

    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      node.dataset["dragging"] = "";
      start = { x: event.clientX, width: rendered() };
    };

    const move = (event: PointerEvent) => {
      if (start) apply(clamp(start.width + event.clientX - start.x));
    };

    const up = () => {
      if (!start) return;
      start = null;
      delete node.dataset["dragging"];
      storeWidth(rendered());
    };

    const key = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();

      const width = clamp(
        rendered() + (event.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP)
      );

      apply(width);
      storeWidth(width);
    };

    const reset = () => {
      apply(null);
      storeWidth(null);
    };

    const sized = new ResizeObserver(show);

    if (screen) sized.observe(screen);
    node.addEventListener("pointerdown", down);
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
    node.addEventListener("keydown", key);
    node.addEventListener("dblclick", reset);

    return Effect.sync(() => {
      sized.disconnect();
      node.removeEventListener("pointerdown", down);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      node.removeEventListener("keydown", key);
      node.removeEventListener("dblclick", reset);
    });
  })
);

/** The handle, placed in the mail screen after the list. */
export const ListSplitter = <M>(h: Html.H<M>) =>
  h.div
    .class("mx-splitter")
    .attrs({
      role: "separator",
      tabindex: "0",
      "aria-orientation": "vertical",
      "aria-label": "Resize conversation list",
      "aria-valuemin": String(MIN_WIDTH),
    })
    .onMount(ResizeList({}));
