import { Option, Schema } from "effect";
import type { Types } from "effect";
import { Route } from "effect/ui";

/**
 * The mail screen's URLs, parsed from the path and search the app hands the
 * module: /mail/:mailboxId is a mailbox's Inbox, /mail/:mailboxId/:folder
 * another folder, /mail/:mailboxId/:folder/:conversationId a conversation in
 * one. "/" and "/mail" open the first mailbox. The search params stay across
 * the screen's pages: `q` the search, `match`/`quote` the hit a conversation
 * opened from search shows first, `unread` the Unread filter, `sheet` the
 * phone's mailbox sheet,
 * `original` the message whose original is shown, `preview` the attachment
 * shown (`<message id>/<attachment id>`), `panel` the reader's side panel,
 * `organize` the open "Folders" dialog, `safety` a dialog about a message's
 * sender (`block/<message id>`, sender-safety.ts), `compose` the composer.
 */
const searchFields = {
  q: Schema.optional(Schema.String),
  match: Schema.optional(Schema.String),
  quote: Schema.optional(Schema.Literal("1")),
  unread: Schema.optional(Schema.Literal("1")),
  // Before the sheets: a composer stays while they open and close over it.
  compose: Schema.optional(Schema.String),
  sheet: Schema.optional(Schema.Literal("mailboxes")),
  original: Schema.optional(Schema.String),
  preview: Schema.optional(Schema.String),
  panel: Schema.optional(Schema.String),
  organize: Schema.optional(Schema.Literal("folders")),
  safety: Schema.optional(Schema.String),
};

export const MailRoute = Route.union({
  Home: Route.make("/", { search: searchFields }),
  Index: Route.make("/mail", { search: searchFields }),
  Mailbox: Route.make("/mail/:mailboxId", {
    params: { mailboxId: Schema.String },
    search: searchFields,
  }),
  Folder: Route.make("/mail/:mailboxId/:folder", {
    params: { mailboxId: Schema.String, folder: Schema.String },
    search: searchFields,
  }),
  Conversation: Route.make("/mail/:mailboxId/:folder/:conversationId", {
    params: {
      mailboxId: Schema.String,
      folder: Schema.String,
      conversationId: Schema.String,
    },
    search: searchFields,
  }),
  Elsewhere: Route.make("/*"),
});

export type MailRoute = typeof MailRoute.Type;

/** The search params the screen's routes share. */
export const MailSearch = Schema.Struct(searchFields);

export type MailSearch = typeof MailSearch.Type;

/**
 * A place on the mail screen as data, which `NavigateMail` goes to and
 * `mailHref` prints: a mailbox's folder, or a conversation in it, with the
 * search params. No mailbox is "/mail", the first one.
 */
export const MailPlace = Schema.Struct({
  mailboxId: Schema.NullOr(Schema.String),
  folder: Schema.String,
  conversationId: Schema.NullOr(Schema.String),
  search: MailSearch,
});

export type MailPlace = typeof MailPlace.Type;

/** Where the screen is: the URL's mailbox (if any), folder, open conversation and search. */
export type MailLocation = {
  readonly mailboxId: string | null;
  readonly folder: string;
  readonly conversationId: string | null;
  readonly search: MailSearch;
};

export function parseMailRoute(path: string, query: string) {
  return Option.getOrElse(
    MailRoute.parse(query ? `${path}?${query}` : path),
    () => MailRoute.Elsewhere({ params: { "*": path.replace(/^\//u, "") } })
  );
}

export function locationOf(route: MailRoute) {
  switch (route._tag) {
    case "Home":
    case "Index": {
      return {
        mailboxId: null,
        folder: "inbox",
        conversationId: null,
        search: route.search,
      };
    }

    case "Mailbox": {
      return {
        mailboxId: route.params.mailboxId,
        folder: "inbox",
        conversationId: null,
        search: route.search,
      };
    }

    case "Folder": {
      return {
        mailboxId: route.params.mailboxId,
        folder: route.params.folder,
        conversationId: null,
        search: route.search,
      };
    }

    case "Conversation": {
      return {
        mailboxId: route.params.mailboxId,
        folder: route.params.folder,
        conversationId: route.params.conversationId,
        search: route.search,
      };
    }

    case "Elsewhere": {
      return {
        mailboxId: null,
        folder: "inbox",
        conversationId: null,
        search: {},
      };
    }

    default: {
      return route satisfies never;
    }
  }
}

/** Search params with the undefined (and empty) ones left out, as routes take them. */
function cleanSearch(search: MailSearch) {
  const out: Types.Mutable<MailSearch> = {};

  if (search.q) out.q = search.q;

  if (search.match) out.match = search.match;

  if (search.quote) out.quote = search.quote;

  if (search.unread) out.unread = search.unread;

  if (search.compose) out.compose = search.compose;

  if (search.sheet) out.sheet = search.sheet;

  if (search.original) out.original = search.original;

  if (search.preview) out.preview = search.preview;

  if (search.panel) out.panel = search.panel;

  if (search.organize) out.organize = search.organize;

  if (search.safety) out.safety = search.safety;

  return out;
}

/** A mailbox's folder or a conversation in it, with search params. */
export function mailPlace(
  mailboxId: string | null,
  folder: string,
  conversationId: string | null,
  search: MailSearch = {}
) {
  return {
    mailboxId,
    folder,
    conversationId,
    search: cleanSearch(search),
  } satisfies MailPlace;
}

/** The route of a place, the canonical way (`mailPath`): Inbox has no folder segment. */
export function mailRoute({
  mailboxId,
  folder,
  conversationId,
  search,
}: MailPlace) {
  const s = cleanSearch(search);

  if (mailboxId === null) return MailRoute.Index({ search: s });

  if (conversationId) {
    return MailRoute.Conversation({
      params: { mailboxId, folder, conversationId },
      search: s,
    });
  }

  if (folder !== "inbox") {
    return MailRoute.Folder({ params: { mailboxId, folder }, search: s });
  }

  return MailRoute.Mailbox({ params: { mailboxId }, search: s });
}

/** A place's href, for a link. */
export function mailHref(
  mailboxId: string,
  folder: string,
  conversationId: string | null,
  search: MailSearch = {}
) {
  return MailRoute.print(
    mailRoute(mailPlace(mailboxId, folder, conversationId, search))
  );
}

/** The search params that stay when moving between the screen's pages. */
export function keptSearch(search: MailSearch) {
  return { q: search.q, unread: search.unread, compose: search.compose };
}
