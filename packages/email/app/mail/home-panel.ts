import { Icon, PanelLoading } from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight, Mail } from "lucide";

import { ConversationSummary } from "../../shared/api/mail-schemas.ts";
import type { Mailbox } from "../../shared/api/mail-schemas.ts";
import {
  kept,
  ListMailboxes,
  MailClient,
  MailDataLayer,
  MailError,
  MailTag,
  MailVersions,
  toMailError,
} from "./api.ts";
import { mailHref } from "./routes.ts";

/** How many unread conversations Home lists. */
const HOME_ROWS = 4;

/**
 * A mailbox's newest unread conversations in its Inbox, a few of them: the
 * folder list's own request (GET /api/mail/conversations, unread only), one
 * short page. Realtime announcements refresh it like the screen's lists.
 */
export class ListLatestUnread extends Query.Service<ListLatestUnread>()(
  "mail/ListLatestUnread",
  {
    args: { mailboxId: Schema.String },
    success: Schema.Array(ConversationSummary),
    error: MailError,
    staleTime: "5 minutes",
    tags: [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const versions = yield* MailVersions;

      return ({ mailboxId }) =>
        client.conversations
          .list({
            query: {
              mailboxId,
              folder: "inbox",
              limit: HOME_ROWS,
              unreadOnly: "true",
            },
          })
          .pipe(
            Effect.mapError(toMailError),
            Effect.map((page) => {
              versions.record(
                mailboxId,
                "home\0unread",
                page.version,
                ListLatestUnread.invalidate({ mailboxId })
              );

              return page.conversations;
            })
          );
    })
  );
}

const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

/**
 * "7 unread, 2 in Customer care": the Inbox unread count of every mailbox,
 * then how much of it is in shared mailboxes (the two with the most).
 */
export function unreadSummary(mailboxes: readonly Mailbox[]) {
  const total = mailboxes.reduce(
    (sum, mailbox) => sum + mailbox.unreadCount,
    0
  );

  if (total === 0) return "No unread mail";

  const shared = mailboxes
    .filter((mailbox) => mailbox.kind === "shared" && mailbox.unreadCount > 0)
    .toSorted((a, b) => b.unreadCount - a.unreadCount);

  const [only] = shared;

  if (shared.length === 1 && only && only.unreadCount === total) {
    return `${total} unread in ${only.displayName}`;
  }

  if (shared.length === 0) return `${total} unread`;

  return `${total} unread, ${listFormat.format(
    shared
      .slice(0, 2)
      .map((mailbox) => `${mailbox.unreadCount} in ${mailbox.displayName}`)
  )}`;
}

/** Mail's panel on Home: the newest unread conversations across the person's mailboxes. */
export const MailHomePanel = Html.component({
  name: "MailHomePanel",
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    mailboxes: { query: ListMailboxes, args: () => ({}) },
    unread: {
      queryMany: ListLatestUnread,
      args: ($) =>
        Option.match(AsyncResult.value($.queries.mailboxes), {
          onNone: () => [],
          onSome: (mailboxes) =>
            mailboxes
              .filter((mailbox) => mailbox.unreadCount > 0)
              .map((mailbox) => ({ mailboxId: mailbox.id })),
        }),
    },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const mailboxes = kept(h.queries.mailboxes);

      const unread = h.queries.unread.map(({ args, result }) => ({
        args,
        result: kept(result),
      }));

      // Shown once every mailbox's answered: rows arriving mailbox by
      // mailbox would reorder under the pointer.
      const loading =
        !AsyncResult.isSuccess(mailboxes) ||
        unread.some(({ result }) => AsyncResult.isInitial(result));

      // As many rows as there'll be, once the unread count is known.
      const expected = AsyncResult.isSuccess(mailboxes)
        ? Math.min(
            HOME_ROWS,
            mailboxes.value.reduce((sum, item) => sum + item.unreadCount, 0)
          )
        : HOME_ROWS;

      const failed = unread.some(({ result }) => AsyncResult.isFailure(result));

      const rows = unread
        .flatMap(({ args, result }) =>
          AsyncResult.isSuccess(result)
            ? result.value.map((row) => ({ mailboxId: args.mailboxId, row }))
            : []
        )
        .toSorted((a, b) => b.row.timelineAt.localeCompare(a.row.timelineAt))
        .slice(0, HOME_ROWS);

      return h.div.class("mx-home").children(
        h.h2
          .class("mx-home-title")
          .children(
            h.a
              .attr("href", "/mail")
              .children(
                h.span.class("mx-home-icon").children(Icon(h, Mail)),
                "Mail",
                Icon(h, ChevronRight)
              )
          ),
        AsyncResult.isFailure(mailboxes) || !loading
          ? AsyncResult.match(mailboxes, {
              onInitial: () => PanelLoading(h, HOME_ROWS),
              onFailure: () =>
                h.p
                  .class("mx-home-note")
                  .children(
                    "Mail couldn't be loaded. Reload the page to try again."
                  ),
              onSuccess: ({ value }) => [
                rows.length > 0 &&
                  h.ul.class("mx-home-rows").children(
                    rows.map(({ mailboxId, row }) =>
                      h.li.key(`${mailboxId}-${row.conversationId}`).children(
                        h.a
                          .class("mx-home-row")
                          .attr(
                            "href",
                            mailHref(mailboxId, "inbox", row.conversationId)
                          )
                          .children(
                            h.b.children(row.conversationLabel),
                            h.span
                              .attr("dir", "auto")
                              .children(row.subject || "(no subject)")
                          )
                      )
                    )
                  ),
                h.p
                  .class("mx-home-note")
                  .children(
                    rows.length === 0 && failed
                      ? "New mail couldn't be loaded. Reload the page to try again."
                      : unreadSummary(value)
                  ),
              ],
            })
          : [
              PanelLoading(h, expected),
              // Known before the rows are, and stays under them.
              h.p
                .class("mx-home-note")
                .children(
                  AsyncResult.isSuccess(mailboxes)
                    ? unreadSummary(mailboxes.value)
                    : "\u00A0"
                ),
            ]
      );
    },
  })
  .pipe(
    Component.provide(
      ListLatestUnread.layer.pipe(Layer.provideMerge(MailDataLayer))
    )
  );
