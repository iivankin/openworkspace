import type { Bootstrap } from "@open-workspace/core/shared/api";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { AppRoute } from "../routes.ts";
import type { AppEntry } from "../session/get-bootstrap.ts";
import type { HostShared, ScreenContext } from "./contract.ts";

/** What core's own areas (settings, admin, access, identity, share) get from the app. */
export type AreaContext<R extends AppRoute = AppRoute> = Omit<
  ScreenContext,
  "seed"
> & {
  readonly route: R;
  /** Each module's slice of /api/bootstrap, by module name, for its sections and panels. */
  readonly seeds: Bootstrap["modules"];
};

/** Signed-out screens get no user. */
export type PublicAreaContext<R extends AppRoute = AppRoute> = {
  readonly route: R;
  /** The address the app opened at: the session check's key, for screens that watch it too. */
  readonly entry: AppEntry;
  readonly workspaceName: string | null;
  readonly logoUrl: string | null;
  /** Who is signed in here already, if anyone. */
  readonly userName: string | null;
};

export type AreaView<C> = <M>(
  h: Html.H<M>,
  context: C
) => View.Content<M, HostShared>;
