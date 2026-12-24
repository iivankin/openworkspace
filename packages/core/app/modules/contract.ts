import type { SessionUser } from "@open-workspace/core/shared/api";
import type { Effect, Layer } from "effect";
import type { HttpClient } from "effect/http";
import type { Component, Router, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { WebhookEventDeclaration } from "../../shared/webhooks.ts";
import type { D1Bookmark } from "../services/d1-bookmark.ts";
import type { EndedSession } from "../services/ended-session.ts";
import type { ModuleSeeds } from "../services/module-seeds.ts";

/**
 * What a screen gets from the app: where it is, and who is looking.
 * Screens are view functions that render the module's own components, which
 * provide their own services (`Component.provide`) and talk to the host only
 * through the shared providers (toasts).
 */
export type ScreenContext = {
  /** The URL path, e.g. "/mail/mbx_1/inbox". */
  readonly path: string;
  /** The query string, without "?". */
  readonly search: string;
  /**
   * The page's open dialog, the URL's `?dialog=` (left out of `search`),
   * or null. A view opens and closes one with `StepDialog`, so Back
   * closes it; several of a kind name theirs apart (`signature:<id>`).
   */
  readonly dialog: string | null;
  /** The page's origin, e.g. "https://work.example.com", for links that leave the app. */
  readonly origin: string;
  /**
   * The time, to the minute (epoch milliseconds), for views that show the
   * time or relative dates: views don't read the clock.
   */
  readonly now: number;
  readonly user: SessionUser;
  readonly workspaceName: string | null;
  readonly logoUrl: string | null;
  /** The module's slice of /api/bootstrap (`WorkspaceModule.bootstrap`). */
  readonly seed: unknown;
};

/**
 * The providers modules host on the app (`ClientModule.providers`), by
 * name. A module declares its own by merging into this interface, as with
 * `ClientExtensions`:
 *
 * ```ts
 * declare module "@open-workspace/core/ui" {
 *   interface HostedProviders {
 *     MailOutbox: typeof MailOutbox;
 *   }
 * }
 * ```
 *
 * Its screens may then read them and send to them (`reads`, `$.send`) as
 * they do to the toasts.
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by declaration merging
export interface HostedProviders {}

/** A provider a module hosts on the app. */
export type HostedProvider = HostedProviders[keyof HostedProviders];

/** What the modules' hosted providers share with every screen. */
export type HostedShared = Component.Shared.Of<HostedProvider>;

/**
 * The services the app gives hosted providers and Layers: the HTTP client,
 * the D1 bookmark, the Router, and the modules' parts of /api/bootstrap.
 */
export type HostServices =
  | HttpClient.HttpClient
  | D1Bookmark
  | EndedSession
  | ModuleSeeds
  | Router.Services;

/**
 * What the host provides above every screen: the toast stack, the browser's
 * HTTP client and the D1 bookmark its requests carry, the Router with its
 * navigation Commands (platform Layers come from the entry), and the
 * modules' hosted providers.
 */
export type HostShared =
  | Component.Shared<"ToastProvider">
  | HostServices
  | HostedShared;

export type ScreenView<Extra = {}> = <M>(
  h: Html.H<M>,
  context: ScreenContext & Extra
) => View.Content<M, HostShared>;

/** Something a module adds to a list core draws: a settings section, an admin section, a panel. */
type Section = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly description?: string;
  readonly view: ScreenView<{ readonly id: string | null }>;
};

/** A file or text shared to the workspace from the OS share sheet. */
export type SharedContent = {
  readonly title: string | null;
  readonly text: string | null;
  readonly url: string | null;
  readonly files: readonly File[];
};

export type ShareTarget = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  /** `files`: any file (`true`) or content-type patterns ("image/*", "application/pdf"). */
  readonly accepts: {
    readonly files?: boolean | readonly string[];
    readonly text?: boolean;
  };
  /**
   * Where to go with it; the content is kept for that screen to read once
   * (`takeSharedContent`). `id` is fresh for each share, for what the
   * target makes of it (a draft id), so `href` stays a pure function.
   */
  readonly href: (
    shared: SharedContent,
    options: { readonly id: string }
  ) => string;
};

/** Where a finder result belongs: the finder's scope pills. */
export type FinderScope = "mail" | "people" | "files";

/** One row in the finder. */
export type FinderResult = {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  /** Where picking it goes (an app path, e.g. "/mail/mbx_1/inbox/thr_2"). */
  readonly href: string;
  /** A person's photo, or their initials when `src` is null. */
  readonly avatar?: { readonly name: string; readonly src: string | null };
  /** Otherwise an icon. */
  readonly icon?: IconNode;
};

/** What a finder source gets besides the text: who searches, and where the app is. */
export type FinderContext = {
  readonly user: SessionUser;
  /** The URL path, e.g. "/mail/mbx_1/sent", so a source can search the place that is open. */
  readonly path: string;
  /** The query string, without "?". */
  readonly search: string;
};

/**
 * Something the finder searches (`ClientModule.finderSources`): mail,
 * files… Its results show as one group under `label`, in the scope's pill
 * and under Everything. `search` runs in the browser with the app's HTTP
 * client; text is trimmed and never empty.
 *
 * `showAll` is the row that opens every match on the module's own screen,
 * such as mail's "Show all mail results" (the open folder's list filtered by
 * the text). It shows at once, before `search` answers, and leads the
 * source's group, so in the source's scope Enter opens it.
 */
export type FinderSource = {
  readonly id: string;
  readonly label: string;
  readonly scope: FinderScope;
  readonly search: (
    text: string,
    context: FinderContext
  ) => Effect.Effect<readonly FinderResult[], unknown, HttpClient.HttpClient>;
  readonly showAll?: (text: string, context: FinderContext) => FinderResult;
};

/**
 * Typed extension slots. A module that offers slots declares them by
 * merging into this interface; others fill them in `extensions`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by declaration merging
export interface ClientExtensions {}

/** A module's part of the browser app (default export of its client entry). */
export type ClientModule = {
  readonly name: string;
  /** Its place in the rail and the tab bar. `badge` draws a count on the icon. */
  readonly app?: {
    readonly label: string;
    readonly icon: IconNode;
    readonly path: string;
    readonly badge?: ScreenView;
  };
  /** Replaces core's Home at "/" (the first module with one wins). */
  readonly home?: ScreenView;
  /** Panels on core's Home, under the account card. */
  readonly homePanels?: readonly {
    readonly id: string;
    readonly view: ScreenView;
  }[];
  /** Pages under a path prefix, e.g. "/mail". */
  readonly routes?: readonly {
    readonly prefix: string;
    readonly view: ScreenView;
  }[];
  /** Sections under Settings, after core's ("/settings/<id>"). */
  readonly settings?: readonly Section[];
  /** Sections under Administration ("/admin/<id>/<item?>"); `permission` hides it from others. */
  readonly admin?: readonly (Section & {
    readonly permission?: string;
    readonly title: string;
  })[];
  /** Panels on a person's page in Administration. */
  readonly person?: readonly {
    readonly id: string;
    readonly view: ScreenView<{ readonly personId: string }>;
  }[];
  /** Panels on a team's page in Administration. */
  readonly team?: readonly {
    readonly id: string;
    readonly view: ScreenView<{ readonly teamId: string }>;
  }[];
  /** Blocks on Settings → Notifications. */
  readonly notifications?: readonly {
    readonly id: string;
    readonly view: ScreenView;
  }[];
  /**
   * Mounted while someone is signed in, e.g. realtime connections. Draws
   * nothing visible. `onUnread` tells the app how many unread items the
   * module holds, for the tab's title, its icon and the app badge.
   */
  readonly background?: <M>(
    h: Html.H<M>,
    context: ScreenContext & { readonly onUnread: (count: number) => M }
  ) => View.Content<M, HostShared>;
  /**
   * App-wide state its screens share, hosted once on the app's root
   * (`Component.provide`) for as long as the app runs, so it outlives any
   * screen: headless providers (declared in `HostedProviders`) that
   * components reach with `reads` and `$.send`, such as mail's outbox, which
   * finishes a draft's save after its composer closed.
   */
  readonly providers?: readonly HostedProvider[];
  /**
   * Stateful services built once for the app, such as a record of what the
   * query cache holds. A component that provides the same Layer value
   * (`Component.provide`) gets this instance instead of building its own.
   */
  readonly layers?: readonly Layer.Layer<never, never, HostServices>[];
  /**
   * A notification clicked while the app shows one of this module's pages
   * opens `href` (an app address); the module may keep what that page has
   * open, such as a composer, and returns the address to go to.
   */
  readonly openNotification?: (
    href: string,
    current: { readonly path: string; readonly search: string }
  ) => string;
  readonly shareTargets?: readonly ShareTarget[];
  /**
   * The query keys its screens read (mail's `compose`, `q`…). Declared, a
   * change to them alone is a navigation: pushed, it can be undone with Back.
   */
  readonly search?: readonly string[];
  /** What the finder searches besides people. */
  readonly finderSources?: readonly FinderSource[];
  readonly extensions?: {
    readonly [K in keyof ClientExtensions]?: readonly ClientExtensions[K][];
  };
  /**
   * What deleting a person erases in this module, one or two sentences for
   * the "Delete person" confirmation, e.g. "Their mailboxes with all their
   * mail are deleted."
   */
  readonly personErasure?: string;
  /** Webhook events it sends, for the webhook editor: the same constant as the module's `WorkspaceModule.webhookEvents`. */
  readonly webhookEvents?: Record<string, WebhookEventDeclaration>;
  /** Runs after sign-in and before sign-out (push subscriptions, caches). */
  readonly afterSignIn?: () => Promise<void>;
  readonly beforeSignOut?: () => Promise<void>;
};
