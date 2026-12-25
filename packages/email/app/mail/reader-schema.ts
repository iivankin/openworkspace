/** The reader's props, messages, events and Model. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import {
  ConversationSummary,
  Mailbox,
  MailFolder,
} from "../../shared/api/mail-schemas.ts";
import { ConversationAct } from "./changes.ts";
import { ReplyMode } from "./composer/opening.ts";

export const ReaderProps = Schema.Struct({
  mailboxId: Schema.String,
  conversationId: Schema.String,
  match: Schema.String,
  quote: Schema.Boolean,
  /** The open side panel (`email.messagePanels`, `?panel=`), or none. */
  panel: Schema.NullOr(Schema.String),
  /** The folder the conversation is in (where its actions act). */
  folder: Schema.String,
  canSend: Schema.Boolean,
  /** May change the mailbox's folders, rules and blocked or trusted senders. */
  canOrganize: Schema.Boolean,
  folders: Schema.Array(MailFolder),
  hasPrevious: Schema.Boolean,
  hasNext: Schema.Boolean,
  /** The mailbox, for the reply (its signature); null while the list loads. */
  mailbox: Schema.NullOr(Mailbox),
  userName: Schema.String,
  /** The time to the minute (epoch ms), for the messages' dates. */
  now: Schema.Number,
  /** The list's row for this conversation, drawn in place while it loads. */
  summary: Schema.NullOr(ConversationSummary),
});

export const ReaderMessage = UiSchema.TaggedEnum({
  ClickedMessageHeader: { id: Schema.String },
  ClickedMessageDetails: { id: Schema.String },
  ClickedToggleQuote: { id: Schema.String },
  ClickedLoadOlder: {},
  /** Loads a conversation that couldn't be opened again. */
  ClickedRetry: {},
  ClickedAct: { act: ConversationAct },
  ClickedClose: {},
  ClickedStep: { direction: Schema.Literals(["previous", "next"]) },
  /** `mode`: one of the message's reply actions; null for its default. */
  ClickedReply: { id: Schema.String, mode: Schema.NullOr(ReplyMode) },
  /** A reply to `id` opens under a fresh draft id. */
  MadeReplyDraftId: {
    id: Schema.String,
    mode: Schema.NullOr(ReplyMode),
    draftId: Schema.String,
  },
  SentElsewhere: { conversationId: Schema.String },
  SentHere: { messageId: Schema.String },
  ClosedReply: { draftId: Schema.String },
  /** The shown reply stayed when another asked for its place. */
  KeptReply: {},
  /** The page holds the draft of the reply started here. */
  SawSavedReply: { draftId: Schema.String },
  /** Another window saved the open reply: it opens again with that. */
  RequestedReplyReload: {},
  ClickedForward: { id: Schema.String },
  ClickedPreviewAttachment: { id: Schema.String, attachmentId: Schema.String },
  RequestedOpenMenu: { menu: Schema.String },
  RequestedCloseMenu: {},
  PickedMoveFolder: { value: Schema.String },
  PickedConversationAction: { value: Schema.String },
  PickedMessageAction: { id: Schema.String, value: Schema.String },
  SawMessage: { id: Schema.String },
  PressedOriginalShortcut: {},
  RequestedCancelDelete: {},
  /** Retry (failed) or Send again (unconfirmed) a message sent from here. */
  ClickedSendAgain: { id: Schema.String },
  ConfirmedSendAgain: {},
  RequestedCancelSendAgain: {},
  /** What the send said, as the toast says it. */
  FinishedSendAgain: {
    title: Schema.String,
    type: Schema.Literals(["success", "error", "warning"]),
  },
  PickedAttachmentAction: {
    id: Schema.String,
    attachmentId: Schema.String,
    value: Schema.String,
  },
  ClickedPanel: { panel: Schema.String },
  ClosedPanelSheet: {},
  ChangedViewport: { phone: Schema.Boolean },
  PickedTranslationLanguage: { id: Schema.String, language: Schema.String },
  ClickedShowOriginalLanguage: { id: Schema.String },
  ClickedRetryTranslation: { id: Schema.String },
});

export const ReaderEvents = UiSchema.TaggedEnum({
  RequestedAct: { act: ConversationAct },
  RequestedMove: {
    folderId: Schema.NullOr(Schema.String),
    name: Schema.String,
  },
  RequestedClose: {},
  RequestedStep: { direction: Schema.Literals(["previous", "next"]) },
  /** Shown long enough to count as read. */
  SawMessage: { messageId: Schema.String },
  /** Mark as unread from here: the message is unread again. */
  RequestedMarkUnread: { messageId: Schema.String },
  /** A reply went to another conversation (it was split off): that one opens. */
  SentElsewhere: { conversationId: Schema.String },
  RequestedOriginal: { messageId: Schema.String },
  /** Opens a side panel, or closes it (null): `?panel=`. */
  RequestedPanel: { panel: Schema.NullOr(Schema.String) },
  /** The composer opens on this message: reply, reply all or forward. */
  RequestedCompose: {
    kind: Schema.Literals(["reply", "forward"]),
    messageId: Schema.String,
  },
  /** The attachment preview (a dialog of its own). */
  RequestedAttachmentPreview: {
    messageId: Schema.String,
    attachmentId: Schema.String,
  },
  /** An entry of `senderSafetyEntries`. */
  RequestedMessageAction: { action: Schema.String, messageId: Schema.String },
  /** Another module's entry (`email.messageActions`), run by the screen. */
  RequestedModuleMessageAction: {
    actionId: Schema.String,
    messageId: Schema.String,
  },
  /** Another module's attachment entry (`email.attachmentActions`). */
  RequestedModuleAttachmentAction: {
    actionId: Schema.String,
    messageId: Schema.String,
    attachmentId: Schema.String,
  },
});

/**
 * The reply box's draft: to which message, under which draft id. `saved`:
 * the page holds it. `reopened`: back on the page from history, it may have
 * been saved since. `mode`: the reply action picked here; null for the
 * draft's own (or the message's default).
 */
export const Reply = Schema.Struct({
  messageId: Schema.String,
  draftId: Schema.String,
  saved: Schema.Boolean,
  reopened: Schema.Boolean,
  mode: Schema.NullOr(ReplyMode),
});

export type Reply = typeof Reply.Type;

export const ReaderModel = Schema.Struct({
  /*
   * The conversation's one reply draft is the page's (`replyDraft`). Kept
   * here is only what the page can't know yet, each part going once it
   * does or stops mattering: */
  /** A reply started here, until the page holds its draft. */
  startedReply: Schema.NullOr(
    Schema.Struct({
      messageId: Schema.String,
      draftId: Schema.String,
      /** The reply action it opens with; null for the message's default. */
      mode: Schema.NullOr(ReplyMode),
      /** Back on the page from history: it may have been saved, or closed, since. */
      reopened: Schema.Boolean,
    })
  ),
  /**
   * The last ask, from a Reply button or a message's menu, that the open
   * reply (draft `draftId`) switch to action `mode`: an ask, not the reply's
   * mode (the reply has its own picker, and a saved draft keeps its mode).
   * `asks` only grows, so each ask is heard; `reloads`: the reply's opening
   * it was made to (`replyReloads`), so a reload doesn't hear it again.
   */
  modeAsk: Schema.NullOr(
    Schema.Struct({
      draftId: Schema.String,
      mode: ReplyMode,
      asks: Schema.Number,
      reloads: Schema.Number,
    })
  ),
  /** The reply with draft `replacing` was asked to make way for one to message `next.id`. */
  makingWay: Schema.NullOr(
    Schema.Struct({
      replacing: Schema.String,
      next: Schema.Struct({
        id: Schema.String,
        mode: Schema.NullOr(ReplyMode),
      }),
    })
  ),
  /**
   * Just sent as `messageId`: its box (`reply`) keeps its place until the
   * message shows in the thread, so nothing above it moves.
   */
  sentReply: Schema.NullOr(
    Schema.Struct({ messageId: Schema.String, reply: Reply })
  ),
  /** A reply draft closed (or sent) here: the page's copy doesn't open again. */
  closedDraft: Schema.NullOr(Schema.String),
  /** Times the reply opened again with another window's save (part of its key). */
  replyReloads: Schema.Number,
  /** Asks to make way so far: only grows, so each ask is heard as new. */
  makeWayAsks: Schema.Number,
  /** Messages opened or closed by hand; the rest follow `defaultOpen`. */
  toggled: Schema.Array(Schema.String),
  quoteShown: Schema.Array(Schema.String),
  /** Messages whose details (every address, the date, the sender check) are shown. */
  details: Schema.Array(Schema.String),
  seen: Schema.Array(Schema.String),
  /**
   * Read messages shown open as the last one when a reply was sent here:
   * they stay open as it joins the thread below them, so the page above
   * the reply doesn't shrink and move.
   */
  kept: Schema.Array(Schema.String),
  menu: Schema.NullOr(Schema.String),
  confirmDelete: Schema.Boolean,
  /**
   * A message sent again: asked first when its first send may have gone
   * (`confirming`), then on its way (`sending`).
   */
  sendAgain: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      phase: Schema.Literals(["confirming", "sending"]),
    })
  ),
  /** A phone shows the open panel in a sheet, a wider screen beside the conversation. */
  phone: Schema.Boolean,
  /** Messages read in another language: which one, and whether the translation shows. */
  translations: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      language: Schema.String,
      shown: Schema.Boolean,
    })
  ),
});

export const toggle = (list: readonly string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

export function sender(message: {
  readonly fromName: string | null;
  readonly fromAddress: string;
}) {
  return message.fromName?.trim() || message.fromAddress;
}

export type ReaderPropsType = typeof ReaderProps.Type;

export type ReaderModelType = typeof ReaderModel.Type;

export type H = Html.H<typeof ReaderMessage.Type>;

export type TranslationEntry = ReaderModelType["translations"][number];

/**
 * What a message's body shows: its sanitized document (received mail rich
 * enough to need HTML, and anything sent from here), or its text. `null`
 * while the document is still being made safe.
 */
export type Body =
  | {
      readonly format: "document";
      readonly value: string;
      readonly hasHtmlQuote: boolean;
    }
  | { readonly format: "text"; readonly value: string }
  | null;
