/**
 * What the browser entry gives the app besides its Layers, for a Play
 * preload: a happy-dom window for the globals the app reads (`location`,
 * `localStorage`, `navigator`), the installed modules' client parts, and CSS
 * imports that load nothing.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { plugin } from "bun";

/** The origin the app runs at in Play tests. */
export const origin = "http://workspace.test";

/** Bun's own, as the `EventTarget` below is: happy-dom's classes don't mix with them. */
const NativeCloseEvent = globalThis.CloseEvent;

/**
 * A socket no server accepts: it closes without opening. Opening a real one
 * would look `workspace.test` up on the network, whose answer, and when it
 * comes, differ by machine.
 */
class RefusedWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = RefusedWebSocket.CONNECTING;

  constructor(url: string | URL) {
    super();
    this.url = String(url);

    setTimeout(() => {
      if (this.readyState === RefusedWebSocket.CLOSED) return;

      this.readyState = RefusedWebSocket.CLOSED;
      this.dispatchEvent(new NativeCloseEvent("close", { code: 1006 }));
    }, 0);
  }

  close() {
    this.readyState = RefusedWebSocket.CLOSED;
  }
}

/**
 * Sets up the Play environment; call it from the `bun test` preload.
 * `modules` are the absolute paths of the installed modules' client entries
 * (each default-exports its `ClientModule`), which
 * `virtual:open-workspace/modules` lists for the app as the build does;
 * none by default, which is core alone.
 */
export function installPlayEnvironment(
  options: { readonly modules?: readonly string[] } = {}
) {
  // Bun's own fetch classes stay: the fake API serves Bun Requests and Responses.
  const native = {
    fetch: globalThis.fetch,
    Request: globalThis.Request,
    Response: globalThis.Response,
    Headers: globalThis.Headers,
    FormData: globalThis.FormData,
    Blob: globalThis.Blob,
    File: globalThis.File,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    ReadableStream: globalThis.ReadableStream,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
  };

  GlobalRegistrator.register({ url: `${origin}/` });

  // oxlint-disable-next-line landmines/no-test-doubles -- puts Bun's own classes back, not a double
  Object.assign(globalThis, native);

  // oxlint-disable-next-line landmines/no-test-doubles -- no server runs in a Play; the network must not answer for it
  Object.assign(globalThis, { WebSocket: RefusedWebSocket });

  const modules = options.modules ?? [];

  // As the build's plugin (alchemy/client.ts) writes it: imports, not values,
  // since a module's entry imports core's UI, which imports this list.
  const contents = [
    ...modules.map(
      (entry, index) => `import module${index} from ${JSON.stringify(entry)};`
    ),
    `export default [${modules.map((_, index) => `module${index}`).join(", ")}];`,
  ].join("\n");

  plugin({
    name: "open-workspace-app",
    setup(build) {
      build.module("virtual:open-workspace/modules", () => ({
        contents,
        loader: "js",
      }));
      build.onLoad({ filter: /\.css$/u }, () => ({
        contents: "",
        loader: "js",
      }));
    },
  });
}
