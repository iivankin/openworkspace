import { Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Router } from "effect/ui";

import type {
  ConversationSummary,
  Mailbox,
  MailFolder,
} from "../../shared/api/mail-schemas.ts";
import { DRAFTS_FOLDER_ID } from "../../shared/folder-order.ts";
import { kept } from "./api.ts";
import type { MailError } from "./api.ts";
import {
  keptSearch,
  locationOf,
  MailPlace,
  mailPlace,
  MailRoute,
  mailRoute,
  parseMailRoute,
} from "./routes.ts";
import type { MailLocation } from "./routes.ts";

/**
 * Goes to a place on the mail screen: a new history entry, or in place of
 * the current one. Mail's routes (`MailRoute`) print the URL; the app's
 * Router doesn't know their tags, so it navigates to the printed href.
 */
export class NavigateMail extends Command.Service<NavigateMail>()(
  "mail/NavigateMail",
  {
    args: { to: MailPlace, replace: Schema.Boolean },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      // Mail's query keys are declared (`ClientModule.search`), so a change
      // to them alone is a navigation too: opening a sheet pushes, Back closes it.
      return ({ to, replace }) =>
        router.navigate(MailRoute.print(mailRoute(to)), { replace });
    })
  );
}

/** Where the mail screen is: the URL, read against the mailboxes and folders once they load. */
export type Resolved = {
  readonly location: MailLocation;
  readonly mailboxes: readonly Mailbox[] | null;
  readonly mailbox: Mailbox | null;
  /** Whether the URL's mailbox is one of theirs: not, once the list lacks it. */
  readonly known: boolean;
  /** The mailbox to read: the URL's until the list says otherwise. */
  readonly mailboxId: string | null;
  readonly folders: readonly MailFolder[] | null;
  readonly folder: string;
  readonly conversationId: string | null;
  /** Where the URL should be once both lists are known, when it says something else. */
  readonly canonical: MailPlace | null;
};

export function resolve(
  props: { readonly path: string; readonly search: string },
  mailboxesAnswer: AsyncResult.AsyncResult<readonly Mailbox[], MailError>,
  foldersAnswer: AsyncResult.AsyncResult<
    { readonly folders: readonly MailFolder[] },
    MailError
  > | null
) {
  const route = parseMailRoute(props.path, props.search);
  const location = locationOf(route);
  const mailboxesResult = kept(mailboxesAnswer);
  const foldersResult = foldersAnswer && kept(foldersAnswer);

  const mailboxes = AsyncResult.isSuccess(mailboxesResult)
    ? mailboxesResult.value
    : null;

  const mailbox = mailboxes
    ? (mailboxes.find((item) => item.id === location.mailboxId) ??
      mailboxes[0] ??
      null)
    : null;

  const mailboxId = mailboxes ? (mailbox?.id ?? null) : location.mailboxId;

  const folders =
    foldersResult && AsyncResult.isSuccess(foldersResult)
      ? foldersResult.value.folders
      : null;

  const folderKnown =
    folders === null ||
    location.folder === DRAFTS_FOLDER_ID ||
    folders.some((item) => item.id === location.folder);

  const mailboxKnown =
    mailboxes === null ||
    location.mailboxId === null ||
    mailboxes.some((item) => item.id === location.mailboxId);

  const folder = folderKnown ? location.folder : "inbox";

  // One open in a folder someone deleted is in the Inbox now, and stays open.
  const conversationId = mailboxKnown ? location.conversationId : null;

  const canonical =
    mailbox &&
    folders &&
    (route._tag === "Index" ||
      // The Inbox has no folder segment.
      (route._tag === "Folder" && route.params.folder === "inbox") ||
      (location.mailboxId !== null && (!mailboxKnown || !folderKnown)))
      ? mailPlace(
          mailbox.id,
          folder,
          conversationId,
          keptSearch(location.search)
        )
      : null;

  return {
    location,
    mailboxes,
    mailbox,
    known: mailboxKnown,
    mailboxId,
    folders,
    folder,
    conversationId,
    canonical,
  } satisfies Resolved;
}

/**
 * The list a resolved screen shows: its query's args, once the mailbox is
 * known. The URL's `q` (set from the finder) and `unread` filter it.
 */
export const listArgs = (r: Resolved) =>
  r.mailboxId === null
    ? undefined
    : {
        mailboxId: r.mailboxId,
        folder: r.folder,
        search: (r.location.search.q ?? "").trim(),
        unreadOnly: unreadOnly(r),
      };

/** Whether the list shows only unread mail (`?unread=1`; Drafts has none). */
export const unreadOnly = (r: Resolved) =>
  r.location.search.unread === "1" && r.folder !== DRAFTS_FOLDER_ID;

/** The list a conversation was open over: the same folder and search, nothing open. */
export const listPlace = (mailboxId: string, r: Resolved) =>
  mailPlace(mailboxId, r.folder, null, keptSearch(r.location.search));

/** The folder a mailbox switch keeps: one every mailbox has, else the Inbox. */
export function switchFolder(folder: string) {
  return folder === DRAFTS_FOLDER_ID ||
    ["inbox", "sent", "archive", "spam", "trash"].includes(folder)
    ? folder
    : "inbox";
}

/** The loaded rows of a list result (the last ones, as the list keeps them through a failed refresh), or none. */
export const rowsOfResult = (
  result: AsyncResult.AsyncResult<
    { readonly items: readonly ConversationSummary[] },
    unknown
  >
) =>
  Option.match(AsyncResult.value(result), {
    onNone: () => [],
    onSome: ({ items }) => items,
  });

/** A conversation's first page, once it loaded (kept through a failed refresh). */
export const headOfResult = <Page>(
  result: AsyncResult.AsyncResult<{ readonly pages: readonly Page[] }, unknown>
) =>
  Option.match(AsyncResult.value(result), {
    onNone: () => null,
    onSome: ({ pages }) => pages[0] ?? null,
  });

/** A Drafts row that is an unsent message of its own: it opens the composer. */
export const isOwnDraft = (row: ConversationSummary) =>
  row.draftId === row.conversationId;

/** A row the reader opens: Previous and Next pass over unsent messages. */
export const isConversation = (row: ConversationSummary) => !isOwnDraft(row);

/** A conversation's neighbours in `rows`. */
export function placeIn(rows: readonly ConversationSummary[], id: string) {
  const index = rows.findIndex((row) => row.conversationId === id);

  return index === -1
    ? null
    : {
        id,
        previous: rows[index - 1]?.conversationId ?? null,
        next: rows[index + 1]?.conversationId ?? null,
      };
}

/** A conversation that was open and isn't there any more (404 on a refresh). */
export const goneConversation = (
  result: AsyncResult.AsyncResult<unknown, MailError>
) =>
  AsyncResult.isFailure(result) &&
  Option.isSome(result.previousSuccess) &&
  Option.match(AsyncResult.error(result), {
    onNone: () => false,
    onSome: (error) => error.code === "NOT_FOUND",
  });
