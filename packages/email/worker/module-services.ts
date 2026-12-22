import type { MailServices } from "./module-api";

// Mail's `services` (module-api.ts), as core's `moduleServices("email")`.
declare module "@open-workspace/core/module" {
  interface ModuleServices {
    email: MailServices;
  }
}
