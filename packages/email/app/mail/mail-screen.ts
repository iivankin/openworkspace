import { Icon, StepSearch } from "@open-workspace/core/ui";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "effect/ui";
import { Html } from "effect/ui/html";
import type { Html as HtmlTypes } from "effect/ui/html";
import { Mail, Search, X } from "lucide";

import type {
  ConversationPage,
  ConversationSummary,
  Mailbox,
  MailFolder,
} from "../../shared/api/mail-schemas.ts";
import {
  GetConversation,
  GetFolders,
  kept,
  ListConversations,
  ListMailboxes,
  MailDataLayer,
} from "./api.ts";
import type { MailError } from "./api.ts";
import { placeOfPage } from "./cache.ts";
import type { ReadChange } from "./cache.ts";
import {
  ConversationAct,
  MailChanges,
  MailChangesLayer,
  MailChangesMessage,
  MailNotices,
  planChange,
  SetMessageRead,
} from "./changes.ts";
import { ComposerDock } from "./composer/composer-dock.ts";
import { ConversationList } from "./conversation-list.ts";
import { accentOf, folderName } from "./format.ts";
import { ListSplitter } from "./list-splitter.ts";
import {
  goneConversation,
  headOfResult,
  isConversation,
  isOwnDraft,
  listArgs,
  listPlace,
  NavigateMail,
  placeIn,
  resolve,
  rowsOfResult,
} from "./location.ts";
import type { Resolved } from "./location.ts";
import { moduleActionArgs, RunModuleAction } from "./module-actions.ts";
import { OriginalSheet } from "./original-sheet.ts";
import { PrefetchConversations, prefetchItems } from "./prefetch.ts";
import { KeepFocus } from "./reader-mounts.ts";
import { Reader } from "./reader.ts";
import { keptSearch, mailPlace } from "./routes.ts";
import type { MailSearch } from "./routes.ts";
import {
  SafetyDialogs,
  SafetyHost,
  SafetyHostLayer,
  SafetyHostMessage,
} from "./sender-safety.ts";
import { ShowHints } from "./ui.ts";

/** The preview dialog and pdf.js load on first use. */
const AttachmentPreview = Component.lazy("AttachmentPreview", () =>
  import("./attachment-preview.ts").then((module) => module.AttachmentPreview)
);

const ComposeSource = Schema.NullOr(
  Schema.Struct({
    kind: Schema.Literals(["reply", "forward"]),
    messageId: Schema.String,
  })
);

/** A new composer window's `?compose=`: a fresh draft id. */
const MakeComposeId = Command.make(
  "mail/MakeComposeId",
  { args: { source: ComposeSource } },
  ({ source }) =>
    Effect.sync(() =>
      MailScreenMessage.MadeComposeId({
        compose: `new-drf_${crypto.randomUUID().replaceAll("-", "")}`,
        source,
      })
    )
);

const MailScreenModel = Schema.Struct({
  /** Drafts discarded from the list: a window open on one closes unsaved. */
  discardedDrafts: Schema.Array(Schema.String),
  /**
   * The `?compose=` this screen opened in an entry of its own, from a page
   * without one: closing it goes back to that page, as a modal route does.
   */
  composeEntry: Schema.NullOr(Schema.String),
  /** The reply or forward the composer opened from. */
  composeSource: ComposeSource,
  /**
   * The open conversation's place in the list it was opened from, so
   * Previous and Next keep working after it leaves that list (read under
   * Unread, say).
   */
  place: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      previous: Schema.NullOr(Schema.String),
      next: Schema.NullOr(Schema.String),
    })
  ),
  /** The mailbox the screen last showed: gone from the list, the person lost it. */
  shown: Schema.NullOr(Schema.String),
  /** The list's row that takes focus once it shows: the reader closed over it. */
  focusRow: Schema.NullOr(Schema.String),
});

type MailScreenModel = typeof MailScreenModel.Type;

export const MailScreenProps = Schema.Struct({
  path: Schema.String,
  search: Schema.String,
  /** The time to the minute (epoch ms): what changes stamp and the list's dates read. */
  now: Schema.Number,
  userId: Schema.String,
  userName: Schema.String,
});

export const MailScreenMessage = UiSchema.TaggedEnum({
  /** The app's URL changed; `moved` when to another folder or conversation. */
  ChangedRoute: { moved: Schema.Boolean },
  LoadedLocation: {},
  LoadedConversation: {},
  ClickedClearSearch: {},
  RequestedOpenConversation: { conversationId: Schema.String },
  FocusedListRow: {},
  DiscardedListDrafts: { ids: Schema.Array(Schema.String) },
  RequestedNewMessage: {},
  MadeComposeId: { compose: Schema.String, source: ComposeSource },
  /** `back`: a Back the composer held open until it saved, finished now. */
  ClosedComposer: { back: Schema.Boolean },
  /** Back took `?compose=` away while the composer couldn't close: it comes back. */
  HeldComposer: { compose: Schema.String },
  /** Opens or closes an overlay kept in the URL (null closes it). */
  SteppedSearch: {
    key: Schema.Literals(["original", "preview", "panel"]),
    value: Schema.NullOr(Schema.String),
  },
  /** An action from the reader's bar; `move` names the folder Move to takes it to. */
  RequestedReaderAct: {
    act: ConversationAct,
    move: Schema.NullOr(
      Schema.Struct({
        folderId: Schema.NullOr(Schema.String),
        name: Schema.String,
      })
    ),
  },
  RequestedCloseReader: {},
  RequestedReaderStep: { direction: Schema.Literals(["previous", "next"]) },
  SawReaderMessage: { messageId: Schema.String },
  RequestedMarkReaderMessageUnread: { messageId: Schema.String },
  SentReplyElsewhere: { conversationId: Schema.String },
  RequestedReaderCompose: {
    kind: Schema.Literals(["reply", "forward"]),
    messageId: Schema.String,
  },
  RequestedReaderModuleAction: {
    actionId: Schema.String,
    messageId: Schema.String,
    attachmentId: Schema.NullOr(Schema.String),
  },
  FinishedModuleAction: {
    ok: Schema.Boolean,
    text: Schema.NullOr(Schema.String),
  },
  RequestedReaderMessageAction: {
    action: Schema.String,
    messageId: Schema.String,
  },
  /** The open conversation went (reported, its sender blocked, deleted elsewhere). */
  LeftConversation: {},
});

type Msg = typeof MailScreenMessage.Type;

/** The Previous and Next the reader offers: from the list, or from where the open one was in it. */
function positionOf(
  result: AsyncResult.AsyncResult<
    {
      readonly items: readonly ConversationSummary[];
      readonly more: { readonly _tag: string };
    },
    unknown
  >,
  id: string,
  place: MailScreenModel["place"]
) {
  if (!AsyncResult.isSuccess(result)) return { previous: false, next: false };

  const items = result.value.items.filter(isConversation);
  const index = items.findIndex((row) => row.conversationId === id);

  const listed = (other: string | null) =>
    other !== null && items.some((row) => row.conversationId === other);

  if (index === -1) {
    return place?.id === id
      ? {
          previous: listed(place.previous),
          next: listed(place.next) || result.value.more._tag === "Available",
        }
      : { previous: false, next: false };
  }

  return {
    previous: index > 0,
    next: index < items.length - 1 || result.value.more._tag === "Available",
  };
}

/** The row Previous or Next opens, or null at the end of what is loaded. */
function stepTarget(
  rows: readonly ConversationSummary[],
  openId: string | null,
  place: MailScreenModel["place"],
  direction: "previous" | "next"
) {
  let index = rows.findIndex((row) => row.conversationId === openId);

  // Gone from the list (read under Unread): step from where it was.
  if (index === -1 && place && place.id === openId) {
    const from = direction === "next" ? place.next : place.previous;
    const at = rows.findIndex((row) => row.conversationId === from);

    if (at !== -1) index = direction === "next" ? at - 1 : at + 1;
  }

  if (index === -1) return null;

  return rows[direction === "next" ? index + 1 : index - 1] ?? null;
}

/** A conversation opened from the list: its search hit shows first. */
const openPlace = (
  mailboxId: string,
  r: Resolved,
  row: ConversationSummary | undefined,
  conversationId: string
) =>
  mailPlace(mailboxId, r.folder, conversationId, {
    ...keptSearch(r.location.search),
    match: row?.searchMatch?.id,
    quote: row?.searchMatch?.quoted ? "1" : undefined,
  });

/** The conversation's folder, where its actions act: the one it is in, whichever list opened it. */
function folderOfPage(page: ConversationPage | null) {
  if (!page) return null;

  if (page.mailboxState !== "active") return page.mailboxState;

  if (!page.hasIncoming) return "sent";

  return page.folderId ?? "inbox";
}

/** A message of the open conversation read or unread, shown at once; null when nothing changes. */
function readCommand(
  $: {
    readonly props: typeof MailScreenProps.Type;
    readonly queries: {
      readonly mailboxes: AsyncResult.AsyncResult<
        readonly Mailbox[],
        MailError
      >;
      readonly folders: AsyncResult.AsyncResult<
        { readonly folders: readonly MailFolder[] },
        MailError
      >;
      readonly list: AsyncResult.AsyncResult<
        { readonly items: readonly ConversationSummary[] },
        MailError
      >;
      readonly conversation: AsyncResult.AsyncResult<
        Component.InfiniteData<typeof GetConversation>,
        MailError
      >;
    };
  },
  messageId: string,
  isRead: boolean
) {
  const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
  const conversation = kept($.queries.conversation);
  const rows = rowsOfResult($.queries.list);
  const head = headOfResult(conversation);

  if (
    !r.mailboxId ||
    !r.conversationId ||
    !head ||
    !AsyncResult.isSuccess(conversation)
  ) {
    return null;
  }

  const message = conversation.value.items.find(
    (item) => item.id === messageId
  );

  // A shared mailbox's sent messages are viewed too (who viewed them shows).
  const viewed = message?.direction === "outgoing" && isRead;

  if (
    !message ||
    message.isRead === isRead ||
    (message.direction !== "incoming" && !viewed)
  ) {
    return null;
  }

  const read: ReadChange = {
    conversationId: r.conversationId,
    messageId,
    isRead,
    // Only received mail counts as unread.
    delta: viewed ? 0 : isRead ? -1 : 1,
    place: placeOfPage(head),
    row: rows.find((item) => item.conversationId === r.conversationId) ?? null,
  };

  return SetMessageRead.make({
    mailboxId: r.mailboxId,
    moves: [],
    reads: [read],
    reader: { userId: $.props.userId, name: $.props.userName },
    now: new Date($.props.now).toISOString(),
    messageId,
    isRead,
  }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: () => Component.noop,
    })
  );
}

const MailScreenDef = Html.component({
  name: "MailScreen",
  props: MailScreenProps,
  model: MailScreenModel,
  message: MailScreenMessage,
  queries: {
    mailboxes: {
      query: ListMailboxes,
      args: () => ({}),
      onChange: () => MailScreenMessage.LoadedLocation(),
    },
    folders: {
      query: GetFolders,
      args: ($) => {
        const r = resolve($.props, $.queries.mailboxes, null);

        return r.mailboxId === null ? undefined : { mailboxId: r.mailboxId };
      },
      onChange: () => MailScreenMessage.LoadedLocation(),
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
      onChange: () => MailScreenMessage.LoadedConversation(),
    },
  },
  restore: (model) => ({
    ...model,
    place: null,
    focusRow: null,
  }),
});

/** Opens the composer at `compose`, an entry of its own; closing it goes back when it was the first. */
function openCompose(
  model: MailScreenModel,
  r: Resolved,
  mailboxId: string,
  compose: string,
  source: MailScreenModel["composeSource"]
) {
  return {
    model: {
      ...model,
      composeSource: source,
      composeEntry: r.location.search.compose ? model.composeEntry : compose,
    },
    navigate: NavigateMail.make({
      to: mailPlace(mailboxId, r.folder, r.conversationId, {
        ...r.location.search,
        compose,
      }),
      replace: false,
    }),
  };
}

/** The mailbox the screen shows now, or the one it did: `shown`. */
const shownIn = (model: MailScreenModel, r: Resolved) =>
  r.known && r.mailbox !== null ? r.mailbox.id : model.shown;

export const MailScreenNoDeps = MailScreenDef.make({
  init: () => ({
    discardedDrafts: [],
    composeEntry: null,
    composeSource: null,
    place: null,
    shown: null,
    focusRow: null,
  }),
  onPropsChange: (props, previous) =>
    props.path === previous.path && props.search === previous.search
      ? undefined
      : MailScreenMessage.ChangedRoute({ moved: props.path !== previous.path }),
  update: {
    ChangedRoute: ($, { moved }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const next = $.evolve({
        // A conversation open again: no row waits for focus any more.
        focusRow: r.conversationId === null ? $.model.focusRow : null,
        shown: shownIn($.model, r),
        // The composer stayed open over another page: closing it stays
        // there, Back would leave that page.
        composeEntry: moved ? null : $.model.composeEntry,
      });

      // "/mail" shows the first mailbox under its own address.
      return r.canonical
        ? next.run(NavigateMail.make({ to: r.canonical, replace: true }))
        : next;
    },
    LoadedLocation: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const next = $.evolve({ shown: shownIn($.model, r) });

      if (!r.canonical) return next;
      const moved = NavigateMail.make({ to: r.canonical, replace: true });

      if (r.known) return next.run(moved);

      // An old link, or taken off the mailbox while in it: why another one shows.
      return next.run(moved).send(
        MailChanges,
        MailChangesMessage.PostedNotice({
          text:
            r.location.mailboxId === $.model.shown
              ? "You no longer have access to that mailbox. Anything you were writing there wasn't sent."
              : "You don't have access to that mailbox.",
          tone: "error",
          undo: null,
        })
      );
    },
    // The open conversation's neighbours load, so stepping doesn't wait.
    LoadedConversation: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const rows = rowsOfResult($.queries.list);

      const index = rows.findIndex(
        (row) => row.conversationId === r.conversationId
      );

      if (index === -1 || r.mailboxId === null) return $.model;

      const items = prefetchItems(
        r.mailboxId,
        rows,
        [rows[index - 1], rows[index + 1]].flatMap((row) =>
          row ? [row.conversationId] : []
        )
      );

      return items.length === 0
        ? $.model
        : $.run(
            PrefetchConversations.make({
              kind: "neighbours",
              delayMillis: 150,
              items,
            })
          );
    },
    // The results chip's ×: the folder again, in an entry of its own, so
    // Back returns to the results.
    ClickedClearSearch: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox
        ? $.run(
            NavigateMail.make({
              to: mailPlace(r.mailbox.id, r.folder, r.conversationId, {
                compose: r.location.search.compose,
              }),
              replace: false,
            })
          )
        : $.model;
    },
    // The filter is the URL's (`?unread=1`), a step of its own: Back undoes it.
    // An overlay's param (`?original=`, `?preview=`, `?panel=`): Back closes
    // it, and closing it leaves nothing for Back to open again.
    SteppedSearch: ($, { key, value }) =>
      $.run(StepSearch.make({ key, value }).pipe(Command.asNoop)),
    RequestedOpenConversation: ($, { conversationId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const rows = rowsOfResult($.queries.list);

      if (!r.mailbox) return $.model;

      const row = rows.find((item) => item.conversationId === conversationId);

      // A Drafts row that is its own draft opens the composer.
      if (row && row.draftId !== null && isOwnDraft(row)) {
        const open = openCompose(
          $.model,
          r,
          r.mailbox.id,
          row.draftId,
          $.model.composeSource
        );

        return $.set(open.model).run(open.navigate);
      }

      return $.evolve({
        place: placeIn(rows.filter(isConversation), conversationId),
        focusRow: null,
      }).run(
        NavigateMail.make({
          to: openPlace(r.mailbox.id, r, row, conversationId),
          replace: r.conversationId !== null,
        })
      );
    },
    FocusedListRow: ($) => $.evolve({ focusRow: null }),
    DiscardedListDrafts: ($, { ids }) =>
      $.evolve({ discardedDrafts: (list) => [...list, ...ids] }),
    RequestedNewMessage: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox?.canSend
        ? $.run(MakeComposeId.make({ source: null }))
        : $.model;
    },
    RequestedReaderCompose: ($, { kind, messageId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox?.canSend
        ? $.run(MakeComposeId.make({ source: { kind, messageId } }))
        : $.model;
    },
    MadeComposeId: ($, { compose, source }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      if (!r.mailbox?.canSend) return $.model;

      const open = openCompose($.model, r, r.mailbox.id, compose, source);

      return $.set(open.model).run(open.navigate);
    },
    ClosedComposer: ($, { back }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      if (!r.mailbox) return $.model;

      // Back asked for it, or it has an entry of its own after the page it opened on.
      if (
        back ||
        (r.location.search.compose !== undefined &&
          r.location.search.compose === $.model.composeEntry)
      ) {
        return $.evolve({ composeSource: null, composeEntry: null }).run(
          Router.Back.make({}).pipe(Command.asNoop)
        );
      }

      return $.evolve({ composeSource: null }).run(
        NavigateMail.make({
          to: mailPlace(r.mailbox.id, r.folder, r.conversationId, {
            ...r.location.search,
            compose: undefined,
          }),
          replace: true,
        })
      );
    },
    HeldComposer: ($, { compose }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      // A new entry in place of the one Back left: Back again leaves it.
      return r.mailbox
        ? $.evolve({ composeEntry: compose }).run(
            NavigateMail.make({
              to: mailPlace(r.mailbox.id, r.folder, r.conversationId, {
                ...r.location.search,
                compose,
              }),
              replace: false,
            })
          )
        : $.model;
    },
    // MailChanges makes the change; the conversation closes if it leaves
    // the list, and the row that takes its place has focus.
    RequestedReaderAct: ($, { act: what, move }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      const plan =
        r.conversationId === null
          ? null
          : planChange({
              r,
              rows: rowsOfResult($.queries.list),
              head: headOfResult($.queries.conversation),
              conversationIds: [r.conversationId],
              what,
              sourceFolder:
                folderOfPage(headOfResult($.queries.conversation)) ?? r.folder,
              move,
            });

      if (!plan) return $.model;

      const step = $.send(
        MailChanges,
        MailChangesMessage.RequestedChange(plan.request)
      );

      const { close } = plan;

      return close
        ? step
            .evolve({ focusRow: close.focus })
            .run(NavigateMail.make({ to: close.to, replace: close.replace }))
        : step;
    },
    RequestedCloseReader: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      if (!r.mailbox) return $.model;

      // Focus goes back to the row it was opened from.
      return $.evolve({ focusRow: r.conversationId }).run(
        NavigateMail.make({ to: listPlace(r.mailbox.id, r), replace: false })
      );
    },
    RequestedReaderStep: ($, { direction }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const rows = rowsOfResult($.queries.list).filter(isConversation);

      const target = stepTarget(
        rows,
        r.conversationId,
        $.model.place,
        direction
      );

      if (!target || !r.mailbox) {
        return direction === "next" &&
          AsyncResult.isSuccess($.queries.list) &&
          $.queries.list.value.more._tag === "Available"
          ? $.loadMore("list")
          : $.model;
      }

      return $.evolve({ place: placeIn(rows, target.conversationId) }).run(
        NavigateMail.make({
          to: openPlace(r.mailbox.id, r, target, target.conversationId),
          replace: true,
        })
      );
    },
    SawReaderMessage: ($, { messageId }) => {
      const read = readCommand($, messageId, true);

      return read ? $.run(read) : $.model;
    },
    RequestedMarkReaderMessageUnread: ($, { messageId }) => {
      const read = readCommand($, messageId, false);

      return read ? $.run(read) : $.model;
    },
    // The reply started its own conversation: it opens from Sent, in place of this one.
    SentReplyElsewhere: ($, { conversationId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox
        ? $.run(
            NavigateMail.make({
              to: mailPlace(r.mailbox.id, "sent", conversationId, {
                compose: r.location.search.compose,
              }),
              replace: true,
            })
          )
        : $.model;
    },
    // Issued here, so it finishes when the reader closes.
    RequestedReaderModuleAction: ($, { actionId, messageId, attachmentId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const conversation = kept($.queries.conversation);

      const args =
        r.mailboxId !== null && AsyncResult.isSuccess(conversation)
          ? moduleActionArgs({
              actionId,
              mailboxId: r.mailboxId,
              messages: conversation.value.items,
              messageId,
              attachmentId,
            })
          : null;

      return args
        ? $.run(
            RunModuleAction.make(args).pipe(
              Command.map(({ ok, text }) =>
                MailScreenMessage.FinishedModuleAction({ ok, text })
              )
            )
          )
        : $.model;
    },
    FinishedModuleAction: ($, { ok, text }) =>
      ok && text === null
        ? $.model
        : $.send(
            MailChanges,
            MailChangesMessage.PostedNotice({
              text: text ?? "That didn't work. Try again.",
              tone: ok ? "ok" : "error",
              undo: null,
            })
          ),
    // Sender safety's menu entries and panel: its host runs them.
    RequestedReaderMessageAction: ($, { action, messageId }) =>
      action === "original"
        ? $.model
        : $.send(
            SafetyHost,
            SafetyHostMessage.ReceivedRequest({ action, messageId })
          ),
    LeftConversation: ($) => {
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
  },
  subscriptions: ({ props, queries }) => [
    // The open conversation was deleted (here or elsewhere): its list shows.
    goneConversation(queries.conversation) &&
      Subscription.make("gone", props.path, () =>
        Stream.make(MailScreenMessage.LeftConversation())
      ),
  ],
  head: ({ props, queries }) => {
    const r = resolve(props, queries.mailboxes, queries.folders);

    return [Head.title(folderName(r.folder, r.folders ?? undefined))];
  },
  view: (h, model) => {
    const r = resolve(h.props, h.queries.mailboxes, h.queries.folders);
    const conversation = kept(h.queries.conversation);

    // Without the mailboxes there is nothing to read: a phone shows the list,
    // which says why and has Retry.
    const reading =
      r.conversationId !== null &&
      !AsyncResult.isFailure(kept(h.queries.mailboxes));

    return h.div
      .class("mx-screen", reading && "reading")
      .style({
        "--accent": accentOf(r.mailbox ?? undefined),
        "--accent-soft": `color-mix(in srgb, ${accentOf(r.mailbox ?? undefined)} 12%, white)`,
      })
      .onMount(ShowHints({}))
      .children(
        ConversationList(h, {
          key: "list",
          props: {
            path: h.props.path,
            search: h.props.search,
            now: h.props.now,
            focusRow: model.focusRow,
          },
          slots: { search: SearchTools(h, model, r) },
          onEmit: {
            RequestedOpen: ({ conversationId }) =>
              MailScreenMessage.RequestedOpenConversation({ conversationId }),
            DiscardedDrafts: ({ ids }) =>
              MailScreenMessage.DiscardedListDrafts({ ids }),
            FocusedRow: () => MailScreenMessage.FocusedListRow(),
            RequestedNewMessage: () => MailScreenMessage.RequestedNewMessage(),
          },
          fallback: () =>
            h.p
              .class("mx-list-msg")
              .children("The conversation list couldn't be shown."),
        }),
        ListSplitter(h),
        h.div
          .class("mx-reader-pane")
          .attrs({
            role: "region",
            "aria-label": "Reading pane",
            tabindex: "-1",
          })
          .onMount(KeepFocus({}))
          .children(
            r.conversationId !== null && r.mailbox
              ? ReaderOf(h, {
                  model,
                  r,
                  mailbox: r.mailbox,
                  conversationId: r.conversationId,
                  list: h.queries.list,
                  head: headOfResult(conversation),
                  userName: h.props.userName,
                  now: h.props.now,
                })
              : !reading &&
                  h.div
                    .class("mx-reader-empty")
                    .children(
                      h.span.class("empty-icon").children(Icon(h, Mail)),
                      h.p("Pick a conversation to read it here.")
                    )
          ),
        MailNotices(h, { key: "notices" }),
        r.mailbox &&
          SafetyDialogs(h, {
            key: `safety-${r.mailbox.id}`,
            props: {
              mailboxId: r.mailbox.id,
              address: r.mailbox.address,
              canSend: r.mailbox.canSend,
              conversationId: r.conversationId,
              match: r.location.search.match ?? "",
            },
            fallback: () => h.span.attr("hidden", ""),
          }),
        // Kept mounted: windows stay open (or minimized) while mail is read.
        ComposerDock(h, {
          key: "composer-dock",
          props: {
            compose: r.mailbox ? (r.location.search.compose ?? null) : null,
            mailbox: r.mailbox,
            mailboxes: r.mailboxes ?? [],
            source: model.composeSource,
            userName: h.props.userName,
            discarded: model.discardedDrafts,
          },
          onEmit: {
            ClosedCompose: ({ back }) =>
              MailScreenMessage.ClosedComposer({ back }),
            HeldCompose: ({ compose }) =>
              MailScreenMessage.HeldComposer({ compose }),
          },
          fallback: () => h.span.attr("hidden", ""),
        }),
        r.mailbox && r.location.search.preview
          ? PreviewOf(h, r.mailbox.id, r.location.search.preview, conversation)
          : null,
        r.mailbox && r.location.search.original
          ? OriginalSheet(h, {
              key: `original-${r.location.search.original}`,
              props: {
                mailboxId: r.mailbox.id,
                messageId: r.location.search.original,
                message: AsyncResult.isSuccess(conversation)
                  ? (conversation.value.items.find(
                      (item) => item.id === r.location.search.original
                    ) ?? null)
                  : null,
              },
              onEmit: {
                RequestedClose: () =>
                  MailScreenMessage.SteppedSearch({
                    key: "original",
                    value: null,
                  }),
              },
              fallback: () => h.span.attr("hidden", ""),
            })
          : null
      );
  },
});

type H = HtmlTypes.H<Msg>;

/**
 * The list's filters: "Results for “q”" while the finder's search filters
 * it (its × shows the folder again), and Unread.
 */
function SearchTools(h: H, model: MailScreenModel, r: Resolved) {
  const q = (r.location.search.q ?? "").trim();

  return [
    q !== "" &&
      h.span
        .class("mx-results")
        .children(
          Icon(h, Search),
          h.span.class("mx-results-q").children(`Results for “${q}”`),
          h.button
            .attrs({ type: "button", "aria-label": "Clear search" })
            .on("click", MailScreenMessage.ClickedClearSearch())
            .children(Icon(h, X))
        ),
  ];
}

function ReaderOf(
  h: H,
  {
    model,
    r,
    mailbox,
    conversationId,
    list,
    head,
    userName,
    now,
  }: {
    readonly model: MailScreenModel;
    readonly r: Resolved;
    readonly mailbox: NonNullable<Resolved["mailbox"]>;
    readonly conversationId: string;
    readonly list: AsyncResult.AsyncResult<
      Component.InfiniteData<typeof ListConversations>,
      MailError
    >;
    readonly head: ConversationPage | null;
    readonly userName: string;
    readonly now: number;
  }
) {
  const position = positionOf(kept(list), conversationId, model.place);

  return Reader(h, {
    key: `${mailbox.id}/${conversationId}`,
    props: {
      mailboxId: mailbox.id,
      conversationId,
      match: r.location.search.match ?? "",
      quote: r.location.search.quote === "1",
      panel: r.location.search.panel ?? null,
      folder: folderOfPage(head) ?? r.folder,
      canSend: mailbox.canSend,
      canOrganize: mailbox.canOrganize,
      folders: r.folders ?? [],
      hasPrevious: position.previous,
      hasNext: position.next,
      mailbox,
      userName,
      now,
      summary:
        rowsOfResult(list).find(
          (row) => row.conversationId === conversationId
        ) ?? null,
    },
    onEmit: {
      RequestedAct: ({ act: what }) =>
        MailScreenMessage.RequestedReaderAct({ act: what, move: null }),
      RequestedMove: ({ folderId, name }) =>
        MailScreenMessage.RequestedReaderAct({
          act: "restore",
          move: { folderId, name },
        }),
      RequestedClose: () => MailScreenMessage.RequestedCloseReader(),
      RequestedStep: ({ direction }) =>
        MailScreenMessage.RequestedReaderStep({ direction }),
      SawMessage: ({ messageId }) =>
        MailScreenMessage.SawReaderMessage({ messageId }),
      RequestedMarkUnread: ({ messageId }) =>
        MailScreenMessage.RequestedMarkReaderMessageUnread({ messageId }),
      SentElsewhere: ({ conversationId: other }) =>
        MailScreenMessage.SentReplyElsewhere({ conversationId: other }),
      RequestedOriginal: ({ messageId }) =>
        MailScreenMessage.SteppedSearch({ key: "original", value: messageId }),
      RequestedCompose: ({ kind, messageId }) =>
        MailScreenMessage.RequestedReaderCompose({ kind, messageId }),
      RequestedAttachmentPreview: ({ messageId, attachmentId }) =>
        MailScreenMessage.SteppedSearch({
          key: "preview",
          value: `${messageId}/${attachmentId}`,
        }),
      RequestedPanel: ({ panel }) =>
        MailScreenMessage.SteppedSearch({ key: "panel", value: panel }),
      RequestedModuleMessageAction: ({ actionId, messageId }) =>
        MailScreenMessage.RequestedReaderModuleAction({
          actionId,
          messageId,
          attachmentId: null,
        }),
      RequestedModuleAttachmentAction: ({
        actionId,
        messageId,
        attachmentId,
      }) =>
        MailScreenMessage.RequestedReaderModuleAction({
          actionId,
          messageId,
          attachmentId,
        }),
      RequestedMessageAction: ({ action, messageId }) =>
        MailScreenMessage.RequestedReaderMessageAction({ action, messageId }),
    },
    fallback: () =>
      h.p
        .class("mx-reader-empty")
        .children("This conversation couldn't be shown."),
  });
}

/** The preview dialog of an attachment of the open conversation. */
function PreviewOf(
  h: H,
  mailboxId: string,
  /** `?preview=`: `<message id>/<attachment id>`. */
  preview: string,
  conversation: AsyncResult.AsyncResult<
    Component.InfiniteData<typeof GetConversation>,
    MailError
  >
) {
  if (!AsyncResult.isSuccess(conversation)) return null;

  const [messageId = "", attachmentId = ""] = preview.split("/");

  const message = conversation.value.items.find(
    (item) => item.id === messageId
  );

  const attachment = message?.attachments.find(
    (item) => item.id === attachmentId
  );

  if (!attachment) return null;

  return AttachmentPreview(h, {
    key: `preview-${preview}`,
    props: {
      mailboxId,
      messageId,
      attachment,
      translationEnabled:
        conversation.value.pages[0]?.translationEnabled ?? false,
    },
    onEmit: {
      RequestedClose: () =>
        MailScreenMessage.SteppedSearch({ key: "preview", value: null }),
    },
    fallback: () => h.span.attr("hidden", ""),
  });
}

export const MailScreen = MailScreenNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      NavigateMail.layer,
      StepSearch.layer,
      PrefetchConversations.layer,
      RunModuleAction.layer,
      SetMessageRead.layer,
      Router.Back.layer
    ).pipe(Layer.provideMerge(MailDataLayer))
  ),
  // Sender safety's host, inside MailChanges: its notices go there.
  Component.provide([
    {
      provider: SafetyHost,
      props: (props: typeof MailScreenProps.Type) => ({
        path: props.path,
        search: props.search,
      }),
    },
    SafetyHostLayer.pipe(Layer.provideMerge(MailDataLayer)),
  ]),
  Component.provide([
    {
      provider: MailChanges,
      props: (props: typeof MailScreenProps.Type) => ({
        path: props.path,
        search: props.search,
        now: props.now,
        userId: props.userId,
        userName: props.userName,
      }),
    },
    Layer.mergeAll(...MailChangesLayer).pipe(Layer.provideMerge(MailDataLayer)),
  ])
);

export type { MailSearch };
