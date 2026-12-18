import { workspaceIconPath } from "@open-workspace/core/shared";
import type { Bootstrap, SessionUser } from "@open-workspace/core/shared/api";
import { Clock, Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "effect/ui";
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html";
import { Toaster, ToasterRelay, ToastProvider } from "effect/ui/kit";
import { House, RotateCw } from "lucide";

import { AccessArea } from "./access/access-area.ts";
import { SetupPage } from "./access/setup-page.ts";
import { AdminArea } from "./admin/admin-area.ts";
import { Finder } from "./components/finder.ts";
import { Icon } from "./components/icon.ts";
import { IslandLayout } from "./components/island-layout.ts";
import { IdentityArea } from "./identity/identity-area.ts";
import type { AreaContext, PublicAreaContext } from "./modules/area.ts";
import type { ScreenContext } from "./modules/contract.ts";
import { hostModules } from "./modules/hosted.ts";
import { clientModules, moduleForPath } from "./modules/registry.ts";
import { GetLaunchableApps } from "./pages/home-apps.ts";
import { HomePage } from "./pages/home-page.ts";
import type { AppRoute } from "./routes.ts";
import { CoreClient } from "./services/core-client.ts";
import {
  AppEntry,
  BootstrapClientLayer,
  GetBootstrap,
} from "./session/get-bootstrap.ts";
import { SignInPage } from "./session/sign-in-page.ts";
import { DeviceBackground } from "./settings/device-background.ts";
import { SettingsArea } from "./settings/settings-area.ts";
import { ShareArea } from "./share/share-area.ts";
import { ShellRoute } from "./shell-routes.ts";
import { preloadLazies } from "./ui/preloaded-lazy.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: ShellRoute },
  OpenedSearch: {},
  ClosedSearch: {},
  /** "/" or a letter typed outside a field: the finder opens with it. */
  PressedSearchKey: { seed: Schema.String },
  TypedSearch: { text: Schema.String },
  /** Signed in at an address no module serves: Home takes its place. */
  FoundNoSuchPage: {},
  /** At "/" while Home has too little to show: the first app takes its place. */
  FoundHomeEmpty: { path: Schema.String },
  ClickedRetrySession: {},
  /** The minute changed: views that show the time or relative dates follow. */
  TickedClock: { now: Schema.Number },
  /** A module's unread count changed (its `background`'s `onUnread`). */
  CountedUnread: { module: Schema.String, count: Schema.Number },
  /** The lazy screens' code loaded (or failed to): the signed-in app shows. */
  LoadedCode: {},
});

/** Asks for the session again after the check failed. */
class RecheckSession extends Command.Service<RecheckSession>()(
  "session/RecheckSession",
  { args: {} }
) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => GetBootstrap.invalidate())
  );
}

/** Screens a signed-out visitor may open; everything else shows sign-in. */
const publicRoutes = new Set<AppRoute["_tag"]>([
  "Invite",
  "Recover",
  "OidcLogin",
  "SamlLogin",
]);

/**
 * What the entry gives the root, read once when it mounts: the route, the
 * page's origin and the time. Views never read `location` or the clock.
 */
const ShellProps = Schema.Struct({
  route: ShellRoute,
  origin: Schema.String,
  now: Schema.Number,
});

/** The Shell's props at `origin`, from the Router and the Clock. */
export const shellProps = (origin: string) =>
  Effect.all({
    route: Router.currentRoute(ShellRoute),
    origin: Effect.succeed(origin),
    now: Clock.currentTimeMillis,
  });

/** The first module's app: where "/" leads when Home isn't shown. */
const firstApp = clientModules.find((module) => module.app !== undefined)?.app;

/** Home's widgets besides "Your apps": the modules' panels. The account card doesn't count. */
const homeWidgets = clientModules.reduce(
  (count, module) => count + (module.homePanels?.length ?? 0),
  0
);

/**
 * Whether Home is worth a place: three widgets or more (the modules' panels,
 * "Your apps" when there are any; the account card isn't one). A module's own Home
 * is always shown, and so is core's when there is no app to go to instead.
 * "pending" while the apps are still loading and they would decide it.
 */
function homeShown(
  apps: AsyncResult.AsyncResult<{ readonly apps: readonly unknown[] }, unknown>
) {
  if (firstApp === undefined || homeWidgets >= 3) return true;

  if (clientModules.some((module) => module.home !== undefined)) return true;

  // "Your apps" adds one at most: with fewer than two panels it can't tip it.
  if (homeWidgets < 2) return false;

  if (AsyncResult.isSuccess(apps)) {
    return homeWidgets + (apps.value.apps.length > 0 ? 1 : 0) >= 3;
  }

  return AsyncResult.isFailure(apps) ? false : ("pending" as const);
}

/** Only "Your apps" can tip the count: otherwise the apps aren't asked for here. */
const homeDependsOnApps =
  firstApp !== undefined &&
  homeWidgets === 2 &&
  !clientModules.some((module) => module.home !== undefined);

const signedInBoot = (bootstrap: AsyncResult.AsyncResult<Bootstrap, unknown>) =>
  AsyncResult.isSuccess(bootstrap) && bootstrap.value.user !== null;

/** `HtmlHead.reduce`, named apart from `Array#reduce`. */
const { reduce: mapHead } = HtmlHead;

/** The page's own icon: the workspace's logo, or the OpenWorkspace icon. */
const FAVICON = workspaceIconPath(64);

/** The OpenWorkspace icon with a dot; a workspace logo stays as it is, the title carries the count. */
const UNREAD_FAVICON = "/icons/app-icon-unread.svg";

/** The unread items of every module, while someone is signed in. */
function unreadOf(
  model: { readonly unread: Readonly<Record<string, number>> },
  bootstrap: AsyncResult.AsyncResult<Bootstrap, unknown>
) {
  if (!signedInBoot(bootstrap)) return 0;

  return Object.values(model.unread).reduce((sum, count) => sum + count, 0);
}

/** Sets the app's icon badge; badging is optional and can be refused on its own. */
const badge = (count: number) =>
  Effect.tryPromise(() =>
    count > 0
      ? (navigator.setAppBadge?.(count) ?? Promise.resolve())
      : (navigator.clearAppBadge?.() ?? Promise.resolve())
  ).pipe(
    Effect.catch((error) =>
      Effect.logDebug("Could not update the app badge", error)
    )
  );

/** Points the tab's icon at `href`. */
const favicon = (href: string) =>
  Effect.sync(() => {
    const link = document.querySelector<HTMLLinkElement>("#app-favicon");

    if (link) link.href = href;
  });

/**
 * The unread count on the tab's icon (the OpenWorkspace icon with a dot,
 * unless the workspace has its own logo) and on the installed app's icon.
 * Each count sets both when it comes; only the app going away puts them
 * back, so a count replacing another can't be undone by the old one's end.
 */
const unreadIndicator = (count: number, logo: boolean) => [
  Subscription.make("unread-indicator", `${count}:${logo}`, () =>
    Stream.callback<never>(() =>
      Effect.all([
        favicon(count > 0 && !logo ? UNREAD_FAVICON : FAVICON),
        badge(count),
      ])
    )
  ),
  Subscription.make("unread-indicator-reset", null, () =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(Effect.void, () =>
        Effect.all([favicon(FAVICON), badge(0)])
      )
    )
  ),
];

const AppDef = Html.component({
  name: "App",
  props: ShellProps,
  model: Schema.Struct({
    route: ShellRoute,
    entry: AppEntry,
    /** The time, to the minute (epoch milliseconds). */
    now: Schema.Number,
    /** Each module's unread count, by module name. */
    unread: Schema.Record(Schema.String, Schema.Number),
    /**
     * Whether `preloadLazies` settled. Until then the signed-in app shows
     * the boot screen, so no screen opens on a placeholder it then pushes
     * aside.
     */
    codeLoaded: Schema.Boolean,
  }),
  message: AppMessage,
  queries: {
    // Keyed by the address the app opened at, not the current one: a navigation doesn't check again.
    bootstrap: {
      query: GetBootstrap,
      args: ({ model }) => ({ query: model.entry }),
    },
    // Whether Home has enough to show; HomeApps reads the same cached answer.
    apps: {
      query: GetLaunchableApps,
      args: ({ queries }) =>
        homeDependsOnApps && signedInBoot(queries.bootstrap) ? {} : undefined,
    },
  },
});

function railActive(route: AppRoute) {
  switch (route._tag) {
    case "Settings":
    case "SettingsIndex": {
      return "settings";
    }

    case "Home": {
      return "home";
    }

    case "AdminIndex":
    case "AdminSection":
    case "AdminItem": {
      return "admin";
    }

    case "Module": {
      return (
        moduleForPath(
          route.params["*"] === undefined ? "/" : `/${route.params["*"]}`
        )?.module.name ?? ""
      );
    }

    default: {
      return "";
    }
  }
}

/** The icon of the rail's current tab, if it has one (Settings is your photo). */
function tabIcon(route: AppRoute) {
  const active = railActive(route);

  if (active === "home") return House;

  return (
    clientModules.find((module) => module.name === active)?.app?.icon ?? null
  );
}

const pathOf = (route: AppRoute) => ShellRoute.printPath(route);

/** A route's query string, with its "?" (or ""), as the Router prints it with modules' keys. */
const searchOf = (route: AppRoute) =>
  new URL(ShellRoute.print(route), "http://app.invalid").search;

/** The query string modules read: the route's, without the finder's `find`. */
function moduleSearchOf(route: AppRoute) {
  const params = new URLSearchParams(searchOf(route));
  params.delete("find");
  params.delete("dialog");

  return params.toString();
}

/** Opens the finder with `text`, or closes it (undefined): an entry of its own. */
const stepFind = (route: AppRoute, text: string | undefined) =>
  Router.patchSearch(
    ShellRoute,
    route,
    { find: text },
    { history: "push" }
  ).pipe(Command.asNoop);

/** Whether the finder is open: the URL has `?find=`. */
const findOf = (route: AppRoute) => route.search.find;

export const AppNoDeps = AppDef.make({
  init: ($) => ({
    route: $.props.route,
    entry: { path: pathOf($.props.route), search: searchOf($.props.route) },
    now: $.props.now,
    unread: {},
    codeLoaded: false,
  }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    // The finder is the URL's `?find=`: opening and closing it are steps
    // of their own, so Back undoes either; typing replaces the entry.
    OpenedSearch: ($) => $.run(stepFind($.model.route, "")),
    PressedSearchKey: ($, { seed }) => $.run(stepFind($.model.route, seed)),
    ClosedSearch: ($) => $.run(stepFind($.model.route, undefined)),
    TypedSearch: ($, { text }) =>
      $.run(
        Router.patchSearch(ShellRoute, $.model.route, { find: text }).pipe(
          Command.asNoop
        )
      ),
    ClickedRetrySession: ($) => $.run(RecheckSession.make({})),
    TickedClock: ($, { now }) => $.evolve({ now }),
    LoadedCode: ($) => $.evolve({ codeLoaded: true }),
    CountedUnread: ($, { module, count }) =>
      $.model.unread[module] === count
        ? $.model
        : $.evolve({ unread: { ...$.model.unread, [module]: count } }),
    FoundNoSuchPage: ($) =>
      $.run(Router.replace(ShellRoute, ShellRoute.Home()).pipe(Command.asNoop)),
    FoundHomeEmpty: ($, { path }) =>
      $.run(
        Router.replace(
          ShellRoute,
          ShellRoute.Module({
            params: { "*": path.replace(/^\//u, "") },
            // Query keys modules read (mail's `?compose`) go along.
            search: $.model.route._tag === "Home" ? $.model.route.search : {},
          })
        ).pipe(Command.asNoop)
      ),
  },
  subscriptions: ({ model, queries }) => [
    Router.subscription(ShellRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route })
    ),
    !model.codeLoaded &&
      signedInBoot(queries.bootstrap) &&
      Subscription.make("preload-code", null, () =>
        Stream.fromEffect(
          Effect.tryPromise(preloadLazies).pipe(
            Effect.ignore,
            Effect.as(AppMessage.LoadedCode())
          )
        )
      ),
    Subscription.make("clock", null, () =>
      Stream.tick("1 minute").pipe(
        Stream.mapEffect(() => Clock.currentTimeMillis),
        Stream.map((now) => AppMessage.TickedClock({ now }))
      )
    ),
    ...unreadIndicator(
      unreadOf(model, queries.bootstrap),
      AsyncResult.isSuccess(queries.bootstrap) &&
        queries.bootstrap.value.workspaceLogoUrl !== null
    ),
    model.route._tag === "Module" &&
      AsyncResult.isSuccess(queries.bootstrap) &&
      queries.bootstrap.value.user !== null &&
      moduleForPath(pathOf(model.route)) === undefined &&
      Subscription.make("no-such-page", pathOf(model.route), () =>
        Stream.make(AppMessage.FoundNoSuchPage())
      ),
    model.route._tag === "Home" &&
      firstApp !== undefined &&
      signedInBoot(queries.bootstrap) &&
      homeShown(queries.apps) === false &&
      Subscription.make("home-empty", firstApp.path, () =>
        Stream.make(AppMessage.FoundHomeEmpty({ path: firstApp.path }))
      ),
    // Signed in: "/" or typing a letter or digit anywhere but a field opens the finder.
    findOf(model.route) === undefined &&
      AsyncResult.isSuccess(queries.bootstrap) &&
      queries.bootstrap.value.user !== null &&
      HtmlSubscription.onDocument(
        "keydown",
        ({ key, ctrl, meta, alt, editable, composing }) =>
          editable || composing || ctrl || meta || alt
            ? undefined
            : key === "/"
              ? AppMessage.PressedSearchKey({ seed: "" })
              : /^[\p{L}\p{N}]$/u.test(key)
                ? AppMessage.PressedSearchKey({ seed: key })
                : undefined,
        { preventDefault: true }
      ),
  ],
  // The workspace's name in place of the product's, after a screen's own title.
  // With unread items, their count leads: "(3) Inbox · Acme".
  head: ({ model, queries }) => {
    const name =
      (AsyncResult.isSuccess(queries.bootstrap)
        ? queries.bootstrap.value.workspaceName
        : null) ?? "OpenWorkspace";

    const unread = unreadOf(model, queries.bootstrap);

    return [
      Head.title(name),
      Head.titleTemplate((title) => `${title} · ${name}`),
      HtmlHead.lang("en"),
      ...(unread > 0
        ? [
            mapHead((below) => ({
              ...below,
              title: `(${unread > 999 ? "999+" : unread}) ${below.title ?? name}`,
            })),
          ]
        : []),
    ];
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.bootstrap, {
      onInitial: () => h.div.class("boot").attr("aria-busy", "true"),
      // The check failed, which says nothing about the session: no sign-in, a retry.
      onFailure: () =>
        h.main
          .class("signin")
          .children(
            h.section
              .class("signin-card")
              .children(
                h.h1("Could not check session"),
                h.p
                  .class("lede")
                  .children(
                    "OpenWorkspace didn't respond. Check your connection, then try again."
                  ),
                h.button
                  .class("btn btn-quiet btn-wide")
                  .attr("type", "button")
                  .disabled(h.isRunning(RecheckSession))
                  .on("click", AppMessage.ClickedRetrySession())
                  .children(Icon(h, RotateCw), "Retry")
              )
          ),
      onSuccess: ({ value: boot }) => {
        const { route } = model;

        const pub: PublicAreaContext = {
          route,
          entry: model.entry,
          workspaceName: boot.workspaceName,
          logoUrl: boot.workspaceLogoUrl,
          signedIn: boot.user !== null,
        };

        if (publicRoutes.has(route._tag)) {
          return route._tag === "Invite" || route._tag === "Recover"
            ? AccessArea(h, pub)
            : IdentityArea(h, pub);
        }

        // Just signed in: the browser is still binding the session to this device.
        if (boot.deviceBinding === "pending") {
          return h.div.class("boot").attr("aria-busy", "true");
        }

        if (boot.user === null) {
          return boot.needsBootstrap
            ? SetupPage(h, pub)
            : SignInPage(h, {
                props: {
                  workspaceName: boot.workspaceName,
                  logoUrl: boot.workspaceLogoUrl,
                  demo: boot.mockAuthEnabled,
                  deviceBindingRequired: boot.deviceBinding === "required",
                },
              });
        }

        if (!model.codeLoaded) {
          return h.div.class("boot").attr("aria-busy", "true");
        }

        return signedIn(
          h,
          model,
          boot,
          boot.user,
          h.props.origin,
          homeShown(h.queries.apps)
        );
      },
    }),
});

function signedIn(
  h: Html.H<typeof AppMessage.Type>,
  model: typeof AppDef.model.Type,
  boot: Bootstrap,
  user: SessionUser,
  origin: string,
  home: ReturnType<typeof homeShown>
) {
  const { route } = model;

  const area: AreaContext = {
    route,
    path: pathOf(route),
    // The route carries the query keys modules declare (`ClientModule.search`);
    // the finder's `?find=` is the shell's, so typing in it doesn't change the screen's.
    search: moduleSearchOf(route),
    dialog: route.search.dialog ?? null,
    origin,
    now: model.now,
    user,
    workspaceName: boot.workspaceName,
    logoUrl: boot.workspaceLogoUrl,
    seeds: boot.modules,
  };

  const screen = (module: { readonly name: string }) =>
    ({
      ...area,
      seed: boot.modules[module.name] ?? null,
    }) satisfies ScreenContext;

  // App-initiated sign-out and consent take the whole screen, like sign-in.
  if (route._tag === "OidcConsent" || route._tag === "OidcLogout") {
    return IdentityArea(h, {
      route,
      entry: model.entry,
      workspaceName: boot.workspaceName,
      logoUrl: boot.workspaceLogoUrl,
      signedIn: true,
    });
  }

  const page = (() => {
    switch (route._tag) {
      case "Settings":
      case "SettingsIndex": {
        return SettingsArea(h, area);
      }

      case "AdminIndex":
      case "AdminSection":
      case "AdminItem": {
        return AdminArea(h, area);
      }

      case "Share": {
        return ShareArea(h, area);
      }

      case "Home": {
        // On the way to the first app, or waiting for the apps to decide.
        if (home !== true) return h.div.class("boot").attr("aria-busy", "true");
        const owner = clientModules.find((module) => module.home !== undefined);

        return owner?.home
          ? owner.home(h, screen(owner))
          : HomePage(h, { context: area, account: boot.account, screen });
      }

      default: {
        const owner = moduleForPath(area.path);

        return owner
          ? owner.view(h, screen(owner.module))
          : h.div
              .class("page empty")
              .children(
                h.h1("Nothing here"),
                h.p("This address doesn't lead anywhere in the workspace."),
                h.a.class("btn btn-quiet").attr("href", "/").children("Go home")
              );
      }
    }
  })();

  return h.div.class("signed-in").children(
    IslandLayout(h, {
      active: railActive(route),
      user,
      logoUrl: boot.workspaceLogoUrl,
      admin: user.role === "admin" || user.permissions.length > 0,
      home:
        home === true || firstApp === undefined
          ? { shown: true, href: "/" }
          : { shown: false, href: firstApp.path },
      items: clientModules.flatMap((module) =>
        module.app
          ? [
              {
                id: module.name,
                label: module.app.label,
                href: module.app.path,
                icon: module.app.icon,
                badge: module.app.badge
                  ? module.app.badge(h, screen(module))
                  : null,
              },
            ]
          : []
      ),
      onSearch: AppMessage.OpenedSearch(),
    }).children(page),
    clientModules.map((module) =>
      module.background
        ? h.div
            .key(`bg-${module.name}`)
            .attr("hidden", "")
            .children(
              module.background(h, {
                ...screen(module),
                onUnread: (count) =>
                  AppMessage.CountedUnread({ module: module.name, count }),
              })
            )
        : null
    ),
    // Push device sign-in, notification clicks; keyed by person so a new sign-in prepares again.
    DeviceBackground(h, {
      key: `device-${user.id}`,
      props: { origin },
    }),
    Finder(h, {
      open: findOf(route) !== undefined,
      text: findOf(route) ?? "",
      user,
      path: area.path,
      search: area.search,
      tabIcon: tabIcon(route),
      onOpen: AppMessage.OpenedSearch(),
      onClose: AppMessage.ClosedSearch(),
      onText: (text) => AppMessage.TypedSearch({ text }),
    })
  );
}

/**
 * The app, with the modules' hosted providers and Layers: below the toasts
 * (so they can post), above every screen, kept for as long as the app runs.
 */
export const App = hostModules(
  AppNoDeps.pipe(
    Component.provide(
      Layer.mergeAll(
        GetBootstrap.layer.pipe(Layer.provide(BootstrapClientLayer)),
        GetLaunchableApps.layer.pipe(Layer.provide(CoreClient.layer)),
        RecheckSession.layer
      )
    )
  )
);

/**
 * The root. Providers live here, above App, so App and its pages can send to
 * them (a component reaches only providers above it).
 */
export const Shell = Html.component({
  name: "Shell",
  props: ShellProps,
  model: Schema.Null,
  message: Schema.Never,
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      ToastProvider(h, {
        props: { limit: 3 },
        view: (toasts) =>
          h.div.class("root").children(
            App(h, { props: h.props }),
            ToasterRelay(h, {}),
            toasts.viewport(h.div.class("toasts")).children(
              toasts.toasts.map((toast) =>
                toasts.root({ element: h.div.class("toast"), toast }).children(
                  toasts
                    .title({ element: h.strong, toast })
                    .children(toast.title),
                  toast.description !== undefined &&
                    toasts
                      .description({ element: h.p, toast })
                      .children(toast.description),
                  toasts
                    .close({
                      element: h.button.attr("aria-label", "Dismiss"),
                      toast,
                    })
                    .children("×")
                )
              )
            )
          ),
      }),
  })
  .pipe(Component.provide(Toaster.layer));
