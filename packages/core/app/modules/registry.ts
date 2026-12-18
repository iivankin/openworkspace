import modules from "virtual:open-workspace/modules";

import type { ClientExtensions, ClientModule } from "./contract.ts";

/** The installed modules' client parts, in install order. */
export const clientModules: readonly ClientModule[] = modules;

/** Everything modules put into an extension slot. */
export function moduleExtensions<K extends keyof ClientExtensions>(slot: K) {
  const entries: readonly ClientExtensions[K][] = clientModules.flatMap(
    (module) => module.extensions?.[slot] ?? []
  );

  return entries;
}

/** The module that owns a path, by its `routes` prefixes (longest first). */
export function moduleForPath(path: string) {
  let best:
    | {
        module: ClientModule;
        view: NonNullable<ClientModule["routes"]>[number]["view"];
        length: number;
      }
    | undefined;

  for (const module of clientModules) {
    for (const route of module.routes ?? []) {
      const matches =
        path === route.prefix || path.startsWith(`${route.prefix}/`);

      if (
        matches &&
        (best === undefined || route.prefix.length > best.length)
      ) {
        best = { module, view: route.view, length: route.prefix.length };
      }
    }
  }

  return best;
}
