// Not the `ui` barrel: it brings the app's module list, which unit tests of
// mail's client code don't have.
import { keepLoaded } from "@open-workspace/core/ui/keep-loaded";
import { ModuleSeeds } from "@open-workspace/core/ui/module-seeds";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import type { AsyncResult } from "effect/reactivity";
import { Query, UiHttpApi } from "effect/ui";

import { MailApi } from "../../shared/api/mail-api.ts";
import {
  ConversationListPage,
  ConversationPage,
  Mailbox,
  MailFolder,
  MessageAttachment,
} from "../../shared/api/mail-schemas.ts";
import {
  MAX_TRANSLATION_CHARACTERS,
  MAX_TRANSLATION_SEGMENTS,
} from "../../shared/mail-translation.ts";
import { CONVERSATION_PAGE_SIZE } from "../../shared/mail.ts";
import { emailHtmlTextSegments, translatedEmailHtml } from "./translation.ts";

/** The mail API's typed client. Needs an `HttpClient` from the entry. */
export class MailClient extends Context.Service<
  MailClient,
  HttpApiClient.ForApi<typeof MailApi>
>()("mail/MailClient") {
  static readonly layer = Layer.effect(MailClient, HttpApiClient.make(MailApi));
}

/** Why a mail request failed, in the API's words: `{ code, message }`. */
export const MailError = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
});

export type MailError = typeof MailError.Type;

/** A mail API error body: `{ ok: false, error: { code, message } }`. */
const MailFailureBody = Schema.Struct({
  ok: Schema.Literal(false),
  error: MailError,
});

const isMailFailureBody = Schema.is(MailFailureBody);

const isMailError = Schema.is(MailError);

/** Any failure of a mail API call as `MailError`: the API's own sentence, or a connection problem. */
export function toMailError(cause: unknown) {
  if (isMailFailureBody(cause)) {
    return { code: cause.error.code, message: cause.error.message };
  }

  return {
    code: "NETWORK",
    message:
      "Couldn't reach the workspace. Check your connection, then try again.",
  };
}

/** Failures that may pass if asked again: no answer, or the server's (5xx). */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "NETWORK",
  "INTERNAL_ERROR",
  "BAD_GATEWAY",
  "UNAVAILABLE",
]);

/** Whether a failure with this code may pass if asked again (the connection, or the server for a moment). */
export const isTransient = (code: string) => TRANSIENT_CODES.has(code);

/**
 * A mail query's result as the screens read it: a refresh that failed for a
 * moment (the connection dropped, say, while a reply is written) keeps what
 * had loaded. An answer such as "no access any more" doesn't.
 */
export const kept = <A>(result: AsyncResult.AsyncResult<A, MailError>) =>
  keepLoaded(
    result,
    Option.exists((error) => isTransient(error.code))
  );

const mailError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, toMailError);

/**
 * The mailbox change counter each cached read reflects. The realtime socket
 * announces a mailbox's counter when it opens and after every change; only
 * reads older than it are fetched again (`stale`). Own changes refetch what
 * they patched, and the echo of the change then finds nothing older.
 */
export class MailVersions extends Context.Service<
  MailVersions,
  {
    /** A read of `mailboxId` at `version`, and how to read it again. */
    readonly record: (
      mailboxId: string,
      key: string,
      version: number,
      refresh: Effect.Effect<void, never, Query.Cache>
    ) => void;
    /** The refreshes of reads older than `announced`, each once per announced version. */
    readonly stale: (
      mailboxId: string,
      announced: number
    ) => readonly Effect.Effect<void, never, Query.Cache>[];
  }
>()("mail/MailVersions") {
  /**
   * The records of the app's query cache. They describe what that cache
   * holds, so the app builds this Layer once (mail's `layers`), and the
   * screen, the badge and the realtime sockets, which provide it too, get
   * that one record; another app (a Play test, a new tab) starts empty.
   */
  static readonly layer = Layer.sync(MailVersions, makeVersionStore);
}

function makeVersionStore() {
  const reads = new Map<
    string,
    Map<
      string,
      {
        version: number;
        refreshedFor: number;
        refresh: Effect.Effect<void, never, Query.Cache>;
      }
    >
  >();

  const ofMailbox = (mailboxId: string) => {
    let map = reads.get(mailboxId);

    if (!map) reads.set(mailboxId, (map = new Map()));

    return map;
  };

  const store: MailVersions["Service"] = {
    record: (mailboxId, key, version, refresh) => {
      const map = ofMailbox(mailboxId);
      const known = map.get(key);
      map.set(key, {
        version,
        refreshedFor: known?.refreshedFor ?? -1,
        refresh,
      });
    },
    stale: (mailboxId, announced) => {
      const out: Effect.Effect<void, never, Query.Cache>[] = [];

      for (const read of ofMailbox(mailboxId).values()) {
        if (read.version < announced && read.refreshedFor < announced) {
          read.refreshedFor = announced;
          out.push(read.refresh);
        }
      }

      return out;
    },
  };

  return store;
}

/** Every mail query carries it; a change with no optimistic form invalidates it. */
export const MailTag = Query.Tag("mail");

/** A mailbox's folders, with the mailbox version they reflect. */
const FolderList = Schema.Struct({
  version: Schema.Number,
  folders: Schema.Array(MailFolder),
});

/**
 * Mail's part of /api/bootstrap (worker/mail/bootstrap.ts), as the API
 * sends it: the mailbox list, and for a mail screen its mailbox's folders
 * and its folder's first page.
 */
const MailStartup = Schema.Struct({
  mailboxes: Schema.Array(Mailbox),
  mailbox: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      folder: Schema.String,
      folders: FolderList,
      /** The list's answer without the `ok` every answer carries. */
      conversations: Schema.NullOr(
        Schema.Record(Schema.String, Schema.Unknown)
      ),
    })
  ),
});

const decodeStartup = Schema.decodeUnknownOption(MailStartup);

const decodePage = Schema.decodeUnknownOption(ConversationListPage);

/**
 * What `read` finds in mail's startup data, the first time `key` asks while
 * it's fresh (`ModuleSeeds`); otherwise `fetch`, from the server.
 */
const orStartup = <A, E, R>(
  seeds: ModuleSeeds["Service"],
  key: string,
  read: (startup: typeof MailStartup.Type) => A | null | undefined,
  fetch: Effect.Effect<A, E, R>
) =>
  seeds.take("email", key).pipe(
    Effect.map((seed) =>
      Option.flatMap(Option.flatMap(seed, decodeStartup), (startup) =>
        Option.fromNullishOr(read(startup))
      )
    ),
    Effect.flatMap(
      Option.match({ onNone: () => fetch, onSome: Effect.succeed })
    )
  );

/** GET /api/mail/mailboxes: the mailboxes the person may open, with unread counts. */
export class ListMailboxes extends Query.Service<ListMailboxes>()(
  "mail/ListMailboxes",
  {
    success: Schema.Array(Mailbox),
    error: MailError,
    staleTime: "30 seconds",
    tags: [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const versions = yield* MailVersions;
      const seeds = yield* ModuleSeeds;

      return () =>
        orStartup(
          seeds,
          "mailboxes",
          (startup) => startup.mailboxes,
          client.mailboxes.list().pipe(
            mailError,
            Effect.map(({ mailboxes }) => mailboxes)
          )
        ).pipe(
          Effect.map((mailboxes) => {
            for (const mailbox of mailboxes) {
              versions.record(
                mailbox.id,
                "mailboxes",
                mailbox.version,
                ListMailboxes.invalidate()
              );
            }

            return mailboxes;
          })
        );
    })
  );
}

/** GET /api/mail/mailboxes/:id/folders, with the version it reflects. */
export class GetFolders extends Query.Service<GetFolders>()("mail/GetFolders", {
  args: { mailboxId: Schema.String },
  success: FolderList,
  error: MailError,
  staleTime: "5 minutes",
  tags: [MailTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const versions = yield* MailVersions;
      const seeds = yield* ModuleSeeds;

      return ({ mailboxId }) =>
        orStartup(
          seeds,
          `folders\0${mailboxId}`,
          ({ mailbox }) => (mailbox?.id === mailboxId ? mailbox.folders : null),
          client.mailboxes.folders({ params: { id: mailboxId } }).pipe(
            mailError,
            Effect.map(({ version, folders }) => ({ version, folders }))
          )
        ).pipe(
          Effect.map(({ version, folders }) => {
            versions.record(
              mailboxId,
              "folders",
              version,
              GetFolders.invalidate({ mailboxId })
            );

            return { version, folders };
          })
        );
    })
  );
}

export const ListArgs = {
  mailboxId: Schema.String,
  folder: Schema.String,
  search: Schema.String,
  unreadOnly: Schema.Boolean,
};

export type ListArgs = {
  readonly mailboxId: string;
  readonly folder: string;
  readonly search: string;
  readonly unreadOnly: boolean;
};

/** The list request's query; cursor, search and unread-only only when set. */
type ListQuery = {
  mailboxId: string;
  folder: string;
  limit: number;
  cursor?: string;
  search?: string;
  unreadOnly?: "true";
};

/** GET /api/mail/conversations: a folder's list, page by page (25 a page). */
export class ListConversations extends Query.InfiniteService<ListConversations>()(
  "mail/ListConversations",
  {
    args: ListArgs,
    page: ConversationListPage,
    items: (page) => page.conversations,
    key: (row) => row.conversationId,
    cursor: Schema.String,
    next: (last) => Option.fromNullishOr(last.nextCursor),
    error: MailError,
    // Realtime announcements say when a mailbox changed; a list stays fresh.
    staleTime: "5 minutes",
    tags: [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const versions = yield* MailVersions;
      const seeds = yield* ModuleSeeds;

      return (args, cursor) => {
        const query: ListQuery = {
          mailboxId: args.mailboxId,
          folder: args.folder,
          limit: CONVERSATION_PAGE_SIZE,
        };

        if (Option.isSome(cursor)) query.cursor = cursor.value;

        if (args.search) query.search = args.search;

        if (args.unreadOnly) query.unreadOnly = "true";

        const fetched = client.conversations.list({ query }).pipe(mailError);

        // The folder's first page, unfiltered, may be the one startup read.
        const first =
          Option.isNone(cursor) && args.search === "" && !args.unreadOnly
            ? orStartup(
                seeds,
                `list\0${args.mailboxId}\0${args.folder}`,
                ({ mailbox }) =>
                  mailbox?.id === args.mailboxId &&
                  mailbox.folder === args.folder &&
                  mailbox.conversations !== null
                    ? Option.getOrNull(
                        decodePage({ ok: true, ...mailbox.conversations })
                      )
                    : null,
                fetched
              )
            : fetched;

        return first.pipe(
          Effect.tap((page) =>
            Effect.sync(() => {
              if (Option.isNone(cursor)) {
                versions.record(
                  args.mailboxId,
                  `list\0${args.folder}\0${args.search}\0${args.unreadOnly}`,
                  page.version,
                  ListConversations.invalidate(args)
                );
              }
            })
          )
        );
      };
    })
  );
}

export type ConversationArgs = {
  readonly mailboxId: string;
  readonly conversationId: string;
  readonly match: string;
};

/** How many messages a page of a conversation holds. */
export const MESSAGE_PAGE_SIZE = 25;

/** GET /api/mail/conversations/:id: newest messages first page, older ones on request. */
export class GetConversation extends Query.InfiniteService<GetConversation>()(
  "mail/GetConversation",
  {
    args: {
      mailboxId: Schema.String,
      conversationId: Schema.String,
      match: Schema.String,
    },
    page: ConversationPage,
    items: (page) => page.messages,
    key: (message) => message.id,
    cursor: Schema.String,
    next: (last) => Option.fromNullishOr(last.nextCursor),
    error: MailError,
    staleTime: "5 minutes",
    tags: [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const versions = yield* MailVersions;

      return (args, cursor) =>
        client.conversations
          .get({
            params: { id: args.conversationId },
            query: {
              mailboxId: args.mailboxId,
              limit: MESSAGE_PAGE_SIZE,
              ...(Option.isSome(cursor)
                ? { cursor: cursor.value }
                : args.match
                  ? { match: args.match }
                  : {}),
            },
          })
          .pipe(
            mailError,
            Effect.tap((page) =>
              Effect.sync(() => {
                if (Option.isNone(cursor)) {
                  versions.record(
                    args.mailboxId,
                    `conversation\0${args.conversationId}\0${args.match}`,
                    page.version,
                    GetConversation.invalidate(args)
                  );
                }
              })
            )
          );
    })
  );
}

let sanitizer: Promise<typeof import("./sanitize.ts")> | undefined;

/** The HTML sanitizer and DOMPurify, one chunk off the app's entry. */
function loadSanitizer() {
  sanitizer ??= import("./sanitize.ts").catch((cause: unknown) => {
    sanitizer = undefined;
    throw cause;
  });

  return sanitizer;
}

/**
 * A message's HTML made safe for its sandboxed frame (DOMPurify in the
 * browser, remote images through the proxy with their tokens): the frame's
 * document, whether it is rich enough to show as HTML rather than its text,
 * and whether it has a quote to fold. Worked out once per message.
 */
export class SanitizeMessage extends Query.Service<SanitizeMessage>()(
  "mail/SanitizeMessage",
  {
    args: {
      mailboxId: Schema.String,
      messageId: Schema.String,
      html: Schema.String,
      attachments: Schema.Array(MessageAttachment),
      remoteTokens: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    },
    success: Schema.Struct({
      srcDoc: Schema.String,
      rich: Schema.Boolean,
      hasHtmlQuote: Schema.Boolean,
    }),
    error: MailError,
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.tryPromise({
      try: () => loadSanitizer(),
      catch: () => ({
        code: "UNAVAILABLE",
        message: "This message couldn't be shown. Reload the page.",
      }),
    }).pipe(
      Effect.map((module) => {
        const safe = module.sanitizeEmailHtml(args);

        return {
          srcDoc: safe.srcDoc,
          rich: safe.renderAsHtml,
          hasHtmlQuote: safe.hasHtmlQuote,
        };
      })
    )
  );
}

const translateRequest = (
  client: HttpApiClient.ForApi<typeof MailApi>,
  input: {
    readonly mailboxId: string;
    readonly messageId: string;
    readonly language: string;
    readonly segments: readonly string[];
  }
) =>
  client.conversations
    .translate({
      params: { id: input.messageId },
      query: { mailboxId: input.mailboxId },
      payload: { language: input.language, segments: input.segments },
    })
    .pipe(
      mailError,
      Effect.flatMap(({ translations }) =>
        translations.length !== input.segments.length ||
        translations.some((text) => !text.trim())
          ? Effect.fail<MailError>({
              code: "BAD_GATEWAY",
              message: "The translation came back incomplete. Try again.",
            })
          : Effect.succeed(translations)
      )
    );

const tooLong = (segments: readonly string[]) =>
  segments.length > MAX_TRANSLATION_SEGMENTS ||
  segments.join("").length > MAX_TRANSLATION_CHARACTERS;

/**
 * A message's body in another language (POST /messages/:id/translate): the
 * frame's document with its text nodes translated, or the plain text.
 * Kept for the session: showing it again costs nothing.
 */
export class TranslateMessage extends Query.Service<TranslateMessage>()(
  "mail/TranslateMessage",
  {
    args: {
      mailboxId: Schema.String,
      messageId: Schema.String,
      language: Schema.String,
      format: Schema.Literals(["document", "text"]),
      /** The sanitized document, or the plain text. */
      body: Schema.String,
    },
    success: Schema.String,
    error: MailError,
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        Effect.gen(function* () {
          const segments =
            args.format === "text"
              ? [args.body].filter((text) => text.trim())
              : emailHtmlTextSegments(args.body);

          if (segments.length === 0) {
            return yield* Effect.fail<MailError>({
              code: "BAD_REQUEST",
              message: "Message has no text to translate",
            });
          }

          if (tooLong(segments)) {
            return yield* Effect.fail<MailError>({
              code: "BAD_REQUEST",
              message: "Message is too long to translate",
            });
          }

          const translations = yield* translateRequest(client, {
            ...args,
            segments,
          });

          if (args.format === "text") {
            // translateRequest checked there is one translation per segment.
            const text = translations[0];

            if (text === undefined) {
              return yield* Effect.fail<MailError>({
                code: "BAD_GATEWAY",
                message: "The translation came back incomplete. Try again.",
              });
            }

            return text;
          }

          const translated = translatedEmailHtml(args.body, translations);

          if (translated === null) {
            return yield* Effect.fail<MailError>({
              code: "BAD_GATEWAY",
              message: "The translation came back incomplete. Try again.",
            });
          }

          return translated;
        });
    })
  );
}

/** Text segments in another language, in order (a PDF page's lines). */
export class TranslateSegments extends Query.Service<TranslateSegments>()(
  "mail/TranslateSegments",
  {
    args: {
      mailboxId: Schema.String,
      messageId: Schema.String,
      language: Schema.String,
      segments: Schema.Array(Schema.String),
    },
    success: Schema.Array(Schema.String),
    error: MailError,
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        tooLong(args.segments)
          ? Effect.fail<MailError>({
              code: "BAD_REQUEST",
              message: "Page is too long to translate",
            })
          : translateRequest(client, args);
    })
  );
}

/** GET /messages/:id/authentication: the envelope, authentication results and sender facts of a received message. */
export class GetMessageAuthentication extends UiHttpApi.QueryService<GetMessageAuthentication>()(
  "mail/GetMessageAuthentication",
  {
    api: MailApi,
    client: MailClient,
    group: "conversations",
    endpoint: "authentication",
    staleTime: "Infinity",
  }
) {}

/** Where a message's original (.eml) is served (Hono: a stored file, not JSON). */
export function originalSourceUrl(mailboxId: string, messageId: string) {
  return `/api/mail/messages/${encodeURIComponent(messageId)}/original?mailboxId=${encodeURIComponent(mailboxId)}`;
}

/** The raw source of a message, as it arrived. */
export class GetOriginalSource extends Query.Service<GetOriginalSource>()(
  "mail/GetOriginalSource",
  {
    args: { mailboxId: Schema.String, messageId: Schema.String },
    success: Schema.String,
    error: MailError,
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;

      return ({ mailboxId, messageId }) =>
        Effect.gen(function* () {
          const response = yield* http.get(
            originalSourceUrl(mailboxId, messageId)
          );

          if (response.status >= 400) {
            const body = yield* response.json.pipe(
              Effect.orElseSucceed(() => null)
            );

            return yield* Effect.fail(
              toMailError(body).code === "NETWORK"
                ? {
                    code: "UNAVAILABLE",
                    message: `Original message failed (${response.status})`,
                  }
                : toMailError(body)
            );
          }

          return yield* response.text;
        }).pipe(
          Effect.catch((error) =>
            Effect.fail(isMailError(error) ? error : toMailError(error))
          )
        );
    })
  );
}

/** The data Layers every mail component shares: the client, the version records and the queries. */
export const MailDataLayer = Layer.mergeAll(
  ListMailboxes.layer,
  GetFolders.layer,
  ListConversations.layer,
  GetConversation.layer,
  SanitizeMessage.layer,
  TranslateMessage.layer,
  TranslateSegments.layer,
  GetMessageAuthentication.layer,
  GetOriginalSource.layer
).pipe(
  Layer.provideMerge(MailVersions.layer),
  Layer.provideMerge(MailClient.layer)
);
