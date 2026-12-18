import { Effect, Layer } from "effect";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import "./styles/app.css";

import { Shell, shellProps } from "./app.ts";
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
