import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiHttpApi } from "effect/ui";
import { Html } from "effect/ui/html";

import { CoreClient } from "../services/core-client.ts";
import { SessionTag } from "../session/get-bootstrap.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";

/** GET /api/auth/apps: the single sign-on apps the person's teams admit them to. */
export class GetLaunchableApps extends UiHttpApi.QueryService<GetLaunchableApps>()(
  "home/GetLaunchableApps",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "apps",
    staleTime: "1 minute",
    tags: [SessionTag],
  }
) {}

/** A tile's letters: the first of up to two words that start with one ("Cloudflare Access" is CA, "Grafana 180" G). */
function appMark(name: string) {
  const letters = name
    .split(/\s+/u)
    .flatMap((word) => {
      const first = word[0];

      return first !== undefined && /^\p{L}/u.test(word) ? [first] : [];
    })
    .slice(0, 2)
    .join("");

  return (letters || name.trim().slice(0, 1) || "?").toUpperCase();
}

/**
 * "Your apps" on Home: a tile per app, opening it in a new tab (signed in
 * straight away where the app allows it). Hidden while loading, when it
 * fails and when there are none: it is a shortcut, not something to wait for.
 */
export const HomeAppsNoDeps = Html.component({
  name: "HomeApps",
  model: Schema.Null,
  message: Schema.Never,
  queries: { apps: { query: GetLaunchableApps, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const result = keepLoaded(h.queries.apps);
    const apps = AsyncResult.isSuccess(result) ? result.value.apps : [];

    if (apps.length === 0) return h.span.attr("hidden", "");

    return h.section
      .class("home-apps")
      .attr("aria-labelledby", "home-apps-title")
      .children(
        h.h2.attr("id", "home-apps-title").children("Your apps"),
        h.ul.children(
          apps.map((app) =>
            h.li.key(app.id).children(
              h.a
                .class("home-app")
                .attrs({
                  href: app.launchUrl,
                  target: "_blank",
                  rel: "noopener",
                })
                .children(
                  h.span
                    .class("home-app-mark")
                    .attr("aria-hidden", "true")
                    .children(appMark(app.name)),
                  h.span.class("home-app-name").children(app.name)
                )
            )
          )
        )
      );
  },
});

export const HomeApps = HomeAppsNoDeps.pipe(
  Component.provide(
    GetLaunchableApps.layer.pipe(Layer.provide(CoreClient.layer))
  )
);
