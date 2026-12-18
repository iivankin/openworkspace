import type {
  FinderContext,
  FinderResult,
  FinderSource,
} from "@open-workspace/core/ui";
import { Effect } from "effect";
import { HttpApiClient } from "effect/http-api";
import { List, Mail } from "lucide";

import { MailApi } from "../../shared/api/mail-api.ts";
import type { ConversationSummary } from "../../shared/api/mail-schemas.ts";
import { folderName } from "./format.ts";
import {
  keptSearch,
  locationOf,
  mailHref,
  MailRoute,
  mailRoute,
  mailPlace,
  parseMailRoute,
} from "./routes.ts";

/** The list endpoint's limit on the search text. */
const MAX_SEARCH = 200;

/** The finder's rows for one search: a few, the list has the rest. */
const FINDER_ROWS = 5;

const SYSTEM_FOLDERS = new Set([
  "inbox",
  "sent",
  "drafts",
  "archive",
  "spam",
  "trash",
]);

/** Where the app is, as mail reads it: the open mailbox and folder, if on mail. */
const hereOf = (context: FinderContext) =>
  locationOf(parseMailRoute(context.path, context.search));

/** The open folder's list, filtered by `text` (`q`); the composer stays open. */
function resultsHref(text: string, context: FinderContext) {
  const here = hereOf(context);

  return MailRoute.print(
    mailRoute(
      mailPlace(here.mailboxId, here.folder, null, {
        ...keptSearch(here.search),
        q: text,
      })
    )
  );
}

/** A found conversation's row: it opens with its hit first, over the search's list. */
function row(
  mailboxId: string,
  folder: string,
  text: string,
  conversation: ConversationSummary
) {
  const sender =
    conversation.direction === "outgoing"
      ? `To ${conversation.toAddresses[0] ?? "no one yet"}`
      : (conversation.fromName ?? conversation.fromAddress);

  const snippet =
    conversation.searchMatch?.snippet ?? conversation.preview.trim();

  // A Drafts row that is its own draft opens the composer.
  const href =
    conversation.draftId !== null &&
    conversation.draftId === conversation.conversationId
      ? mailHref(mailboxId, folder, null, {
          q: text,
          compose: conversation.draftId,
        })
      : mailHref(mailboxId, folder, conversation.conversationId, {
          q: text,
          match: conversation.searchMatch?.id,
          quote: conversation.searchMatch?.quoted ? "1" : undefined,
        });

  return {
    id: conversation.conversationId,
    title: conversation.subject.trim() || "(no subject)",
    detail: snippet ? `${sender} · ${snippet}` : sender,
    href,
    icon: Mail,
  } satisfies FinderResult;
}

/**
 * Mail in the finder: the open folder's conversations that match (the
 * first mailbox's Inbox elsewhere), as the list's own search finds them,
 * and "Show all mail results", which opens that list filtered by the text.
 */
export const mailFinderSource: FinderSource = {
  id: "email.mail",
  label: "Mail",
  scope: "mail",
  showAll: (text, context) => {
    const { folder } = hereOf(context);

    const where = SYSTEM_FOLDERS.has(folder)
      ? folderName(folder, undefined)
      : "this folder";

    return {
      id: "email.mail.all",
      title: "Show all mail results",
      detail: `“${text}” in ${where}`,
      href: resultsHref(text, context),
      icon: List,
    };
  },
  search: (text, context) =>
    Effect.gen(function* () {
      const client = yield* HttpApiClient.make(MailApi);
      const here = hereOf(context);

      const mailboxId =
        here.mailboxId ??
        (yield* client.mailboxes.list()).mailboxes[0]?.id ??
        null;

      if (mailboxId === null) return [];

      const page = yield* client.conversations.list({
        query: {
          mailboxId,
          folder: here.folder,
          limit: FINDER_ROWS,
          search: text.slice(0, MAX_SEARCH),
        },
      });

      return page.conversations.map((conversation) =>
        row(mailboxId, here.folder, text, conversation)
      );
    }),
};
