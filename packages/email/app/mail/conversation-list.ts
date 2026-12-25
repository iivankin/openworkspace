import { ConfirmDialog, Icon, StepSearch } from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiHttpApi, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import type { Html as HtmlTypes } from "effect/ui/html";
import {
  Archive,
  ArchiveRestore,
  Check,
  Folder,
  FolderInput,
  Inbox,
  LoaderCircle,
  Mail,
  MailOpen,
  PenLine,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide";

import { MailApi } from "../../shared/api/mail-api.ts";
import type {
  ConversationListPage,
  ConversationSummary,
} from "../../shared/api/mail-schemas.ts";
import { DRAFTS_FOLDER_ID } from "../../shared/folder-order.ts";
import { AutoReplyBanner } from "../settings/auto-reply-banner.ts";
import { failureText } from "../settings/queries.ts";
import {
  GetConversation,
  GetFolders,
  isTransient,
  ListConversations,
  ListMailboxes,
  MailClient,
  MailDataLayer,
  MailTag,
} from "./api.ts";
import type { ListArgs, MailError } from "./api.ts";
import {
  ConversationAct,
  conversationActionsIn,
  filedIn,
  MailChanges,
  MailChangesMessage,
  madeSince,
  planChange,
  takes,
} from "./changes.ts";
import {
  dayGroup,
  emptyFolderHint,
  folderName,
  listTime,
  orderedFolders,
  tintOf,
} from "./format.ts";
import {
  headOfResult,
  listArgs,
  unreadOnly,
  listPlace,
  NavigateMail,
  resolve,
  rowsOfResult,
} from "./location.ts";
import type { Resolved } from "./location.ts";
import { FolderPills, MailboxSwitcher } from "./mailbox-switcher.ts";
import { FolderCleanup } from "./organize/folder-cleanup.ts";
import { Organize, OrganizeTab } from "./organize/organize.ts";
import { PrefetchConversations, prefetchItems } from "./prefetch.ts";
import { keptSearch, mailPlace } from "./routes.ts";
import { senderFace } from "./sender-face.ts";
import { ActionMenu, IconButton, MailToolbar } from "./ui.ts";
import type { ToolSlot } from "./ui.ts";

/**
 * POST /drafts/discard: the selected Drafts rows' drafts, each only at the
 * revision selected. Succeeds with the ids it discarded.
 */
export class DiscardDrafts extends UiHttpApi.CommandService<DiscardDrafts>()(
  "mail/DiscardDrafts",
  {
    api: MailApi,
    client: MailClient,
    group: "compose",
    endpoint: "discardDrafts",
    invalidates: () => [MailTag],
  }
) {}

/** Asks again for the mailboxes and the open mailbox's folders after they failed. */
const RetryMailbox = Command.make(
  "mail/RetryMailbox",
  { args: { mailboxId: Schema.String } },
  ({ mailboxId }) =>
    Effect.as(
      Effect.all([
        ListMailboxes.invalidate(),
        ...(mailboxId ? [GetFolders.invalidate({ mailboxId })] : []),
      ]),
      Component.noop
    )
);

const WatchEnd = Mount.make("mail/WatchListEnd", {}, (node: HTMLElement) =>
  Effect.callback<undefined>((resume) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          resume(Effect.succeed(undefined));
        }
      },
      { rootMargin: "400px" }
    );

    observer.observe(node);

    return Effect.sync(() => observer.disconnect());
  })
);

/** Each row's Open button, keyed by conversation id. */
const RowButton = Html.ref("MailRowButton", "button");

export const ConversationListProps = Schema.Struct({
  path: Schema.String,
  search: Schema.String,
  /** The time to the minute (epoch ms): the rows' dates read it. */
  now: Schema.Number,
  /** The row that takes focus when it renders: the reader closed over it. */
  focusRow: Schema.NullOr(Schema.String),
});

const ConversationListModel = Schema.Struct({
  selected: Schema.Array(Schema.String),
  /** The selected Drafts rows' drafts, at the revision selected. */
  selectedDrafts: Schema.Array(
    Schema.Struct({
      conversationId: Schema.String,
      id: Schema.String,
      version: Schema.Number,
    })
  ),
  /** The selected drafts' discard is in flight. */
  discarding: Schema.Boolean,
  /** The selection the last action was made on: one that fails brings it back. */
  acted: Schema.Array(Schema.String),
  menu: Schema.NullOr(Schema.String),
  confirmDelete: Schema.Boolean,
});

type ConversationListModel = typeof ConversationListModel.Type;

const ConversationListMessage = UiSchema.TaggedEnum({
  /** The search or the Unread filter changed (`clearsSelection`), or a row is to take focus. */
  ChangedProps: {
    clearsSelection: Schema.Boolean,
    focusRow: Schema.NullOr(Schema.String),
  },
  FocusedRow: {},
  /** What `MailChanges` says changed: a change that failed. */
  ChangedChanges: {},
  ClickedRow: { conversationId: Schema.String },
  HoveredRow: { conversationId: Schema.String },
  PressedRow: { conversationId: Schema.String },
  LeftRow: {},
  ToggledSelected: { conversationId: Schema.String },
  ClickedExitSelection: {},
  ClickedSelectAll: {},
  /** An action on the selection; `move` names the folder Move to takes it to. */
  ClickedBulk: {
    act: ConversationAct,
    move: Schema.NullOr(
      Schema.Struct({
        folderId: Schema.NullOr(Schema.String),
        name: Schema.String,
      })
    ),
  },
  ClickedDiscardDrafts: {},
  SucceededDiscardDrafts: {
    requested: Schema.Number,
    discarded: Schema.Array(Schema.String),
  },
  FailedDiscardDrafts: { message: Schema.String },
  RequestedOpenMenu: { menu: Schema.String },
  RequestedCloseMenu: {},
  ClickedCancelDelete: {},
  PressedEscape: {},
  ReachedListEnd: {},
  ClickedLoadMore: {},
  ClickedRetry: {},
  ClickedRetryMailbox: {},
  ClickedRefresh: {},
  /** Unread on or off: `?unread=1`, a step Back undoes. */
  ClickedUnread: {},
  ClickedNewMessage: {},
  DeletedFolder: { folderId: Schema.String },
  /** "Folders" opens or closes: `?organize=`. */
  RequestedOrganize: { tab: Schema.NullOr(OrganizeTab) },
  StartedEmptyingFolder: {},
  EmptiedFolder: {
    text: Schema.String,
    tone: Schema.Literals(["ok", "error"]),
  },
});

type Msg = typeof ConversationListMessage.Type;

export const ConversationListEvents = UiSchema.TaggedEnum({
  RequestedOpen: { conversationId: Schema.String },
  /** Drafts discarded from the list: a window open on one closes unsaved. */
  DiscardedDrafts: { ids: Schema.Array(Schema.String) },
  /** The row `focusRow` named has focus (or isn't listed any more). */
  FocusedRow: {},
  RequestedNewMessage: {},
});

/** Which list the URL shows: the folder, the search and Unread. */
const listOf = (props: typeof ConversationListProps.Type) => {
  const { mailboxId, folder, search } = resolve(
    props,
    AsyncResult.initial(),
    null
  ).location;

  return [mailboxId, folder, search.q, search.unread].join("\n");
};

const toggled = (list: readonly string[], conversationId: string) =>
  list.includes(conversationId)
    ? list.filter((id) => id !== conversationId)
    : [...list, conversationId];

const allSelected = (selected: readonly string[], all: readonly string[]) =>
  all.length > 0 && all.every((id) => selected.includes(id));

/**
 * Whether the rows are still those of the list shown before, kept while
 * this one loads: they can't be opened or selected as this list's. (The
 * query says so by a list both waiting and loading more.)
 */
const showsPrevious = (
  list: AsyncResult.AsyncResult<
    { readonly more: { readonly _tag: string } },
    MailError
  >
) =>
  AsyncResult.isSuccess(list) &&
  list.waiting &&
  list.value.more._tag === "Loading";

/** A list whose refresh failed, with what was moved since it was read. */
function withMoves<
  A extends { readonly pages: readonly ConversationListPage[] },
>(
  made: Parameters<typeof madeSince>[0],
  read: { readonly value: A; readonly timestamp: number },
  list: ListArgs | undefined
) {
  if (!list) return read.value;
  const pages = madeSince(made, read.timestamp, read.value.pages, list);

  return { ...read.value, pages, items: ListConversations.items(pages) };
}

/** The rows Select all takes. */
const selectable = (rows: readonly ConversationSummary[]) =>
  rows.map((row) => row.conversationId);

/**
 * The selection as `next`, with each selected Drafts row's draft at the
 * revision it had when selected: discarding checks that one, so a draft
 * changed since stays.
 */
function selectionOf(
  model: ConversationListModel,
  rows: readonly ConversationSummary[],
  next: readonly string[]
) {
  return {
    selected: next,
    selectedDrafts: next.flatMap((conversationId) => {
      const kept = model.selected.includes(conversationId)
        ? model.selectedDrafts.find(
            (draft) => draft.conversationId === conversationId
          )
        : undefined;

      if (kept) return [kept];
      const row = rows.find((item) => item.conversationId === conversationId);

      return row?.draftId && row.draftVersion
        ? [{ conversationId, id: row.draftId, version: row.draftVersion }]
        : [];
    }),
  };
}

/**
 * The selected conversations still listed: one that someone else filed
 * elsewhere meanwhile is neither counted nor acted on.
 */
function stillSelected(
  { selected }: ConversationListModel,
  list: AsyncResult.AsyncResult<
    {
      readonly items: readonly ConversationSummary[];
      readonly more: { readonly _tag: string };
    },
    MailError
  >
) {
  if (selected.length === 0 || showsPrevious(list)) return selected;
  const listed = new Set(selectable(rowsOfResult(list)));

  return selected.filter((id) => listed.has(id));
}

/** The selected conversations an action applies to (Archive and Restore: those filed where it does). */
function bulkTargets(
  selected: readonly string[],
  rows: readonly ConversationSummary[],
  what: ConversationAct
) {
  if (what !== "archive" && what !== "restore") return selected;

  return selected.filter((id) => {
    const row = rows.find((item) => item.conversationId === id);

    return !row || takes(row, what);
  });
}

/**
 * Why the mailbox can't be shown, when its mailboxes or folders failed so
 * that their rows mustn't stay: access was withdrawn, or there was nothing
 * to keep. A refresh that failed for a moment keeps what it had.
 */
function blockingError(
  ...results: readonly AsyncResult.AsyncResult<unknown, MailError>[]
) {
  for (const result of results) {
    if (!AsyncResult.isFailure(result)) continue;

    const error = AsyncResult.error(result);

    const code = Option.match(error, {
      onNone: () => "",
      onSome: (e) => e.code,
    });

    if (Option.isNone(result.previousSuccess) || !isTransient(code)) {
      return Option.match(error, {
        onNone: () => "Check your connection, then try again.",
        onSome: (e) => e.message,
      });
    }
  }

  return null;
}

const ConversationListDef = Html.component({
  name: "ConversationList",
  props: ConversationListProps,
  model: ConversationListModel,
  message: ConversationListMessage,
  events: ConversationListEvents,
  slots: ["search"],
  reads: {
    changes: {
      provider: MailChanges,
      onChange: () => ConversationListMessage.ChangedChanges(),
    },
  },
  queries: {
    mailboxes: { query: ListMailboxes, args: () => ({}) },
    folders: {
      query: GetFolders,
      args: ($) => {
        const r = resolve($.props, $.queries.mailboxes, null);

        return r.mailboxId === null ? undefined : { mailboxId: r.mailboxId };
      },
    },
    list: {
      query: ListConversations,
      args: ($) =>
        listArgs(resolve($.props, $.queries.mailboxes, $.queries.folders)),
    },
    conversation: {
      query: GetConversation,
      args: ($) => {
        const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

        return r.mailboxId === null || r.conversationId === null
          ? undefined
          : {
              mailboxId: r.mailboxId,
              conversationId: r.conversationId,
              match: r.location.search.match ?? "",
            };
      },
    },
  },
  restore: (model) => ({ ...model, menu: null, confirmDelete: false }),
});

const ConversationListNoDeps = ConversationListDef.make({
  init: () => ({
    selected: [],
    selectedDrafts: [],
    discarding: false,
    acted: [],
    menu: null,
    confirmDelete: false,
  }),
  onPropsChange: (props, previous) => {
    const clearsSelection = listOf(props) !== listOf(previous);

    const focusRow =
      props.focusRow !== null && props.focusRow !== previous.focusRow
        ? props.focusRow
        : null;

    return clearsSelection || focusRow !== null
      ? ConversationListMessage.ChangedProps({ clearsSelection, focusRow })
      : undefined;
  },
  update: {
    ChangedProps: ($, { clearsSelection, focusRow }) => {
      const step = clearsSelection
        ? $.evolve({ selected: [], acted: [] })
        : $.evolve({});

      return focusRow === null
        ? step
        : step.run(
            HtmlCommand.focus(RowButton.at(focusRow), () =>
              ConversationListMessage.FocusedRow()
            )
          );
    },
    FocusedRow: ($) => $.emit(ConversationListEvents.FocusedRow()),
    ChangedChanges: ($) => {
      const { acted, selected } = $.model;
      const { failed } = $.reads.changes;

      return failed.length > 0 &&
        selected.length === 0 &&
        failed.every((id) => acted.includes(id))
        ? $.evolve({ selected: acted, acted: [] })
        : $.model;
    },
    ClickedRow: ($, { conversationId }) => {
      if (showsPrevious($.queries.list)) return $.model;

      if (stillSelected($.model, $.queries.list).length === 0) {
        return $.emit(ConversationListEvents.RequestedOpen({ conversationId }));
      }

      return $.model.discarding
        ? $.model
        : $.evolve(
            selectionOf(
              $.model,
              rowsOfResult($.queries.list),
              toggled($.model.selected, conversationId)
            )
          );
    },
    HoveredRow: ($, { conversationId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const items =
        r.mailboxId === null
          ? []
          : prefetchItems(r.mailboxId, rowsOfResult($.queries.list), [
              conversationId,
            ]);

      return items.length === 0
        ? $.model
        : $.run(
            PrefetchConversations.make({
              kind: "hover",
              delayMillis: 180,
              items,
            })
          );
    },
    PressedRow: ($, { conversationId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const items =
        r.mailboxId === null
          ? []
          : prefetchItems(r.mailboxId, rowsOfResult($.queries.list), [
              conversationId,
            ]);

      return items.length === 0
        ? $.model
        : $.run(
            PrefetchConversations.make({ kind: "hover", delayMillis: 0, items })
          );
    },
    LeftRow: ($) =>
      $.run(Command.interrupt(PrefetchConversations, { kind: "hover" })),
    ToggledSelected: ($, { conversationId }) =>
      $.model.discarding || showsPrevious($.queries.list)
        ? $.model
        : $.evolve(
            selectionOf(
              $.model,
              rowsOfResult($.queries.list),
              toggled($.model.selected, conversationId)
            )
          ),
    ClickedExitSelection: ($) =>
      $.evolve({ selected: [], menu: null, confirmDelete: false }),
    ClickedSelectAll: ($) => {
      const rows = rowsOfResult($.queries.list);
      const all = selectable(rows);

      if ($.model.discarding) return $.model;

      return $.evolve(
        selectionOf(
          $.model,
          rows,
          allSelected($.model.selected, all) ? [] : all
        )
      );
    },
    /**
     * Runs an action on the selected conversations: MailChanges makes the
     * change; the selection goes, and the open conversation closes if it
     * leaves the list, its neighbour taking focus.
     */
    ClickedBulk: ($, { act: what, move }) => {
      if (what === "deleteForever" && !$.model.confirmDelete) {
        return $.evolve({ confirmDelete: true, menu: null });
      }

      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const rows = rowsOfResult($.queries.list);
      const selected = stillSelected($.model, $.queries.list);

      // Those already there stay out of a move.
      const ids = move
        ? selected.filter((id) => {
            const row = rows.find((item) => item.conversationId === id);

            return (
              !row ||
              row.draftId !== null ||
              filedIn(row) !== (move.folderId ?? "inbox")
            );
          })
        : bulkTargets(selected, rows, what);

      const plan = planChange({
        r,
        rows,
        head: headOfResult($.queries.conversation),
        conversationIds: ids,
        what,
        sourceFolder: r.folder,
        bulk: true,
        move,
      });

      if (!plan) return $.model;

      const step = $.evolve({
        selected: [],
        acted: selected,
        menu: null,
        confirmDelete: false,
      }).send(MailChanges, MailChangesMessage.RequestedChange(plan.request));

      const { close } = plan;

      return close
        ? step.run(
            NavigateMail.make({ to: close.to, replace: close.replace }),
            ...(close.focus === null
              ? []
              : [
                  HtmlCommand.focus(
                    RowButton.at(close.focus),
                    () => Component.noop
                  ),
                ])
          )
        : step;
    },
    ClickedDiscardDrafts: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const drafts = $.model.selectedDrafts.filter((draft) =>
        $.model.selected.includes(draft.conversationId)
      );

      if ($.model.discarding || !r.mailboxId || drafts.length === 0) {
        return $.model;
      }

      return $.evolve({ discarding: true }).run(
        DiscardDrafts.make({
          query: { mailboxId: r.mailboxId },
          payload: {
            drafts: drafts.map(({ id, version }) => ({ id, version })),
          },
        }).pipe(
          Command.match({
            onSuccess: ({ discarded }) =>
              ConversationListMessage.SucceededDiscardDrafts({
                requested: drafts.length,
                discarded,
              }),
            onFailure: (error) =>
              ConversationListMessage.FailedDiscardDrafts({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededDiscardDrafts: ($, { requested, discarded }) => {
      const n = discarded.length;

      return $.evolve({ discarding: false, selected: [], selectedDrafts: [] })
        .send(
          MailChanges,
          MailChangesMessage.PostedNotice({
            text:
              n < requested
                ? `${n ? `${n} of ${requested} drafts discarded. ` : ""}Drafts changed or were removed. Reopen them before discarding.`
                : `${n} ${n === 1 ? "draft" : "drafts"} discarded`,
            tone: n < requested ? "error" : "ok",
            undo: null,
          })
        )
        .emit(ConversationListEvents.DiscardedDrafts({ ids: discarded }));
    },
    FailedDiscardDrafts: ($, { message }) =>
      $.evolve({ discarding: false }).send(
        MailChanges,
        MailChangesMessage.PostedNotice({
          text: message,
          tone: "error",
          undo: null,
        })
      ),
    RequestedOpenMenu: ($, { menu }) => $.evolve({ menu }),
    RequestedCloseMenu: ($) => $.evolve({ menu: null }),
    ClickedCancelDelete: ($) => $.evolve({ confirmDelete: false }),
    PressedEscape: ($) =>
      $.model.selected.length > 0 ? $.evolve({ selected: [] }) : $.model,
    ReachedListEnd: ($) =>
      AsyncResult.isSuccess($.queries.list) &&
      $.queries.list.value.more._tag === "Available"
        ? $.loadMore("list")
        : $.model,
    ClickedLoadMore: ($) => $.loadMore("list"),
    ClickedRetry: ($) => $.reset("list"),
    ClickedRefresh: ($) => $.reset("list"),
    ClickedRetryMailbox: ($) => {
      const { mailboxId } = resolve(
        $.props,
        $.queries.mailboxes,
        $.queries.folders
      );

      return $.run(RetryMailbox.make({ mailboxId: mailboxId ?? "" })).reset(
        "list"
      );
    },
    ClickedNewMessage: ($) =>
      $.emit(ConversationListEvents.RequestedNewMessage()),
    ClickedUnread: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox
        ? $.run(
            NavigateMail.make({
              to: mailPlace(r.mailbox.id, r.folder, null, {
                ...keptSearch(r.location.search),
                unread: unreadOnly(r) ? undefined : "1",
              }),
              replace: false,
            })
          )
        : $.model;
    },
    RequestedOrganize: ($, { tab }) =>
      $.run(
        StepSearch.make({ key: "organize", value: tab }).pipe(Command.asNoop)
      ),
    DeletedFolder: ($, { folderId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox && r.folder === folderId
        ? $.run(
            NavigateMail.make({
              // The dialog it was deleted in stays open.
              to: mailPlace(r.mailbox.id, "inbox", null, {
                organize: r.location.search.organize,
              }),
              replace: true,
            })
          )
        : $.model;
    },
    // The open conversation goes with the folder's mail.
    StartedEmptyingFolder: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox && r.conversationId
        ? $.run(
            NavigateMail.make({
              to: listPlace(r.mailbox.id, r),
              replace: true,
            })
          )
        : $.model;
    },
    EmptiedFolder: ($, { text, tone }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const step = $.send(
        MailChanges,
        MailChangesMessage.PostedNotice({ text, tone, undo: null })
      );

      return r.mailbox && r.conversationId
        ? step.run(
            NavigateMail.make({
              to: listPlace(r.mailbox.id, r),
              replace: true,
            })
          )
        : step;
    },
  },
  subscriptions: ({ model }) => [
    // While the delete confirm shows, Escape is its own: it closes it.
    model.selected.length > 0 &&
      !model.confirmDelete &&
      HtmlSubscription.keySequences([
        { key: "Escape", message: ConversationListMessage.PressedEscape() },
      ]),
  ],
  view: (h, model) => {
    const r = resolve(h.props, h.queries.mailboxes, h.queries.folders);
    const listResult = h.queries.list;
    const selected = stillSelected(model, listResult);
    const blocked = blockingError(h.queries.mailboxes, h.queries.folders);

    // A refresh that failed for a moment keeps the rows it had, with Retry refresh.
    const kept =
      AsyncResult.isFailure(listResult) &&
      Option.isSome(listResult.previousSuccess) &&
      isTransient(
        AsyncResult.error(listResult).pipe(
          Option.map((e) => e.code),
          Option.getOrElse(() => "")
        )
      )
        ? withMoves(
            h.reads.changes.made,
            listResult.previousSuccess.value,
            listArgs(r)
          )
        : null;

    return h.section
      .class("mx-list-pane")
      .attr("aria-label", "Conversation list")
      .children(
        // A personal mailbox's auto-reply, while it is on, with Turn off.
        r.mailbox?.kind === "personal" &&
          AutoReplyBanner(h, {
            key: `auto-reply-${r.mailbox.id}`,
            props: { mailboxId: r.mailbox.id, address: r.mailbox.address },
            fallback: () => h.span.attr("hidden", ""),
          }),
        h.header.class("mx-list-head").children(
          // The folder's name, for screen readers: the pills show it.
          h.h1
            .class("mx-sr")
            .children(folderName(r.folder, r.folders ?? undefined)),
          MailboxSwitcher(h, {
            key: "mailboxes",
            props: { path: h.props.path, search: h.props.search },
            fallback: () => h.span.attr("hidden", ""),
          }),
          // The folders, then the Unread filter and Manage folders, kept in view.
          h.div.class("mx-pillbar").children(
            FolderPills(h, r),
            r.folder !== DRAFTS_FOLDER_ID &&
              h.button
                .class("mx-chip", unreadOnly(r) && "on")
                .attrs({
                  type: "button",
                  "aria-pressed": unreadOnly(r) ? "true" : "false",
                })
                .on("click", ConversationListMessage.ClickedUnread())
                .children("Unread"),
            r.mailbox &&
              Organize(h, {
                key: `organize-${r.mailbox.id}`,
                props: {
                  mailboxId: r.mailbox.id,
                  canOrganize: r.mailbox.canOrganize,
                  tab: r.location.search.organize ?? null,
                },
                onEmit: {
                  RequestedTab: ({ tab }) =>
                    ConversationListMessage.RequestedOrganize({ tab }),
                  DeletedFolder: ({ folderId }) =>
                    ConversationListMessage.DeletedFolder({ folderId }),
                },
                fallback: () => h.span.attr("hidden", ""),
              })
          ),
          // The finder's search, and Retry when a refresh failed: the list
          // keeps itself up to date otherwise.
          h.div.class("mx-tools").children(
            h.slots.search,
            kept &&
              IconButton(h, {
                label: "Retry refresh",
                icon: RotateCw,
                onPress: ConversationListMessage.ClickedRefresh(),
                disabled: AsyncResult.isWaiting(listResult),
                text: "Couldn't refresh. Retry",
                danger: true,
              })
          ),
          selected.length > 0 &&
            SelectionBar(
              h,
              { ...model, selected },
              r,
              // Not while the list is loading: its rows may be about to go.
              AsyncResult.isSuccess(listResult) && !listResult.waiting
                ? selectable(listResult.value.items)
                : [],
              rowsOfResult(listResult)
            )
        ),
        r.mailbox &&
          (r.folder === "trash" || r.folder === "spam") &&
          FolderCleanup(h, {
            key: `cleanup-${r.mailbox.id}-${r.folder}`,
            props: {
              mailboxId: r.mailbox.id,
              folder: r.folder,
              folderName: folderName(r.folder, r.folders ?? undefined),
              conversationCount:
                r.folders?.find((item) => item.id === r.folder)?.totalCount ??
                0,
              retentionDays:
                r.folders?.find((item) => item.id === r.folder)
                  ?.retentionDays ?? null,
              canEmpty: r.mailbox.canSend,
            },
            onEmit: {
              Emptied: ({ text, tone }) =>
                ConversationListMessage.EmptiedFolder({ text, tone }),
              StartedEmptying: () =>
                ConversationListMessage.StartedEmptyingFolder(),
            },
            fallback: () => h.span.attr("hidden", ""),
          }),
        blocked === null
          ? AsyncResult.match(listResult, {
              onInitial: () =>
                h.div
                  .class("mx-rows")
                  .attrs({
                    "aria-busy": "true",
                    "aria-label": "Loading conversations",
                  })
                  .children(
                    Array.from({ length: 6 }, (_, i) =>
                      h.div.key(String(i)).class("mx-row mx-row-skel")
                    )
                  ),
              onFailure: (failure) => {
                if (kept) {
                  return Rows(h, model, r, kept, false, false, h.props);
                }

                const error = AsyncResult.error(failure);

                return h.div
                  .class("mx-list-msg")
                  .attr("role", "alert")
                  .children(
                    h.b("Could not load conversations"),
                    h.p(
                      error._tag === "Some"
                        ? error.value.message
                        : "Check your connection, then try again."
                    ),
                    h.button
                      .class("btn btn-quiet btn-sm")
                      .attr("type", "button")
                      .on("click", ConversationListMessage.ClickedRetry())
                      .children("Try again")
                  );
              },
              onSuccess: ({ value, waiting }) =>
                Rows(
                  h,
                  model,
                  r,
                  value,
                  waiting,
                  showsPrevious(listResult),
                  h.props
                ),
            })
          : h.div
              .class("mx-list-msg")
              .attr("role", "alert")
              .children(
                h.b("Could not open this mailbox"),
                h.p(blocked),
                h.button
                  .class("btn btn-quiet btn-sm")
                  .attr("type", "button")
                  .on("click", ConversationListMessage.ClickedRetryMailbox())
                  .children("Retry")
              ),
        r.mailbox?.canSend &&
          h.button
            .class("mx-fab")
            .attrs({ type: "button", "aria-label": "New message" })
            .on("click", ConversationListMessage.ClickedNewMessage())
            .children(Icon(h, PenLine), h.span("New message"))
      );
  },
});

type H = HtmlTypes.H<Msg>;

function SelectionBar(
  h: H,
  model: ConversationListModel,
  r: Resolved,
  /** The loaded rows that can be selected. */
  loaded: readonly string[],
  /** The list's rows, for where the selected ones are filed. */
  rows: readonly ConversationSummary[]
) {
  const n = model.selected.length;

  const selectedRows = rows.filter(
    (row) => row.draftId === null && model.selected.includes(row.conversationId)
  );

  // Inbox and Sent list conversations filed elsewhere: what the selected
  // ones offer, where they are.
  const offered = conversationActionsIn(r.folder);

  const actions =
    selectedRows.length === 0
      ? offered
      : {
          ...offered,
          archive: selectedRows.some((row) => takes(row, "archive")),
          restore: selectedRows.some((row) => takes(row, "restore")),
        };

  const filed = new Set(selectedRows.map(filedIn));
  const common = filed.size === 1 ? [...filed][0] : undefined;
  const anyIncoming = selectedRows.some((row) => row.hasIncoming);

  // Only received mail is filed in the Inbox or a folder of one's own.
  const movable = selectedRows.every((row) => row.hasIncoming);

  // The Inbox lists mail filed in folders too: every place is offered, but
  // the one all the selected conversations are in already.
  const moveTargets = [
    {
      value: "inbox",
      label: "Inbox",
      icon: Inbox,
      disabled: common === "inbox",
    },
    ...orderedFolders(r.folders ?? [])
      .filter((f) => f.kind === "custom")
      .map((f) => ({
        value: f.id,
        label: f.name,
        icon: Folder,
        disabled: f.id === common,
      })),
  ];

  const bulk = (act: ConversationAct) =>
    ConversationListMessage.ClickedBulk({ act, move: null });

  const button = (
    value: string,
    options: Omit<Parameters<typeof IconButton<Msg>>[1], "tool">
  ) => ({
    value,
    disabled: options.disabled === true,
    draw: (tool: ToolSlot) => IconButton(h, { ...options, tool }),
  });

  const lists = r.folder !== DRAFTS_FOLDER_ID;

  return [
    MailToolbar(h, {
      key: "selection",
      label: "Selected conversations",
      class: "mx-selbar",
      tools: [
        button("exit", {
          label: "Exit selection",
          icon: X,
          onPress: ConversationListMessage.ClickedExitSelection(),
        }),
        {
          value: "select-all",
          disabled: loaded.length === 0,
          focusableWhenDisabled: false,
          draw: ({ toolbar, value }) =>
            toolbar
              .input({
                element: h.input.class("mx-selall").attrs({
                  type: "checkbox",
                  "aria-label": "Select loaded conversations",
                  title: "Select loaded conversations",
                }),
                value,
              })
              .checked(allSelected(model.selected, loaded))
              .on("change", ConversationListMessage.ClickedSelectAll()),
        },
        {
          content: h.span
            .class("mx-selcount")
            .attr("aria-live", "polite")
            .children(String(n), h.span.children(" selected")),
        },
        { content: h.span.class("mx-grow") },
        // In Drafts, discarding is the only action.
        !lists &&
          button("discard", {
            label: "Discard selected drafts",
            icon: model.discarding ? LoaderCircle : Trash2,
            danger: true,
            onPress: ConversationListMessage.ClickedDiscardDrafts(),
          }),
        lists &&
          actions.archive &&
          button("archive", {
            label: "Archive selected",
            icon: Archive,
            onPress: bulk("archive"),
          }),
        lists &&
          actions.restore &&
          button("restore", {
            label: "Move selected to Inbox",
            icon: ArchiveRestore,
            onPress: bulk("restore"),
          }),
        lists &&
          actions.notSpam &&
          button("not-spam", {
            label: "Not spam",
            icon: ShieldCheck,
            onPress: bulk("notSpam"),
          }),
        lists &&
          button("mark-read", {
            label: "Mark selected as read",
            icon: MailOpen,
            onPress: bulk("markRead"),
            disabled: selectedRows.length > 0 && !anyIncoming,
          }),
        lists &&
          button("mark-unread", {
            label: "Mark selected as unread",
            icon: Mail,
            onPress: bulk("markUnread"),
            disabled: selectedRows.length > 0 && !anyIncoming,
          }),
        lists &&
          moveTargets.length > 0 &&
          r.folder !== "trash" &&
          r.folder !== "spam" && {
            value: "move",
            disabled: !movable,
            draw: (tool: ToolSlot) =>
              ActionMenu(h, {
                key: "bulk-move",
                open: model.menu === "bulk-move",
                label: "Move selected",
                icon: FolderInput,
                heading: "Move to",
                items: moveTargets,
                tool,
                onOpen: ConversationListMessage.RequestedOpenMenu({
                  menu: "bulk-move",
                }),
                onClose: ConversationListMessage.RequestedCloseMenu(),
                onPick: (value) =>
                  ConversationListMessage.ClickedBulk({
                    act: "restore",
                    move: {
                      folderId: value === "inbox" ? null : value,
                      name:
                        value === "inbox"
                          ? "Inbox"
                          : (r.folders?.find((item) => item.id === value)
                              ?.name ?? value),
                    },
                  }),
              }),
          },
        lists &&
          actions.report &&
          button("report", {
            label: "Report spam",
            icon: ShieldAlert,
            onPress: bulk("report"),
            disabled: selectedRows.length > 0 && !anyIncoming,
          }),
        lists &&
          actions.trash &&
          button("trash", {
            label: "Move selected to Trash",
            icon: Trash2,
            onPress: bulk("trash"),
          }),
        lists &&
          actions.deleteForever &&
          r.mailbox?.canSend &&
          button("delete-forever", {
            label: "Delete selected permanently",
            icon: Trash2,
            danger: true,
            onPress: bulk("deleteForever"),
          }),
      ],
    }),
    ConfirmDialog(h, {
      key: "delete-forever",
      open: model.confirmDelete,
      title: "Delete permanently?",
      detail: `${n === 1 ? "This conversation" : `These ${n} conversations`} will be deleted for everyone who reads this mailbox. This can't be undone.`,
      confirm: "Delete permanently",
      danger: true,
      onConfirm: bulk("deleteForever"),
      onCancel: ConversationListMessage.ClickedCancelDelete(),
    }),
  ];
}

function Rows(
  h: H,
  model: ConversationListModel,
  r: Resolved,
  list: {
    readonly items: readonly ConversationSummary[];
    readonly more: { readonly _tag: string };
  },
  waiting: boolean,
  /** The rows are still the list's before this one. */
  previous: boolean,
  props: { readonly now: number }
) {
  const rows = list.items;
  const { more } = list;
  const search = (r.location.search.q ?? "").trim();
  const folder = r.folders?.find((item) => item.id === r.folder);
  const name = folderName(r.folder, r.folders ?? undefined);
  const unread = unreadOnly(r);

  if (rows.length === 0) {
    return h.div
      .class("mx-list-msg")
      .attr("aria-busy", waiting ? "true" : "false")
      .children(
        h.span
          .class("empty-icon")
          .children(Icon(h, search ? Search : unread ? Check : Inbox)),
        h.b(
          search
            ? `No${unread ? " unread" : ""} matches in ${name}`
            : unread
              ? `No unread mail in ${name}`
              : `${name} is empty`
        ),
        h.p(
          search
            ? "Try a different name, address, subject, or phrase."
            : unread
              ? "Everything here has been read."
              : emptyFolderHint(folder?.systemType ?? r.folder)
        )
      );
  }

  const now = new Date(props.now);
  let day = "";

  const out = rows.flatMap((row) => {
    const group = dayGroup(row.timelineAt, now);

    const view = RowView(
      h,
      row,
      r.conversationId === row.conversationId,
      model.selected.includes(row.conversationId),
      now
    );

    if (group.key === day || search) return [view];

    day = group.key;

    return [
      h.div
        .key(`day-${group.key}`)
        .class("mx-day")
        .attr("role", "presentation")
        .children(h.b(group.label), group.detail && h.span(group.detail)),
      view,
    ];
  });

  return (
    h.div
      // Another list starts at its top.
      .key(`rows-${JSON.stringify(listArgs(r))}`)
      .class("mx-rows")
      .attrs({ "aria-busy": waiting ? "true" : "false" })
      .children(
        h.ul
          .class("mx-rowlist")
          .attrs({
            "aria-label": `${name} conversations`,
            inert: previous ? "" : undefined,
          })
          .children(out),
        more._tag === "Available" &&
          h.div
            .class("mx-more")
            .onMount(
              WatchEnd({}).pipe(
                Mount.map(() => ConversationListMessage.ReachedListEnd())
              )
            )
            .children(
              h.button
                .class("btn btn-quiet btn-sm")
                .attr("type", "button")
                .on("click", ConversationListMessage.ClickedLoadMore())
                .children("Load more")
            ),
        more._tag === "Loading" &&
          h.div
            .class("mx-more")
            .children(
              h.span
                .class("mx-spin")
                .attr("aria-label", "Loading more conversations")
            ),
        more._tag === "Failed" &&
          h.div
            .class("mx-more")
            .attr("role", "alert")
            .children(
              h.span("Couldn't load more."),
              h.button
                .class("link")
                .attr("type", "button")
                .on("click", ConversationListMessage.ClickedLoadMore())
                .children("Try again")
            )
      )
  );
}

function RowView(
  h: H,
  row: ConversationSummary,
  open: boolean,
  selected: boolean,
  now: Date
) {
  // The color of whose initials it shows: after an answer from here, the
  // person it went to.
  const tint = tintOf(
    (row.direction === "outgoing" ? row.toAddresses[0] : undefined) ??
      row.fromAddress
  );

  return h.li
    .key(row.conversationId)
    .class(
      "mx-row",
      row.isUnread && "unread",
      open && "open",
      selected && "selected"
    )
    .children(
      h.button
        .class("mx-row-face")
        .attrs({
          type: "button",
          "aria-label": `Select ${row.subject}`,
          "aria-pressed": selected ? "true" : "false",
        })
        .style({ background: tint.background, color: tint.color })
        .on(
          "click",
          ConversationListMessage.ToggledSelected({
            conversationId: row.conversationId,
          })
        )
        .children(
          ...(selected
            ? [Icon(h, Check)]
            : // The first of several people.
              senderFace(
                h,
                row.conversationLabel.split(", ")[0] ?? "",
                row.senderLogoUrl
              ))
        ),
      // Outside the button, whose contents aren't read out.
      row.isUnread &&
        h.span.class("mx-dot").attrs({
          role: "img",
          "aria-label":
            row.unreadCount > 1
              ? `${row.unreadCount} unread messages`
              : "1 unread message",
        }),
      h.button
        .ref(RowButton.at(row.conversationId))
        .class("mx-row-main")
        .attrs({
          type: "button",
          "aria-label": `Open ${row.subject} from ${row.conversationLabel}`,
          "aria-current": open ? "true" : undefined,
        })
        .on(
          "click",
          ConversationListMessage.ClickedRow({
            conversationId: row.conversationId,
          })
        )
        .on(
          "pointerenter",
          ConversationListMessage.HoveredRow({
            conversationId: row.conversationId,
          })
        )
        .on(
          "pointerdown",
          ConversationListMessage.PressedRow({
            conversationId: row.conversationId,
          })
        )
        .on("pointerleave", ConversationListMessage.LeftRow())
        .children(
          h.span
            .class("mx-row-top")
            .children(
              h.b
                .class("mx-row-who")
                .children(
                  h.span.children(row.conversationLabel),
                  row.messageCount > 1 &&
                    h.span
                      .class("mx-row-count")
                      .children(String(row.messageCount))
                ),
              row.draft && h.span.class("mx-row-draft").children("Draft"),
              h.time
                .attr("datetime", row.timelineAt)
                .children(listTime(row.timelineAt, now))
            ),
          h.span
            .class("mx-row-subject")
            .attr("dir", "auto")
            .children(row.subject),
          h.span
            .class("mx-row-preview")
            .attr("dir", "auto")
            .children(row.searchMatch?.snippet || row.preview)
        )
    );
}

export const ConversationList = ConversationListNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      NavigateMail.layer,
      StepSearch.layer,
      DiscardDrafts.layer,
      PrefetchConversations.layer
    ).pipe(Layer.provideMerge(MailDataLayer))
  )
);
