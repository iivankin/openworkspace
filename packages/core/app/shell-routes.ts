import { clientModules } from "./modules/registry.ts";
import { routesWithSearch } from "./routes.ts";

/**
 * The routes the Router and the Shell run on: core's, with the installed
 * modules' query keys (`ClientModule.search`) on Home and `Module`, so that
 * mail's `?compose` is a navigation Back undoes. Built once from the module
 * list; only the entry and the Shell's own files import it (modules import
 * `AppRoute`, which can't depend on the module list).
 */
export const ShellRoute = routesWithSearch(
  clientModules.flatMap((module) => module.search ?? [])
);
