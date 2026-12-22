/**
 * Each module's `services`, by its name. A module declares its own by
 * merging into this interface:
 *
 * ```ts
 * declare module "@open-workspace/core/module" {
 *   interface ModuleServices {
 *     email: MailServices;
 *   }
 * }
 * ```
 *
 * and another module that may use it, without needing it installed,
 * imports that declaration's types alone (`import type {} from ...`).
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by declaration merging
export interface ModuleServices {}
