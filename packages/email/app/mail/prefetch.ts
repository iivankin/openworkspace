import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import type { ConversationSummary } from "../../shared/api/mail-schemas.ts";
import { GetConversation, GetFolders, ListConversations } from "./api.ts";

/** Loads what switching to these mailboxes shows: their folders and the folder's first page. */
export class PrefetchMailboxes extends Command.Service<PrefetchMailboxes>()(
  "mail/PrefetchMailboxes",
  {
    args: {
      mailboxIds: Schema.Array(Schema.String),
      folder: Schema.String,
    },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<GetFolders | ListConversations>();

      return ({ mailboxIds, folder }) =>
        Effect.forEach(
          mailboxIds,
          (mailboxId) =>
            Effect.all(
              [
                GetFolders.prefetch({ mailboxId }),
                ListConversations.prefetch({
                  mailboxId,
                  folder,
                  search: "",
                  unreadOnly: false,
                }),
              ],
              { concurrency: "unbounded", discard: true }
            ),
          { concurrency: "unbounded", discard: true }
        ).pipe(Effect.provide(context));
    })
  );
}

/**
 * Loads conversations before they open: a hovered row a moment after the
 * pointer settles (at once on press), and the open one's neighbours, so
 * stepping through the list doesn't wait. A new hover replaces the last.
 */
export class PrefetchConversations extends Command.Service<PrefetchConversations>()(
  "mail/PrefetchConversations",
  {
    args: {
      kind: Schema.Literals(["hover", "neighbours"]),
      delayMillis: Schema.Number,
      items: Schema.Array(
        Schema.Struct({
          mailboxId: Schema.String,
          conversationId: Schema.String,
          match: Schema.String,
        })
      ),
    },
    group: ["kind"],
    mode: "switch",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<GetConversation>();

      return ({ delayMillis, items }) =>
        Effect.sleep(delayMillis).pipe(
          Effect.andThen(
            Effect.forEach(items, (item) => GetConversation.prefetch(item), {
              concurrency: "unbounded",
              discard: true,
            })
          ),
          Effect.provide(context)
        );
    })
  );
}

/** What loading these rows' conversations asks for (drafts open the composer instead). */
export const prefetchItems = (
  mailboxId: string,
  rows: readonly ConversationSummary[],
  ids: readonly string[]
) =>
  ids.flatMap((id) => {
    const row = rows.find((item) => item.conversationId === id);

    if (!row || row.draftId === row.conversationId) return [];

    return [
      { mailboxId, conversationId: id, match: row.searchMatch?.id ?? "" },
    ];
  });
