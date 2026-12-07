import type { CoreEnv } from "../alchemy/workspace";
import type { EventHub } from "./events/hub";

/** The classes behind core's namespaces, which Alchemy's side does not import. */
type CoreClassBindings = {
  EVENT_HUB: DurableObjectNamespace<EventHub>;
};

declare global {
  /**
   * The Worker's bindings: core's, derived from what `OpenWorkspace`
   * declares (`CoreEnv`, alchemy/workspace.ts). Modules add theirs by extending
   * `Env` the same way.
   */
  interface Env
    extends Omit<CoreEnv, keyof CoreClassBindings>, CoreClassBindings {
    /** The browser app's files (`assets` in alchemy/workspace.ts). */
    ASSETS: Fetcher;
  }

  namespace Cloudflare {
    interface Env extends globalThis.Env {}
  }
}
