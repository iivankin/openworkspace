/**
 * How this person's own changes show in cached mail at once: pure functions
 * from a cached value to the patched one, for the optimistic patches of the
 * mail Commands. A patch is live from the moment the change is made until
 * the refetch it implies lands; a failure drops it.
 *
 * Where a conversation is (`Place`) decides which folders list it, as the
 * server's folder predicates do; a field the cache can't tell is undefined.
 */
import { Schema } from "effect";
import type { Types } from "effect";

import type { ConversationUpdate } from "../../shared/api/groups/conversations.ts";
import {
  ConversationSummary,
  MailboxState,
} from "../../shared/api/mail-schemas.ts";
import type {
  ConversationListPage,
  ConversationPage,
  Mailbox,
  MailFolder,
} from "../../shared/api/mail-schemas.ts";
import {
  conversationFolder,
  DRAFTS_FOLDER_ID,
} from "../../shared/folder-order.ts";

export const Place = Schema.Struct({
  mailboxState: Schema.optional(MailboxState),
  folderId: Schema.optional(Schema.NullOr(Schema.String)),
  hasIncoming: Schema.optional(Schema.Boolean),
  hasOutgoing: Schema.optional(Schema.Boolean),
  /** Deleted for good. */
  gone: Schema.optional(Schema.Boolean),
  /** Listed in Sent, so not in Trash, whatever its state. */
  inSent: Schema.optional(Schema.Boolean),
});

export type Place = typeof Place.Type;

/** A conversation an action takes somewhere: where it was, its unread messages and its row (to put back on Undo). */
export const Moved = Schema.Struct({
  conversationId: Schema.String,
  before: Place,
  after: Place,
  unread: Schema.Number,
  row: Schema.NullOr(ConversationSummary),
});

export type Moved = typeof Moved.Type;

type Maybe = boolean | undefined;

function all(...values: readonly Maybe[]) {
  if (values.includes(false)) return false;

  return values.includes(undefined) ? undefined : true;
}

function is<T>(value: T | undefined, expected: T) {
  return value === undefined ? undefined : value === expected;
}

export type FolderKind = {
  readonly id: string;
  readonly kind: "system" | "custom";
  readonly systemType: string | null;
};

const SYSTEM_FOLDERS = new Set([
  "inbox",
  "sent",
  "archive",
  "spam",
  "trash",
  DRAFTS_FOLDER_ID,
]);

/** A folder by id alone: a system folder's id is its type, anything else is one of the person's. */
export function folderKind(id: string) {
  return (
    SYSTEM_FOLDERS.has(id)
      ? { id, kind: "system", systemType: id }
      : { id, kind: "custom", systemType: null }
  ) satisfies FolderKind;
}

/** Whether `folder` lists a conversation at `place`, as the server's folder predicates say. */
export function lists(folder: FolderKind, place: Place) {
  if (place.gone) return false;
  const inInbox = all(is(place.mailboxState, "active"), place.hasIncoming);

  if (folder.kind === "custom") {
    return all(inInbox, is(place.folderId, folder.id));
  }

  switch (folder.systemType) {
    case "inbox": {
      return inInbox;
    }

    case "sent": {
      return all(
        place.hasOutgoing,
        place.mailboxState === undefined
          ? undefined
          : place.mailboxState !== "trash"
      );
    }

    case "trash": {
      return place.inSent && place.mailboxState === undefined
        ? false
        : is(place.mailboxState, "trash");
    }

    case "archive":
    case "spam": {
      return is(place.mailboxState, folder.systemType);
    }

    default: {
      return false;
    }
  }
}

/** Where a conversation listed in `folderId` is, from that alone. */
export function placeInFolder(folderId: string, place: Place = {}) {
  const folder = folderKind(folderId);

  if (folder.kind === "custom") {
    return {
      ...place,
      mailboxState: "active",
      folderId,
      hasIncoming: true,
    } satisfies Place;
  }

  switch (folder.systemType) {
    case "inbox": {
      return {
        ...place,
        mailboxState: "active",
        hasIncoming: true,
      } satisfies Place;
    }

    case "sent": {
      return { ...place, hasOutgoing: true, inSent: true } satisfies Place;
    }

    case "archive":
    case "spam":
    case "trash": {
      return { ...place, mailboxState: folder.systemType } satisfies Place;
    }

    default: {
      return place;
    }
  }
}

/** Where a row says its conversation is; a Drafts row says nothing. */
export function placeOfRow(row: ConversationSummary) {
  const place: Types.Mutable<Place> = {};

  if (row.draftId !== null) return place;

  place.hasIncoming = row.hasIncoming;

  if (row.hasOutgoing !== undefined) place.hasOutgoing = row.hasOutgoing;

  if (row.mailboxState !== undefined) place.mailboxState = row.mailboxState;

  if (row.folderId !== undefined) place.folderId = row.folderId;

  return place;
}

/** Where an open conversation is. */
export function placeOfPage(page: ConversationPage) {
  return {
    mailboxState: page.mailboxState,
    folderId: page.folderId,
    hasIncoming: page.hasIncoming,
    hasOutgoing: page.hasOutgoing,
  };
}

/** Where a conversation at `before` is after `update`, as the server files it. */
export function placeAfter(
  before: Place,
  update: ConversationUpdate,
  undo: boolean
) {
  const state = update.mailboxState ?? (update.folderId ? "active" : undefined);

  const intoInbox =
    update.folderId !== undefined &&
    (state === undefined || state === "active");

  // Filing in the Inbox, or Spam, takes received mail only.
  if ((intoInbox || state === "spam") && before.hasIncoming === false) {
    return before;
  }

  return {
    ...before,
    mailboxState: state ?? before.mailboxState,
    folderId:
      !undo && state && state !== "active"
        ? before.folderId
        : update.folderId === undefined
          ? before.folderId
          : update.folderId,
  };
}

/** The folder id a place is listed in; undefined when unknown, null when gone. */
export function placeFolder(place: Place) {
  if (place.gone) return null;

  if (place.mailboxState === undefined) return undefined;

  const filed: Parameters<typeof conversationFolder>[0] = {
    mailboxState: place.mailboxState,
    folderId: place.folderId ?? null,
  };

  if (place.hasIncoming !== undefined) filed.hasIncoming = place.hasIncoming;

  return conversationFolder(filed);
}

/** Newest first, as lists are ordered (`timeline_at desc, latest_email_id desc`). */
export function newerThan(
  left: ConversationSummary,
  right: ConversationSummary
) {
  return (
    left.timelineAt > right.timelineAt ||
    (left.timelineAt === right.timelineAt && left.id > right.id)
  );
}

function movedRow(row: ConversationSummary, after: Place) {
  if (row.draftId !== null) return row;
  const mailboxState = after.mailboxState ?? row.mailboxState;
  const folderId = after.folderId === undefined ? row.folderId : after.folderId;

  if (mailboxState === row.mailboxState && folderId === row.folderId) {
    return row;
  }

  const moved: Types.Mutable<ConversationSummary> = { ...row };

  if (mailboxState !== undefined) moved.mailboxState = mailboxState;

  if (folderId !== undefined) moved.folderId = folderId;

  return moved;
}

/**
 * `conversations` (one page) with `row` in its place. Each page is patched
 * on its own, so a row goes into the page whose last row it is newer than,
 * unless it is newer than the page's first (an earlier page takes it), or
 * at the end of a last page.
 */
function withRow(
  page: ConversationListPage,
  index: number,
  row: ConversationSummary
) {
  const rows = page.conversations;
  const at = rows.findIndex((item) => newerThan(row, item));

  if (at === -1) {
    return page.nextCursor === null && (index === 0 || rows.length > 0)
      ? [...rows, row]
      : rows;
  }

  if (at === 0 && index > 0) return rows;

  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

/** One page of a folder's list after `moves`: rows out of the folder they left, into the one they went to. */
export function moveInPage(
  page: ConversationListPage,
  list: {
    readonly folder: string;
    readonly search: string;
    readonly unreadOnly: boolean;
  },
  index: number,
  moves: readonly Moved[]
) {
  if (list.folder === DRAFTS_FOLDER_ID) return page;
  const folder = folderKind(list.folder);
  const byId = new Map(moves.map((move) => [move.conversationId, move]));
  const seen = new Set<string>();

  let conversations: readonly ConversationSummary[] =
    page.conversations.flatMap((row) => {
      const move = byId.get(row.conversationId);

      if (!move) return [row];
      seen.add(row.conversationId);

      if (lists(folder, move.after) === false) return [];

      // Inbox and Sent can keep a row across a move.
      return [movedRow(row, move.after)];
    });

  for (const move of moves) {
    if (
      !seen.has(move.conversationId) &&
      move.row &&
      !list.search &&
      lists(folder, move.after) === true &&
      lists(folder, move.before) !== true &&
      (!list.unreadOnly || move.row.isUnread) &&
      !conversations.some((row) => row.conversationId === move.conversationId)
    ) {
      conversations = withRow({ ...page, conversations }, index, {
        ...movedRow(move.row, move.after),
        searchMatch: null,
      });
    }
  }

  return conversations === page.conversations
    ? page
    : { ...page, conversations };
}

/** Each folder's counts after `moves`. */
export function moveInFolders(
  folders: readonly MailFolder[],
  moves: readonly Moved[]
) {
  return folders.map((folder) => {
    let total = 0;
    let unread = 0;

    for (const move of moves) {
      const was = lists(folder, move.before);
      const will = lists(folder, move.after);

      if (was === undefined || will === undefined || was === will) continue;
      const sign = will ? 1 : -1;
      total += sign;
      unread += sign * move.unread;
    }

    return total || unread
      ? {
          ...folder,
          totalCount: Math.max(0, folder.totalCount + total),
          unreadCount: Math.max(0, folder.unreadCount + unread),
        }
      : folder;
  });
}

/** The Inbox's unread change, for the mailbox's own count. */
export function inboxUnreadDelta(moves: readonly Moved[]) {
  const inbox = folderKind("inbox");
  let unread = 0;

  for (const move of moves) {
    const was = lists(inbox, move.before);
    const will = lists(inbox, move.after);

    if (was === undefined || will === undefined || was === will) continue;
    unread += (will ? 1 : -1) * move.unread;
  }

  return unread;
}

export function withMailboxUnread(
  mailboxes: readonly Mailbox[],
  mailboxId: string,
  delta: number
) {
  if (!delta) return mailboxes;

  return mailboxes.map((mailbox) =>
    mailbox.id === mailboxId
      ? { ...mailbox, unreadCount: Math.max(0, mailbox.unreadCount + delta) }
      : mailbox
  );
}

/** An open conversation's filing after a move. */
export function moveInConversation(
  page: ConversationPage,
  move: Moved | undefined
) {
  if (!move || move.after.gone) return page;
  const mailboxState = move.after.mailboxState ?? page.mailboxState;

  const folderId =
    move.after.folderId === undefined ? page.folderId : move.after.folderId;

  return mailboxState === page.mailboxState && folderId === page.folderId
    ? page
    : { ...page, mailboxState, folderId };
}

/** A conversation's read change: the unread count it adds (negative when read) and where it is. */
export const ReadChange = Schema.Struct({
  conversationId: Schema.String,
  /** One message, or the whole conversation's received mail. */
  messageId: Schema.NullOr(Schema.String),
  isRead: Schema.Boolean,
  delta: Schema.Number,
  place: Place,
  row: Schema.NullOr(ConversationSummary),
});

export type ReadChange = typeof ReadChange.Type;

export type Reader = { readonly userId: string; readonly name: string };

/** An open conversation's messages after a read change: their read state, who read them, the count. */
export function readInConversation(
  page: ConversationPage,
  change: ReadChange,
  reader: Reader,
  now: string
) {
  const allIncoming = change.messageId === null && change.isRead;
  let target: string | null = change.messageId;

  if (change.messageId === null && !change.isRead) {
    target =
      page.messages.findLast((message) => message.direction === "incoming")
        ?.id ?? null;
  }

  const messages = page.messages.map((message) => {
    if (!(
      (allIncoming && message.direction === "incoming") ||
      message.id === target
    )) {
      return message;
    }

    const viewers = message.viewedBy.filter(
      (viewer) => viewer.userId !== reader.userId
    );

    return {
      ...message,
      isRead: change.isRead,
      viewedBy: change.isRead
        ? [...viewers, { ...reader, readAt: now }]
        : viewers,
    };
  });

  return {
    ...page,
    unreadCount: Math.max(0, page.unreadCount + change.delta),
    messages,
  };
}

/** One page of a list after a read change: the row's unread count; an Unread list loses a read row. */
export function readInPage(
  page: ConversationListPage,
  list: {
    readonly folder: string;
    readonly search: string;
    readonly unreadOnly: boolean;
  },
  index: number,
  changes: readonly ReadChange[]
) {
  let conversations: readonly ConversationSummary[] = page.conversations;

  for (const change of changes) {
    if (!change.delta) continue;

    const listed = conversations.find(
      (row) => row.conversationId === change.conversationId
    );

    if (!listed) {
      if (
        list.unreadOnly &&
        change.delta > 0 &&
        change.row &&
        !list.search &&
        lists(folderKind(list.folder), change.place) === true
      ) {
        conversations = withRow({ ...page, conversations }, index, {
          ...change.row,
          searchMatch: null,
          unreadCount: Math.max(1, change.row.unreadCount + change.delta),
          isUnread: true,
        });
      }

      continue;
    }

    const unreadCount = Math.max(0, listed.unreadCount + change.delta);
    conversations =
      list.unreadOnly && !unreadCount
        ? conversations.filter(
            (row) => row.conversationId !== change.conversationId
          )
        : conversations.map((row) =>
            row.conversationId === change.conversationId
              ? { ...row, unreadCount, isUnread: unreadCount > 0 }
              : row
          );
  }

  return conversations === page.conversations
    ? page
    : { ...page, conversations };
}

/** Folder counts after read changes: each folder that lists the conversation. */
export function readInFolders(
  folders: readonly MailFolder[],
  changes: readonly ReadChange[]
) {
  return folders.map((folder) => {
    let delta = 0;

    for (const change of changes) {
      if (lists(folder, change.place) === true) delta += change.delta;
    }

    return delta
      ? { ...folder, unreadCount: Math.max(0, folder.unreadCount + delta) }
      : folder;
  });
}

export function readInboxDelta(changes: readonly ReadChange[]) {
  const inbox = folderKind("inbox");

  let delta = 0;

  for (const change of changes) {
    if (lists(inbox, change.place) === true) delta += change.delta;
  }

  return delta;
}

/** A whole folder emptied for good: its list empties, its counts go to zero. */
export function emptiedPage(page: ConversationListPage) {
  return { ...page, conversations: [], nextCursor: null };
}
