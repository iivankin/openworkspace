import type { Bootstrap } from "@open-workspace/core/shared/api";
import { Clock, Context, Effect, Layer, Option } from "effect";

/** The modules' parts, by module name, each as its module sent it. */
type Parts = Bootstrap["modules"];

/** How long after /api/bootstrap answered its modules' parts still stand for a fetch. */
const FRESH_MS = 20_000;

/**
 * The modules' parts of /api/bootstrap (`WorkspaceModule.bootstrap`): what
 * the first screen shows, read on the server with the session check, so the
 * screen's queries needn't ask again. A query takes its part once
 * (`take`, under a key naming what it reads) and fetches every time after,
 * and only while the answer is fresh: a screen opened later, or a refetch
 * after a change, asks the server.
 */
export class ModuleSeeds extends Context.Service<
  ModuleSeeds,
  {
    /** Keeps a signed-in bootstrap's parts: the first for each person, so later checks don't stand in for fetches. */
    readonly offer: (userId: string, modules: Parts) => Effect.Effect<void>;
    /** `module`'s part, the first time `key` asks while it's fresh; none after. */
    readonly take: (
      module: string,
      key: string
    ) => Effect.Effect<Option.Option<unknown>>;
  }
>()("core/ModuleSeeds") {
  /** One per app: a new page (or a Play test) starts with none. */
  static readonly layer = Layer.sync(ModuleSeeds, () => {
    let offered: {
      readonly userId: string;
      readonly modules: Parts;
      readonly at: number;
    } | null = null;

    const taken = new Set<string>();

    return {
      offer: (userId, modules) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          // Someone else signed in: the last person's parts are never theirs.
          if (offered?.userId === userId) return;

          // What was asked before the first offer (a page restored from
          // history) went to the server already: that ask was its first.
          if (offered !== null) taken.clear();

          offered = { userId, modules, at: now };
        }),
      take: (module, key) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          const id = `${module}\0${key}`;

          const first = !taken.has(id);

          taken.add(id);

          if (offered === null || !first || now - offered.at > FRESH_MS) {
            return Option.none();
          }

          return Option.fromNullishOr(offered.modules[module]);
        }),
    };
  });
}
