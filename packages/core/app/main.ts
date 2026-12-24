import { Effect, Layer } from "effect";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import "./styles/app.css";

import { Shell, shellProps } from "./app.ts";
import { holdPageUnderKeyboard } from "./keyboard-pan.ts";
import { BookmarkedHttpClient } from "./services/d1-bookmark.ts";
import { ShellRoute } from "./shell-routes.ts";

// A deploy replaced the chunks this page was built with: load the new app once.
window.addEventListener("vite:preloadError", () => {
  const key = "openworkspace-reloaded-at";
  const last = Number(sessionStorage.getItem(key) ?? 0);

  if (Date.now() - last > 30_000) {
    sessionStorage.setItem(key, String(Date.now()));
    location.reload();
  }
});

// The service worker (public/sw.js): push notifications and what it serves for the app.
if ("serviceWorker" in navigator) {
  window.addEventListener(
    "load",
    () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .catch((cause: unknown) => {
          console.error("Could not register the service worker", cause);
        });
    },
    { once: true }
  );
}

/*
 * How much of the bottom the on-screen keyboard covers, as `--keyboard`:
 * iOS lays fixed elements out as if it weren't there, so a field pinned to
 * the bottom (the phone's search) lifts itself by it.
 */
const viewport = window.visualViewport;

if (viewport) {
  let seen = viewport.height;

  const followKeyboard = () => {
    const shrank = viewport.height < seen;
    seen = viewport.height;
    const { style } = document.documentElement;

    // Pinch-zoomed, the viewport shrinks by the zoom, not by a keyboard.
    if (viewport.scale > 1.01) {
      style.removeProperty("--keyboard");
      style.removeProperty("--viewport-top");
      style.removeProperty("--viewport-height");

      return;
    }

    const covered = Math.max(
      0,
      window.innerHeight - viewport.height - viewport.offsetTop
    );

    style.setProperty("--keyboard", `${Math.round(covered)}px`);
    // The part of the page that is on screen: iOS may pan it up to keep a
    // focused field clear of the keyboard. What covers a phone's screen (the
    // search, a new message, a dialog) fits in this part.
    style.setProperty("--viewport-top", `${Math.round(viewport.offsetTop)}px`);
    style.setProperty("--viewport-height", `${Math.round(viewport.height)}px`);

    // A dialog that just got shorter keeps the field being filled in sight.
    const field = document.activeElement;

    if (!shrank || !field?.matches(".dlg input, .dlg textarea")) return;
    const box = field.getBoundingClientRect();

    if (
      box.top < viewport.offsetTop ||
      box.bottom > viewport.offsetTop + viewport.height
    ) {
      field.scrollIntoView({ block: "center" });
    }
  };

  viewport.addEventListener("resize", followKeyboard);
  viewport.addEventListener("scroll", followKeyboard);
  followKeyboard();
  holdPageUnderKeyboard(viewport);
}

const root = document.querySelector("#app");

if (!root) throw new Error("index.html has no #app element to mount in");

// The entry provides platform Layers only: the Router and the HTTP client.
const Main = BrowserHost.mount(Shell, shellProps(location.origin), root).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: ShellRoute }),
    BookmarkedHttpClient,
  ])
);

Layer.launch(Main).pipe(Effect.runFork);
