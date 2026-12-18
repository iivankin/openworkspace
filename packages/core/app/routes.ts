import { Schema } from "effect";
import { Route } from "effect/ui";

type ModuleSearch = Record<string, Schema.optional<Schema.String>>;

/**
 * What every page's URL may say: `?find=`, the finder is open with this
 * text (Back from a result shows the search again), and `?dialog=`, the
 * page's dialog that is open (`StepDialog`). Each is a step Back undoes.
 */
const finder = {
  find: Schema.optional(Schema.String),
  dialog: Schema.optional(Schema.String),
};

/**
 * Core's pages. Everything else (`Module`) belongs to a module: the app
 * hands the path to the module whose `routes` prefix matches. Home,
 * `Module` and `Settings` carry `moduleSearch`, the query keys modules'
 * screens and settings sections read.
 */
const routesWith = (moduleSearch: ModuleSearch) =>
  Route.union({
    Home: Route.make("/", { search: { ...moduleSearch, ...finder } }),
    SettingsIndex: Route.make("/settings", { search: finder }),
    // A module's section reads its keys too (Mail's `?mailbox=`).
    Settings: Route.make("/settings/:section", {
      params: { section: Schema.String },
      search: { ...moduleSearch, ...finder },
    }),
    AdminIndex: Route.make("/admin", { search: finder }),
    AdminSection: Route.make("/admin/:section", {
      params: { section: Schema.String },
      // A section's list search (People's).
      search: { ...finder, q: Schema.optional(Schema.String) },
    }),
    AdminItem: Route.make("/admin/:section/:id", {
      params: { section: Schema.String, id: Schema.String },
      // A record's open tab (an app's).
      search: { ...finder, tab: Schema.optional(Schema.String) },
    }),
    Invite: Route.make("/invite/:token", {
      params: { token: Schema.String },
      search: finder,
    }),
    Recover: Route.make("/recover/:token", {
      params: { token: Schema.String },
      search: finder,
    }),
    OidcLogin: Route.make("/oidc/login/:requestId", {
      params: { requestId: Schema.String },
      search: finder,
    }),
    OidcConsent: Route.make("/oidc/consent/:requestId", {
      params: { requestId: Schema.String },
      search: finder,
    }),
    // RP-initiated logout (OpenID Connect RP-Initiated Logout 1.0): the app's request, passed on when confirmed.
    OidcLogout: Route.make("/oidc/logout", {
      search: {
        client_id: Schema.optional(Schema.String),
        id_token_hint: Schema.optional(Schema.String),
        post_logout_redirect_uri: Schema.optional(Schema.String),
        state: Schema.optional(Schema.String),
        ...finder,
      },
    }),
    SamlLogin: Route.make("/saml/login/:requestId", {
      params: { requestId: Schema.String },
      search: finder,
    }),
    Share: Route.make("/share", { search: finder }),
    Module: Route.make("/*", { search: { ...moduleSearch, ...finder } }),
  });

/**
 * Core's routes, for printing core's hrefs and navigating to them. Modules
 * import it through `@open-workspace/core/ui`, so it can't read the module
 * list, and declares no module query keys: the Router runs on `ShellRoute`
 * (shell-routes.ts), which does.
 */
export const AppRoute = routesWith({});

export type AppRoute = typeof AppRoute.Type;

/**
 * Core's routes with `keys` as optional query keys on Home and `Module`
 * (`ClientModule.search`): a change to them alone is then a navigation that
 * Back can undo. Its values are `AppRoute` values.
 */
export const routesWithSearch = (keys: readonly string[]) =>
  routesWith(
    Object.fromEntries(
      [...new Set(keys)].map(
        (key) => [key, Schema.optional(Schema.String)] as const
      )
    )
  );
