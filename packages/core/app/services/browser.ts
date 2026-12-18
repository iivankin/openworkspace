/**
 * The browser beyond the page: leaving for another address, loading the page
 * again, and the clipboard. Services, so the Commands that use them touch no
 * `window` or `navigator`, and a test can provide its own Layer.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

export class BrowserNavigation extends Context.Service<
  BrowserNavigation,
  {
    /** Leaves the app for `url`, as a link would. */
    readonly assign: (url: string) => Effect.Effect<void>;
    /** Loads the page again, with the code the server has now. */
    readonly reload: Effect.Effect<void>;
  }
>()("core/BrowserNavigation") {
  static readonly layerBrowser = Layer.sync(BrowserNavigation)(() => ({
    assign: (url) => Effect.sync(() => window.location.assign(url)),
    reload: Effect.sync(() => window.location.reload()),
  }));
}

export class Clipboard extends Context.Service<
  Clipboard,
  {
    /** Fails when the browser refuses, e.g. without user activation. */
    readonly writeText: (text: string) => Effect.Effect<void, unknown>;
  }
>()("core/Clipboard") {
  static readonly layerBrowser = Layer.sync(Clipboard)(() => ({
    writeText: (text) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(text)),
  }));
}

/** Leaves the app for another site (the app being signed in to, a sign-in page). */
export class OpenAddress extends Command.Service<OpenAddress>()(
  "core/OpenAddress",
  { args: { url: Schema.String } }
) {
  static readonly layer = this.toLayer(
    BrowserNavigation.useSync(
      (navigation) =>
        ({ url }) =>
          navigation.assign(url)
    )
  ).pipe(Layer.provide(BrowserNavigation.layerBrowser));
}
