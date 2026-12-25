/**
 * Changes to conversations and their Undo: archive, move, report, delete for
 * good, mark read. A change shows at once (`optimistic` patches from
 * cache.ts), the person hears it in a notice with Undo, and the answer
 * corrects the rest.
 *
 * `MailChanges` is hosted on the mail screen, so the changes it issues and
 * their Undo outlive the reader, the list and the folder they started from.
 * The list (a selection), the screen (the reader's bar), sender safety and
 * folder cleanup send it what to do; `MailNotices` shows what it says.
 */
import { Icon } from "@open-workspace/core/ui";
import { Clock, Effect, Schedule, Schema, Stream } from "effect";
import type { Types } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { X } from "lucide";

import {
  BulkConversationAction,
  ConversationUpdate,
} from "../../shared/api/groups/conversations.ts";
import {
  ConversationPlace,
  ConversationSummary,
} from "../../shared/api/mail-schemas.ts";
import type {
  ConversationListPage,
  ConversationPage,
} from "../../shared/api/mail-schemas.ts";
import { conversationFolder } from "../../shared/folder-order.ts";
import {
  GetConversation,
  GetFolders,
  isTransient,
  ListConversations,
  ListMailboxes,
  MailClient,
  MailError,
  toMailError,
} from "./api.ts";
import type { ListArgs } from "./api.ts";
import {
  folderKind,
  inboxUnreadDelta,
  lists,
  Moved,
  moveInConversation,
  moveInFolders,
  moveInPage,
  placeAfter,
  placeInFolder,
  placeOfPage,
  placeOfRow,
  ReadChange,
  readInboxDelta,
  readInConversation,
  readInFolders,
  readInPage,
  withMailboxUnread,
} from "./cache.ts";
import type { Place } from "./cache.ts";
import { listPlace, NavigateMail, placeIn } from "./location.ts";
import type { Resolved } from "./location.ts";
import { keptSearch, locationOf, mailPlace, parseMailRoute } from "./routes.ts";

/* ------------------------------------------------------------------ */
/* What can be done to conversations                                   */
/* ------------------------------------------------------------------ */

/** Acts on conversations: the reader's bar (the open one) and the selection's toolbar. */
export const ConversationAct = Schema.Literals([
  "archive",
  "restore",
  "trash",
  "notSpam",
  "report",
  "deleteForever",
  "markRead",
  "markUnread",
]);

export type ConversationAct = typeof ConversationAct.Type;

/** Which actions conversations in a folder offer, the same for the reader's bar and a selection's toolbar. */
export function conversationActionsIn(folder: string) {
  const kind = ["inbox", "sent", "archive", "spam", "trash"].includes(folder)
    ? folder
    : "custom";

  const inInbox = kind === "inbox" || kind === "custom";

  return {
    archive: inInbox || kind === "sent",
    restore: kind === "archive" || kind === "trash",
    notSpam: kind === "spam",
    trash: kind !== "trash",
    deleteForever: kind === "trash",
    report: inInbox || kind === "archive",
  };
}

/** Where a listed conversation is filed: a system folder's id or one of the person's. */
export const filedIn = (row: ConversationSummary) =>
  conversationFolder({
    mailboxState: row.mailboxState ?? "active",
    folderId: row.folderId ?? null,
    hasIncoming: row.hasIncoming,
  });

/**
 * Whether Archive (`archive`) or Restore (`restore`) applies to a row where
 * it is filed: Sent lists active and archived threads together.
 */
export const takes = (row: ConversationSummary, what: "archive" | "restore") =>
  row.draftId === null && conversationActionsIn(filedIn(row))[what];

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

const Reader = Schema.Struct({ userId: Schema.String, name: Schema.String });

type Reader = typeof Reader.Type;

const ChangeResult = Schema.Struct({
  updatedCount: Schema.Number,
  undoId: Schema.NullOr(Schema.String),
  places: Schema.Array(ConversationPlace),
  /** When the server answered (epoch ms). */
  at: Schema.Number,
});

/** What the cache shows of a change at once: the moves and the read changes. */
const patchesFor = (args: {
  readonly mailboxId: string;
  readonly moves: readonly Moved[];
  readonly reads: readonly ReadChange[];
  readonly reader: Reader;
  readonly now: string;
}) => {
  const byConversation = new Map(
    args.moves.map((move) => [move.conversationId, move])
  );

  const readsByConversation = new Map(
    args.reads.map((read) => [read.conversationId, read])
  );

  return [
    ListConversations.patchAll((page, list, index) =>
      list.mailboxId === args.mailboxId
        ? readInPage(
            moveInPage(page, list, index, args.moves),
            list,
            index,
            args.reads
          )
        : page
    ),
    GetFolders.patch({ mailboxId: args.mailboxId }, (value) => ({
      ...value,
      folders: readInFolders(
        moveInFolders(value.folders, args.moves),
        args.reads
      ),
    })),
    ListMailboxes.patch({}, (mailboxes) =>
      withMailboxUnread(
        mailboxes,
        args.mailboxId,
        inboxUnreadDelta(args.moves) + readInboxDelta(args.reads)
      )
    ),
    GetConversation.patchAll((page, conversation) => {
      if (conversation.mailboxId !== args.mailboxId) return page;
      const read = readsByConversation.get(conversation.conversationId);

      const moved = moveInConversation(
        page,
        byConversation.get(conversation.conversationId)
      );

      return read
        ? readInConversation(moved, read, args.reader, args.now)
        : moved;
    }),
  ];
};

/** What every change shows at once: its moves and read changes. */
const ChangeArgs = {
  mailboxId: Schema.String,
  moves: Schema.Array(Moved),
  reads: Schema.Array(ReadChange),
  reader: Reader,
  now: Schema.String,
};

/**
 * PATCH /conversations/bulk: move, file in or out of Spam, delete for good,
 * mark read. The lists, counts and open conversation show it at once; the
 * patch holds until the refetch it implies ends, and goes on failure
 * (`madeSince` covers a refetch that failed).
 */
export class ChangeConversations extends Command.Service<ChangeConversations>()(
  "mail/ChangeConversations",
  {
    args: { ...ChangeArgs, action: BulkConversationAction },
    success: ChangeResult,
    error: MailError,
    optimistic: (args) => patchesFor(args),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, action }) =>
        client.conversations
          .bulk({ query: { mailboxId }, payload: action })
          .pipe(
            Effect.mapError(toMailError),
            Effect.zipWith(Clock.currentTimeMillis, (result, at) => ({
              updatedCount: result.updatedCount,
              undoId: result.undoId ?? null,
              places: result.places,
              at,
            }))
          );
    })
  );
}

/** POST /conversations/undo-spam: puts back a spam verdict, what it moved and who it trusted. */
export class UndoSpam extends Command.Service<UndoSpam>()("mail/UndoSpam", {
  args: { ...ChangeArgs, undoId: Schema.String },
  success: Schema.Struct({ at: Schema.Number }),
  error: MailError,
  optimistic: (args) => patchesFor(args),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, undoId }) =>
        client.conversations
          .undoSpam({ query: { mailboxId }, payload: { undoId } })
          .pipe(
            Effect.mapError(toMailError),
            Effect.andThen(Clock.currentTimeMillis),
            Effect.map((at) => ({ at }))
          );
    })
  );
}

/** PATCH /messages/:id/read: opening a message reads it. */
export class SetMessageRead extends Command.Service<SetMessageRead>()(
  "mail/SetMessageRead",
  {
    args: { ...ChangeArgs, messageId: Schema.String, isRead: Schema.Boolean },
    error: MailError,
    optimistic: (args) => patchesFor(args),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, messageId, isRead }) =>
        client.conversations
          .setMessageRead({
            params: { id: messageId },
            query: { mailboxId },
            payload: { isRead },
          })
          .pipe(
            Effect.mapError(toMailError),
            // The server's own failure is asked once more, a moment later.
            Effect.retry({
              times: 1,
              schedule: Schedule.spaced("2 seconds"),
              while: (error) => isTransient(error.code),
            })
          );
    })
  );
}

/** The Layers MailChanges' Commands need, over the mail data Layer. */
export const MailChangesLayer = [
  ChangeConversations.layer,
  UndoSpam.layer,
  NavigateMail.layer,
] as const;

/* ------------------------------------------------------------------ */
/* Planning a change                                                   */
/* ------------------------------------------------------------------ */

/** A conversation a change closed, and the list it went back to. */
export const ClosedConversation = Schema.Struct({
  mailboxId: Schema.String,
  folder: Schema.String,
  conversationId: Schema.String,
  search: Schema.Struct({
    q: Schema.optional(Schema.String),
    compose: Schema.optional(Schema.String),
  }),
});

export type ClosedConversation = typeof ClosedConversation.Type;

/** A change as MailChanges runs it: the request, what it shows at once, and what its notice says. */
const ChangeRequest = {
  mailboxId: Schema.String,
  action: BulkConversationAction,
  moves: Schema.Array(Moved),
  reads: Schema.Array(ReadChange),
  /** The rows that leave their list, for Undo to put back. */
  rows: Schema.Array(ConversationSummary),
  requested: Schema.Number,
  done: Schema.String,
  unchanged: Schema.String,
  undoable: Schema.Boolean,
  openId: Schema.NullOr(Schema.String),
  closed: Schema.NullOr(ClosedConversation),
};

type ChangeRequest = Schema.Struct.Type<typeof ChangeRequest>;

const updates: Partial<Record<ConversationAct, ConversationUpdate>> = {
  archive: { mailboxState: "archive" },
  restore: { mailboxState: "active" },
  notSpam: { mailboxState: "active" },
  trash: { mailboxState: "trash" },
  report: { mailboxState: "spam" },
};

/** What a bulk action says it did, counting conversations: "2 conversations archived". */
const bulkVerbs: Partial<Record<ConversationAct, string>> = {
  archive: "archived",
  restore: "restored",
  trash: "moved to Trash",
  deleteForever: "deleted permanently",
  markRead: "marked as read",
  markUnread: "marked as unread",
  report: "reported as spam",
  notSpam: "marked as not spam",
};

const texts: Record<
  ConversationAct,
  { done: (count: number) => string; unchanged: string }
> = {
  archive: {
    done: (n) =>
      n === 1 ? "Conversation archived" : `${n} conversations archived`,
    unchanged: "Conversation was not changed because its folder changed.",
  },
  restore: {
    done: (n) =>
      n === 1 ? "Conversation restored" : `${n} conversations restored`,
    unchanged: "Conversation was not changed because its folder changed.",
  },
  trash: {
    done: (n) =>
      n === 1
        ? "Conversation moved to Trash"
        : `${n} conversations moved to Trash`,
    unchanged: "Conversation was not changed because its folder changed.",
  },
  report: {
    done: () => "Reported as spam",
    unchanged: "There was no mail to report here any more",
  },
  notSpam: {
    done: () => "Moved to Inbox. Its senders' mail won't be treated as spam.",
    unchanged: "It isn't in Spam any more",
  },
  deleteForever: {
    done: (n) =>
      n === 1
        ? "Conversation deleted permanently"
        : `${n} conversations deleted permanently`,
    unchanged: "Conversation was not deleted because its folder changed.",
  },
  markRead: {
    done: () => "",
    unchanged: "Conversation no longer contains incoming messages.",
  },
  markUnread: {
    done: () => "",
    unchanged: "Conversation no longer contains incoming messages.",
  },
};

const conversationsText = (count: number) =>
  `${count} ${count === 1 ? "conversation" : "conversations"}`;

function doneText(what: ConversationAct, count: number, bulk: boolean) {
  const verb = bulk ? bulkVerbs[what] : undefined;

  return verb ? `${conversationsText(count)} ${verb}` : texts[what].done(count);
}

/** Mail filed in a folder stays in the Inbox, so it isn't called moved. */
const moveText = (move: {
  readonly folderId: string | null;
  readonly name: string;
}) => (move.folderId === null ? "Moved to Inbox" : `Filed in ${move.name}`);

/**
 * A change to conversations of the screen `r`, worked out from what the
 * list and the open conversation show: the request for MailChanges, and,
 * when the open conversation leaves the list it was opened from, where the
 * screen goes and which row takes focus. `null` when there is nothing to do.
 */
export function planChange(input: {
  readonly r: Resolved;
  readonly rows: readonly ConversationSummary[];
  /** The open conversation's first page, once it loaded. */
  readonly head: ConversationPage | null;
  readonly conversationIds: readonly string[];
  readonly what: ConversationAct;
  readonly sourceFolder: string;
  readonly move: {
    readonly folderId: string | null;
    readonly name: string;
  } | null;
  /** Selected rows: the notice counts conversations. */
  readonly bulk?: boolean;
}) {
  const { r, what } = input;

  if (r.mailboxId === null || input.conversationIds.length === 0) return null;
  const ids = [...new Set(input.conversationIds)];

  /** Where a conversation is, from its open page or its row, else from the folder. */
  const placeOf = (conversationId: string) => {
    const row =
      input.rows.find((item) => item.conversationId === conversationId) ?? null;

    const head = r.conversationId === conversationId ? input.head : null;

    if (head) {
      return {
        place: placeOfPage(head),
        row,
        unread: row?.unreadCount ?? head.unreadCount,
      };
    }

    return {
      place: placeInFolder(input.sourceFolder, row ? placeOfRow(row) : {}),
      row,
      unread: row?.unreadCount ?? 0,
    };
  };

  const update: ConversationUpdate | undefined = input.move
    ? { mailboxState: "active", folderId: input.move.folderId }
    : updates[what];

  let action: BulkConversationAction;
  let moves: Moved[] = [];
  let reads: ReadChange[] = [];
  const rows: ConversationSummary[] = [];

  if (what === "markRead" || what === "markUnread") {
    const isRead = what === "markRead";
    action = { type: "read", conversationIds: ids, isRead };
    reads = ids.map((id) => {
      const { place, row, unread } = placeOf(id);

      const delta = isRead
        ? -unread
        : unread === 0 && place.hasIncoming !== false
          ? 1
          : 0;

      return { conversationId: id, messageId: null, isRead, delta, place, row };
    });
  } else if (what === "deleteForever") {
    action = { type: "delete_permanently", conversationIds: ids };
    moves = ids.map((id) => {
      const { place, row, unread } = placeOf(id);

      return {
        conversationId: id,
        before: place,
        after: { ...place, gone: true },
        unread,
        row,
      };
    });
  } else {
    // Every other act files the conversation somewhere, so it has an update.
    if (!update) return null;

    action = {
      type: "update",
      conversationIds: ids,
      sourceFolderId: input.sourceFolder,
      update,
      undo: false,
      offerUndo: true,
    };
    moves = ids.map((id) => {
      const { place, row, unread } = placeOf(id);

      if (row) rows.push(row);

      return {
        conversationId: id,
        before: place,
        after: placeAfter(place, update, false),
        unread,
        row,
      };
    });
  }

  // The open conversation closes at once when it leaves the list it was opened from.
  const openId = r.conversationId;
  const listFolder = folderKind(r.folder);

  const closes =
    openId !== null &&
    (what === "markUnread"
      ? ids.includes(openId)
      : moves.some(
          (move) =>
            move.conversationId === openId &&
            lists(listFolder, move.after) !== true
        ));

  const closed =
    closes && r.mailbox
      ? {
          mailboxId: r.mailbox.id,
          folder: r.folder,
          conversationId: openId,
          search: keptSearch(r.location.search),
        }
      : null;

  // Focus goes to the row that takes its place.
  const around = closed ? placeIn(input.rows, closed.conversationId) : null;

  const request: ChangeRequest = {
    mailboxId: r.mailboxId,
    action,
    moves,
    reads,
    rows,
    requested: ids.length,
    done: input.move
      ? moveText(input.move)
      : doneText(what, ids.length, input.bulk === true),
    unchanged: texts[what].unchanged,
    undoable:
      what !== "markRead" && what !== "markUnread" && what !== "deleteForever",
    openId,
    closed,
  };

  return {
    request,
    /** Where the screen goes when the open conversation closes. */
    close: closed
      ? {
          to: listPlace(closed.mailboxId, r),
          replace: what !== "markUnread",
          focus:
            what === "markUnread"
              ? null
              : (around?.next ?? around?.previous ?? null),
        }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* Undo                                                                */
/* ------------------------------------------------------------------ */

const UndoGroup = Schema.Struct({
  sourceFolderId: Schema.String,
  update: ConversationUpdate,
  conversationIds: Schema.Array(Schema.String),
});

/** What Undo puts back, once the answer says where everything went. */
const Undo = Schema.Struct({
  mailboxId: Schema.String,
  undoId: Schema.NullOr(Schema.String),
  groups: Schema.Array(UndoGroup),
  rows: Schema.Array(ConversationSummary),
});

type Undo = typeof Undo.Type;

const Tone = Schema.Literals(["ok", "warn", "error"]);

const Notice = Schema.Struct({
  seq: Schema.Number,
  text: Schema.String,
  tone: Tone,
  undo: Schema.NullOr(Undo),
  /** The change is still on its way; Undo waits for its answer. */
  pending: Schema.Boolean,
});

type Notice = typeof Notice.Type;

/** At most this many notices show at once; the oldest goes first. */
const NOTICE_LIMIT = 3;

/** The notices with `notice` in its place (by `seq`), or added as the newest. */
const withNotice = (list: readonly Notice[], notice: Notice) =>
  list.some((item) => item.seq === notice.seq)
    ? list.map((item) => (item.seq === notice.seq ? notice : item))
    : [...list, notice].slice(-NOTICE_LIMIT);

const withoutNotice = (list: readonly Notice[], seq: number) =>
  list.filter((item) => item.seq !== seq);

/** What Undo puts back after a change, from its answer: where each conversation was. */
function undoOf(request: ChangeRequest, result: typeof ChangeResult.Type) {
  const groups = new Map<
    string,
    {
      sourceFolderId: string;
      update: ConversationUpdate;
      conversationIds: string[];
    }
  >();

  for (const place of result.places) {
    if ((!place.left && !result.undoId) || !place.folder || !place.previous) {
      continue;
    }

    const key = `${place.folder}\0${JSON.stringify(place.previous)}`;

    const group = groups.get(key) ?? {
      sourceFolderId: place.folder,
      update: place.previous,
      conversationIds: [],
    };

    group.conversationIds.push(place.conversationId);
    groups.set(key, group);
  }

  if (!request.undoable || (groups.size === 0 && !result.undoId)) return null;

  const undo: Undo = {
    mailboxId: request.mailboxId,
    undoId: result.undoId,
    groups: [...groups.values()],
    rows: request.rows,
  };

  return undo;
}

/* ------------------------------------------------------------------ */
/* The provider                                                        */
/* ------------------------------------------------------------------ */

/** Moves the server made, and when it said so. */
const MadeMoves = Schema.Struct({
  at: Schema.Number,
  moves: Schema.Array(Moved),
});

/** The last changes made are enough: a list that can't refresh says so. */
const MADE_LIMIT = 50;

const withMade = (
  list: readonly (typeof MadeMoves.Type)[],
  made: typeof MadeMoves.Type
) => (made.moves.length ? [...list, made].slice(-MADE_LIMIT) : list);

/**
 * A list's pages as last read (at `read`), with the moves made since: its
 * refresh failed, and they would seem undone.
 */
export function madeSince(
  made: readonly (typeof MadeMoves.Type)[],
  read: number,
  pages: readonly ConversationListPage[],
  list: ListArgs
) {
  let shown = pages;

  for (const { at, moves } of made) {
    if (at < read) continue;

    shown = shown.map((page, index) => moveInPage(page, list, index, moves));
  }

  return shown;
}

export const MailChangesProps = Schema.Struct({
  /** The screen's URL: a change that left the open conversation where it was opens it again here. */
  path: Schema.String,
  search: Schema.String,
  /** The time to the minute (epoch ms): what changes stamp. */
  now: Schema.Number,
  userId: Schema.String,
  userName: Schema.String,
});

export const MailChangesMessage = UiSchema.TaggedEnum({
  /** A change worked out with `planChange`. */
  RequestedChange: ChangeRequest,
  /** A sentence from elsewhere in mail; Undo when `undo` is set (a spam verdict). */
  PostedNotice: {
    text: Schema.String,
    tone: Tone,
    undo: Schema.NullOr(
      Schema.Struct({ mailboxId: Schema.String, undoId: Schema.String })
    ),
  },
  ClickedUndo: { seq: Schema.Number },
  ClickedDismissNotice: { seq: Schema.Number },
  ExpiredNotice: { seq: Schema.Number },
  SucceededChange: {
    seq: Schema.Number,
    request: Schema.Struct(ChangeRequest),
    result: ChangeResult,
  },
  FailedChange: {
    seq: Schema.Number,
    message: Schema.String,
    conversationIds: Schema.Array(Schema.String),
    /** The conversation the change closed, to open again: it never left. */
    closed: Schema.NullOr(ClosedConversation),
  },
  SucceededUndo: MadeMoves.fields,
  FailedUndo: { message: Schema.String },
});

/** Puts conversations back where `undo` says they were, as a change of its own. */
function undoCommands(undo: Undo, reader: Reader, now: string) {
  const rows = new Map(undo.rows.map((row) => [row.conversationId, row]));

  const movesOf = (group: (typeof undo.groups)[number]) =>
    group.conversationIds.map((id) => {
      const row = rows.get(id) ?? null;
      const known: Types.Mutable<Place> = {};

      if (row) {
        known.hasIncoming = row.hasIncoming;

        if (row.hasOutgoing !== undefined) known.hasOutgoing = row.hasOutgoing;
      }

      const before = placeInFolder(group.sourceFolderId, known);

      return {
        conversationId: id,
        before,
        after: placeAfter(before, group.update, true),
        unread: row?.unreadCount ?? 0,
        row,
      };
    });

  const matchUndo = (moves: readonly Moved[]) =>
    Command.match({
      onSuccess: ({ at }: { readonly at: number }) =>
        MailChangesMessage.SucceededUndo({ at, moves }),
      onFailure: (error: MailError) =>
        MailChangesMessage.FailedUndo({ message: error.message }),
    });

  if (undo.undoId) {
    const moves = undo.groups.flatMap(movesOf);

    return [
      UndoSpam.make({
        mailboxId: undo.mailboxId,
        undoId: undo.undoId,
        moves,
        reads: [],
        reader,
        now,
      }).pipe(matchUndo(moves)),
    ];
  }

  return undo.groups.map((group) => {
    const moves = movesOf(group);

    return ChangeConversations.make({
      mailboxId: undo.mailboxId,
      action: {
        type: "update",
        conversationIds: group.conversationIds,
        sourceFolderId: group.sourceFolderId,
        update: group.update,
        undo: true,
        offerUndo: false,
      },
      moves,
      reads: [],
      reader,
      now,
    }).pipe(matchUndo(moves));
  });
}

const readerOf = (props: typeof MailChangesProps.Type) => ({
  userId: props.userId,
  name: props.userName,
});

const stampOf = (props: typeof MailChangesProps.Type) =>
  new Date(props.now).toISOString();

/** Where the screen goes after a change answered, if anywhere: the open conversation back, or the thread it rejoined. */
function followUp(
  props: typeof MailChangesProps.Type,
  request: ChangeRequest,
  result: typeof ChangeResult.Type | null
) {
  const here = locationOf(parseMailRoute(props.path, props.search));
  const { closed } = request;

  // The open conversation didn't leave after all (or the change failed): it
  // opens again, if its list is still what shows.
  const stayed =
    closed !== null &&
    (result === null ||
      result.places.some(
        (place) => place.from === request.openId && !place.left
      ));

  if (stayed) {
    return here.conversationId === null &&
      here.mailboxId === closed.mailboxId &&
      here.folder === closed.folder
      ? mailPlace(
          closed.mailboxId,
          closed.folder,
          closed.conversationId,
          closed.search
        )
      : null;
  }

  // Mail that rejoined its thread (Not spam): that thread opens in its place.
  const rejoined = request.openId
    ? result?.places.find(
        (place) =>
          place.from === request.openId &&
          place.conversationId !== place.from &&
          place.folder
      )
    : undefined;

  return rejoined?.folder &&
    here.conversationId === null &&
    here.mailboxId === request.mailboxId
    ? mailPlace(
        request.mailboxId,
        rejoined.folder,
        rejoined.conversationId,
        keptSearch(here.search)
      )
    : null;
}

export const MailChanges = Html.component({
  name: "MailChanges",
  props: MailChangesProps,
  model: Schema.Struct({
    /** Each change's or action's notice, oldest first: an earlier one keeps its Undo. */
    notices: Schema.Array(Notice),
    seq: Schema.Number,
    /** The change whose Undo was clicked before its answer came. */
    undoEarly: Schema.NullOr(Schema.Number),
    /** The moves made, oldest first, for a list whose refresh fails (`madeSince`). */
    made: Schema.Array(MadeMoves),
    /** The conversations of the last change, when it failed: the selection it was made on comes back. */
    failed: Schema.Array(Schema.String),
  }),
  message: MailChangesMessage,
  shares: {
    value: ({ model }) => ({
      notices: model.notices,
      made: model.made,
      failed: model.failed,
    }),
    receives: [
      "RequestedChange",
      "PostedNotice",
      "ClickedUndo",
      "ClickedDismissNotice",
    ],
  },
  // Back and forward bring back no notices: their changes are long done.
  restore: (model) => ({ ...model, notices: [], failed: [] }),
}).make({
  init: () => ({ notices: [], seq: 0, undoEarly: null, made: [], failed: [] }),
  update: {
    RequestedChange: ($, request) => {
      const seq = $.model.seq + 1;

      return $.evolve({
        seq,
        failed: [],
        notices: (list) =>
          request.done
            ? withNotice(list, {
                seq,
                text: request.done,
                tone: "ok",
                undo: null,
                pending: request.undoable,
              })
            : list,
      }).run(
        ChangeConversations.make({
          mailboxId: request.mailboxId,
          action: request.action,
          moves: request.moves,
          reads: request.reads,
          reader: readerOf($.props),
          now: stampOf($.props),
        }).pipe(
          Command.match({
            onSuccess: (result) =>
              MailChangesMessage.SucceededChange({ seq, request, result }),
            onFailure: (error) =>
              MailChangesMessage.FailedChange({
                seq,
                message: error.message,
                conversationIds: request.action.conversationIds,
                closed: request.closed,
              }),
          })
        )
      );
    },
    PostedNotice: ($, { text, tone, undo }) => {
      const seq = $.model.seq + 1;

      return $.evolve({
        seq,
        notices: (list) =>
          withNotice(list, {
            seq,
            text,
            tone,
            undo: undo && { ...undo, groups: [], rows: [] },
            pending: false,
          }),
      });
    },
    SucceededChange: ($, { seq, request, result }) => {
      const to = followUp($.props, request, result);

      const go = to
        ? [NavigateMail.make({ to, replace: true })]
        : ([] as const);

      const made = withMade($.model.made, {
        at: result.at,
        moves: request.moves.filter((move) =>
          result.places.some(
            (place) => place.from === move.conversationId && place.left
          )
        ),
      });

      if ($.model.undoEarly === seq) {
        const undo = undoOf(request, result);

        return undo && result.updatedCount > 0
          ? $.evolve({
              made,
              notices: (list) => withoutNotice(list, seq),
              undoEarly: null,
            }).run(
              ...undoCommands(undo, readerOf($.props), stampOf($.props)),
              ...go
            )
          : $.evolve({ made, undoEarly: null }).run(...go);
      }

      const notice = $.model.notices.find((item) => item.seq === seq);

      if (!notice) return $.evolve({ made }).run(...go);

      if (result.updatedCount === 0) {
        return $.evolve({
          notices: (list) =>
            withNotice(list, {
              ...notice,
              text: request.unchanged,
              tone: "warn",
              undo: null,
              pending: false,
            }),
        }).run(...go);
      }

      const partly = result.updatedCount < request.requested;

      return $.evolve({
        made,
        notices: (list) =>
          withNotice(list, {
            ...notice,
            text: partly
              ? request.done.replace(
                  /^\d+ conversations?/u,
                  conversationsText(result.updatedCount)
                )
              : notice.text,
            tone: partly ? "warn" : "ok",
            undo: undoOf(request, result),
            pending: false,
          }),
      }).run(...go);
    },
    FailedChange: ($, { seq, message, conversationIds, closed }) => {
      const here = locationOf(parseMailRoute($.props.path, $.props.search));

      const step = $.evolve({
        undoEarly: null,
        failed: conversationIds,
        notices: (list) =>
          withNotice(list, {
            seq,
            text: message,
            tone: "error",
            undo: null,
            pending: false,
          }),
      });

      // It never left: the conversation it closed opens again, if its list still shows.
      return closed &&
        here.conversationId === null &&
        here.mailboxId === closed.mailboxId &&
        here.folder === closed.folder
        ? step.run(
            NavigateMail.make({
              to: mailPlace(
                closed.mailboxId,
                closed.folder,
                closed.conversationId,
                closed.search
              ),
              replace: true,
            })
          )
        : step;
    },
    SucceededUndo: ($, made) =>
      $.evolve({ made: (list) => withMade(list, made) }),
    FailedUndo: ($, { message }) => {
      const seq = $.model.seq + 1;

      return $.evolve({
        seq,
        notices: (list) =>
          withNotice(list, {
            seq,
            text: message || "Could not undo that",
            tone: "error",
            undo: null,
            pending: false,
          }),
      });
    },
    ClickedUndo: ($, { seq }) => {
      const notice = $.model.notices.find((item) => item.seq === seq);

      // Offered at once: clicked before the answer, it runs when the answer comes.
      if (notice?.pending) {
        return $.evolve({
          notices: (list) => withoutNotice(list, seq),
          undoEarly: seq,
        });
      }

      // The notice goes, and with it any early Undo the change was waiting for.
      return notice?.undo
        ? $.evolve({
            notices: (list) => withoutNotice(list, seq),
            undoEarly: null,
          }).run(
            ...undoCommands(notice.undo, readerOf($.props), stampOf($.props))
          )
        : $.model;
    },
    ClickedDismissNotice: ($, { seq }) =>
      $.evolve({ notices: (list) => withoutNotice(list, seq) }),
    ExpiredNotice: ($, { seq }) =>
      $.model.notices.some((item) => item.seq === seq && !item.pending)
        ? $.evolve({ notices: (list) => withoutNotice(list, seq) })
        : $.model,
  },
  // A notice goes after a while; one with Undo, or that says what went wrong, stays longer.
  subscriptions: ({ model }) =>
    model.notices.flatMap((notice) =>
      notice.pending
        ? []
        : [
            Subscription.make(`notice-${notice.seq}`, notice.seq, (seq) =>
              Stream.fromEffect(
                Effect.as(
                  Effect.sleep(
                    notice.undo || notice.tone === "error"
                      ? "8 seconds"
                      : "5 seconds"
                  ),
                  MailChangesMessage.ExpiredNotice({ seq })
                )
              )
            ),
          ]
    ),
});

/* ------------------------------------------------------------------ */
/* The notices                                                         */
/* ------------------------------------------------------------------ */

const MailNoticesMessage = UiSchema.TaggedEnum({
  ClickedUndo: { seq: Schema.Number },
  ClickedDismissNotice: { seq: Schema.Number },
});

/** The stack of notices MailChanges keeps, each with Undo when it has one. */
export const MailNotices = Html.component({
  name: "MailNotices",
  model: Schema.Null,
  message: MailNoticesMessage,
  reads: { changes: MailChanges },
}).make({
  init: () => null,
  update: ($, message) => $.send(MailChanges, message),
  view: (h) => {
    const { notices } = h.reads.changes;

    return h.div
      .class("mx-notices")
      .attr("hidden", notices.length === 0 ? "" : undefined)
      .children(
        notices.map((notice) =>
          h.div
            .key(String(notice.seq))
            .class("mx-notice", `mx-notice-${notice.tone}`)
            .attrs({ role: notice.tone === "error" ? "alert" : "status" })
            .children(
              h.span(notice.text),
              (notice.undo !== null || notice.pending) &&
                h.button
                  .class("mx-notice-undo")
                  .attr("type", "button")
                  .on(
                    "click",
                    MailNoticesMessage.ClickedUndo({ seq: notice.seq })
                  )
                  .children("Undo"),
              h.button
                .class("mx-notice-x")
                .attrs({ type: "button", "aria-label": "Dismiss" })
                .on(
                  "click",
                  MailNoticesMessage.ClickedDismissNotice({ seq: notice.seq })
                )
                .children(Icon(h, X))
            )
        )
      );
  },
});
