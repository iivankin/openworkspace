import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import { HttpClient } from "effect/http";
import type { HttpApiGroup } from "effect/http-api";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { Shell, shellProps } from "../../app/app.ts";
import { D1Bookmark } from "../../app/services/d1-bookmark.ts";
import {
  EndedSession,
  notingEndedSession,
} from "../../app/services/ended-session.ts";
import { ShellRoute } from "../../app/shell-routes.ts";
import { origin } from "./environment.ts";
import type { FakeApi } from "./fake-api.ts";

/** The whole app mounted on `TestHost`, as a test drives it. */
export type AppPlay = Effect.Success<ReturnType<typeof mountShell>>;

const mountShell = () => HtmlPlay.make(Shell, shellProps(origin));

/** What the test body may use besides the Play: the history, the fake API, the viewport. */
export type PlayServices =
  | TestHost.TestHost
  | TestMediaQueries.TestMediaQueries
  | Router.Services
  | HttpClient.HttpClient
  | D1Bookmark
  | EndedSession
  | Scope.Scope;

/** The browser's side of a Play: its history, and the path it shows. */
export type Browser = {
  readonly history: ReturnType<typeof Router.memoryHistory>;
  readonly path: () => string;
  /** The path with its search (`?unread=1`). */
  readonly url: () => string;
  /**
   * Loads the page again at the current URL: a fresh app, with a fresh
   * query cache, that a test goes on with. The earlier one stays mounted
   * out of sight, as a closed tab would be.
   */
  readonly reload: () => ReturnType<typeof mountShell>;
};

/** The phone layout's media query (the app's `max-width: 760px`). */
export const phoneQuery = "(max-width: 760px)";

/**
 * Runs `body` on the whole app (the `Shell` main.ts mounts) at `url`, with
 * `Router.memory` for the browser's history, `api` for the HTTP client and
 * a test clock. `phone: true` matches the phone layout's media query.
 * Fails when the app called an endpoint the test has no fake for.
 */
export function playApp<E>(
  options: {
    readonly url: string;
    readonly api: FakeApi<HttpApiGroup.Constraint>;
    readonly phone?: boolean;
  },
  body: (
    play: AppPlay,
    browser: Browser
  ) => Effect.Effect<void, E, PlayServices>
) {
  localStorage.clear();

  const history = Router.memoryHistory(options.url);

  const browser: Browser = {
    history,
    path: () => new URL(history.current().url, "http://app.invalid").pathname,
    url: () => {
      const url = new URL(history.current().url, "http://app.invalid");

      return url.pathname + url.search;
    },
    reload: mountShell,
  };

  const layer = Layer.mergeAll(
    Router.memory({
      routes: ShellRoute,
      history,
    }),
    Layer.effect(
      HttpClient.HttpClient,
      Effect.flatMap(HttpClient.HttpClient, notingEndedSession)
    ).pipe(
      Layer.provide(options.api.layer),
      Layer.provideMerge(EndedSession.layer)
    ),
    D1Bookmark.layer,
    TestMediaQueries.layer
  ).pipe(Layer.provideMerge(TestHost.layer()));

  return Effect.gen(function* () {
    if (options.phone) yield* TestMediaQueries.set(phoneQuery, true);

    const play = yield* mountShell();
    yield* body(play, browser);

    if (options.api.unanswered.length > 0) {
      return yield* Effect.die(
        new Error(
          `The app called endpoints without a fake: ${options.api.unanswered.join(", ")}`
        )
      );
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(layer),
    Effect.provide(TestClock.layer()),
    Effect.runPromise
  );
}

/**
 * Opens the app at `url` in another tab: a fresh app with its own history
 * and query cache, on the same fake API, beside the one `playApp` mounted.
 * `goto` navigates in that tab.
 */
export const openTab = (url: string) =>
  Effect.gen(function* () {
    const history = Router.memoryHistory(url);

    const context = yield* Layer.build(
      Router.memory({ routes: ShellRoute, history })
    );

    const play = yield* Effect.provideContext(mountShell(), context);

    const goto = (href: string) =>
      Effect.gen(function* () {
        const router = yield* Router.Router;
        yield* router.navigate(href);
        yield* TestHost.settle;
      }).pipe(Effect.provideContext(context));

    return { play, history, goto };
  });

/**
 * Follows the one link `locator` matches, as the browser's Router does for
 * a click on an `<a href>` (`TestHost` has no document to listen on).
 */
export const follow = (play: AppPlay, locator: Locator.Locator) =>
  Effect.gen(function* () {
    const found = Locator.all(play.root.container, locator);
    const [link] = found;

    if (found.length !== 1 || !link) {
      return yield* Effect.die(
        new Error(
          `follow: ${found.length} elements match ${locator.description}`
        )
      );
    }

    const { href } = link.attrs;

    if (link.handlers["click"] || href === undefined) {
      return yield* play.click(locator);
    }

    const router = yield* Router.Router;
    yield* router.navigate(href);
    yield* TestHost.settle;
  });

/** Goes to `href` inside the app, as a link to it would. */
export const goto = (href: string) =>
  Effect.gen(function* () {
    const router = yield* Router.Router;
    yield* router.navigate(href);
    yield* TestHost.settle;
  });

/** The browser's Back button. */
export const back = Effect.gen(function* () {
  const router = yield* Router.Router;
  yield* router.back;
  yield* TestHost.settle;
});
