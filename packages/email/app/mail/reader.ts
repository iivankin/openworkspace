import { Icon } from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiHttpApi } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChevronUp, Reply, RotateCw } from "lucide";

import { MailApi } from "../../shared/api/mail-api.ts";
import type { MessageDetail } from "../../shared/api/mail-schemas.ts";
import { MessageSecurity } from "../../shared/mail-authentication.ts";
import { baseSubject } from "../../shared/mail.ts";
import {
  GetConversation,
  kept,
  MailClient,
  MailDataLayer,
  MailTag,
  originalSourceUrl,
  SanitizeMessage,
  toMailError,
  TranslateMessage,
} from "./api.ts";
import type { MailError } from "./api.ts";
import { ConversationAct } from "./changes.ts";
import { toast } from "./composer/composer-protocol.ts";
import { Composer } from "./composer/composer.ts";
import {
  Opening,
  ReplyMode,
  ReplyPlan,
  replyToMismatchOf,
} from "./composer/opening.ts";
import { sentToast } from "./composer/send.ts";
import { fullDate } from "./format.ts";
import { headOfResult } from "./location.ts";
import { HoldReplyPlace, OpenAtTop } from "./reader-mounts.ts";
import { LinkDownloads, MessagePrinter, PrintPage } from "./reader-output.ts";
import {
  ReaderEvents,
  ReaderMessage,
  ReaderModel,
  ReaderProps,
  sender,
  toggle,
} from "./reader-schema.ts";
import type {
  Body,
  ReaderModelType,
  TranslationEntry,
} from "./reader-schema.ts";
import {
  canSendAgain,
  DeleteConfirm,
  LoadingView,
  MessageView,
  ReaderBar,
  replyLabel,
  SendAgainConfirm,
  AudienceChange,
  audienceChange,
  participantsOf,
  SidePanel,
} from "./reader-view.ts";
import { BROWSER_LANGUAGE } from "./translation.ts";

/** Prints one message (`PrintPage`) through the browser's print dialog. */
export class PrintMessage extends Command.Service<PrintMessage>()(
  "mail/PrintMessage",
  { args: PrintPage.fields }
) {
  static readonly layer = this.toLayer(
    MessagePrinter.useSync((printer) => (page) => printer.print(page))
  ).pipe(Layer.provide(MessagePrinter.layerBrowser));
}

/** POST /messages/:id/send-again: a message sent from here, sent once more. */
class SendMessageAgain extends UiHttpApi.CommandService<SendMessageAgain>()(
  "mail/SendMessageAgain",
  {
    api: MailApi,
    client: MailClient,
    group: "compose",
    endpoint: "sendAgain",
    invalidates: () => [MailTag],
  }
) {}

/**
 * What Retry or Send again does now: asks first when the message's first
 * send may have gone (sending again can deliver it twice), sends, or
 * nothing while another goes.
 */
function sendAgainStep(
  message: MessageDetail | undefined,
  model: ReaderModelType
) {
  if (!message || !canSendAgain(message) || model.sendAgain !== null) {
    return null;
  }

  return message.transportState === "unconfirmed" ? "confirm" : "send";
}

/** Sends message `id` again; the toast says how it went, as after Send. */
const sendAgainCommand = (mailboxId: string, id: string) =>
  SendMessageAgain.make({ params: { id }, query: { mailboxId } }).pipe(
    Command.match({
      onSuccess: (result) => {
        const said = sentToast(
          {
            ...result,
            conversationId: "",
            detached: false,
            externalizedAttachments: 0,
            bodyHtml: null,
          },
          "message"
        );

        return ReaderMessage.FinishedSendAgain({
          title: said.title,
          type: said.type,
        });
      },
      onFailure: (error) =>
        ReaderMessage.FinishedSendAgain({
          title: toMailError(error).message,
          type: "error",
        }),
    })
  );

/** Saves a file the app serves (a message's .eml) under its name. */
class DownloadFile extends Command.Service<DownloadFile>()(
  "mail/DownloadFile",
  { args: { href: Schema.String, filename: Schema.String } }
) {
  static readonly layer = this.toLayer(
    LinkDownloads.useSync(
      (downloads) =>
        ({ href, filename }) =>
          downloads.save(href, filename)
    )
  ).pipe(Layer.provide(LinkDownloads.layerBrowser));
}

/** A new draft's id, for a reply about to open. */
const MakeReplyDraftId = Command.make(
  "reader/MakeReplyDraftId",
  {
    args: { id: Schema.String, mode: Schema.NullOr(ReplyMode) },
  },
  ({ id, mode }) =>
    Effect.sync(() =>
      ReaderMessage.MadeReplyDraftId({
        id,
        mode,
        draftId: `drf_${crypto.randomUUID().replaceAll("-", "")}`,
      })
    )
);

/** Opens a reply to message `id` (`mode`: one of its reply actions, null for its default). */
const openReply = (id: string, mode: typeof ReplyMode.Type | null) =>
  MakeReplyDraftId.make({ id, mode });

/** Asks for a failed translation again. */
const RetryTranslation = Command.make(
  "mail/RetryTranslation",
  {
    args: {
      mailboxId: Schema.String,
      messageId: Schema.String,
      language: Schema.String,
      format: Schema.Literals(["document", "text"]),
      body: Schema.String,
    },
  },
  (args) => Effect.as(TranslateMessage.invalidate(args), Component.noop)
);

/** The thread oldest first, as pages hold it (newest page first, oldest message first in a page). */
/**
 * What the reply box at the end of the conversation answers: the latest
 * incoming message that can be answered, else the latest message that can
 * (your own sent mail, followed up), with its plan's default action. None
 * when nothing can be answered, such as mail whose sending wasn't confirmed.
 */
function replyTarget(thread: readonly MessageDetail[]) {
  const answerable = thread.flatMap((message) => {
    const plan = Schema.decodeUnknownOption(ReplyPlan)(message.replyPlan);

    if (plan._tag === "None") return [];

    const { actions, defaultMode } = plan.value;

    const action =
      actions.find((candidate) => candidate.mode === defaultMode) ?? actions[0];

    return action ? [{ message, action }] : [];
  });

  return (
    answerable.findLast(({ message }) => message.direction === "incoming") ??
    answerable.at(-1) ??
    null
  );
}

function threadOf(
  pages: readonly {
    readonly messages: readonly MessageDetail[];
    readonly pinnedMessageId: string | null;
  }[]
) {
  const head = pages[0];
  const pin = head?.pinnedMessageId ?? null;

  const thread = [...pages]
    .reverse()
    .flatMap((page) =>
      page === head && pin
        ? page.messages.filter((message) => message.id !== pin)
        : page.messages
    );

  const pinned =
    pin && !thread.some((message) => message.id === pin)
      ? head?.messages[0]
      : undefined;

  return pinned ? [pinned, ...thread] : thread;
}

/**
 * Open unless read and older: the match, unread mail and the latest. A
 * message read while on screen here (`seen`) stays as it opened.
 */
function defaultOpen(
  message: MessageDetail,
  index: number,
  count: number,
  match: string,
  model: { readonly seen: readonly string[]; readonly kept: readonly string[] }
) {
  return (
    message.id === match ||
    !message.isRead ||
    model.seen.includes(message.id) ||
    model.kept.includes(message.id) ||
    index === count - 1
  );
}

const withTranslation = (
  list: readonly TranslationEntry[],
  entry: TranslationEntry
) => [...list.filter((item) => item.id !== entry.id), entry];

/** The messages shown open, as the view draws them. */
function openMessages(
  thread: readonly MessageDetail[],
  model: ReaderModelType,
  match: string
) {
  return thread.filter(
    (message, index) =>
      defaultOpen(message, index, thread.length, match, model) !==
      model.toggled.includes(message.id)
  );
}

const sanitizeArgs = (mailboxId: string, message: MessageDetail) =>
  message.bodyHtml === null
    ? undefined
    : {
        mailboxId,
        messageId: message.id,
        html: message.bodyHtml,
        attachments: message.attachments,
        remoteTokens: message.remoteTokens,
      };

type Safe = {
  readonly srcDoc: string;
  readonly rich: boolean;
  readonly hasHtmlQuote: boolean;
};

function bodyOf(
  message: MessageDetail,
  safe: AsyncResult.AsyncResult<Safe, MailError> | undefined
) {
  const text = {
    format: "text" as const,
    value:
      message.bodyText ||
      (message.quotedText && !message.bodyHtml
        ? "No new text"
        : message.preview ||
          (message.attachments.length > 0
            ? "No text, only files."
            : "This message is empty.")),
  };

  if (message.bodyHtml === null || safe === undefined) return text;

  if (AsyncResult.isSuccess(safe)) {
    return (
      safe.value.rich || message.direction === "outgoing"
        ? {
            format: "document",
            value: safe.value.srcDoc,
            hasHtmlQuote: safe.value.hasHtmlQuote,
          }
        : text
    ) satisfies Body;
  }

  return AsyncResult.isFailure(safe) ? text : null;
}

/** The body as `TranslateMessage` takes it. */
function translateArgs(
  mailboxId: string,
  message: MessageDetail,
  language: string,
  body: Body
) {
  return body === null
    ? undefined
    : {
        mailboxId,
        messageId: message.id,
        language,
        format: body.format,
        body: body.value,
      };
}

function threadOfResult(
  result: AsyncResult.AsyncResult<
    { readonly pages: Parameters<typeof threadOf>[0] },
    unknown
  >
) {
  // The last answer, also kept by a refresh that failed, as the view shows.
  return Option.match(AsyncResult.value(result), {
    onNone: () => [],
    onSome: ({ pages }) => threadOf(pages),
  });
}

/** The conversation's name: its newest message's subject, without "Re:". */
const subjectOf = (thread: readonly { readonly subject: string }[]) =>
  baseSubject(thread.at(-1)?.subject ?? "") || "(no subject)";

export const ReaderNoDeps = Html.component({
  name: "Reader",
  props: ReaderProps,
  model: ReaderModel,
  message: ReaderMessage,
  events: ReaderEvents,
  queries: {
    conversation: {
      query: GetConversation,
      args: ({ props }) => ({
        mailboxId: props.mailboxId,
        conversationId: props.conversationId,
        match: props.match,
      }),
    },
    /** The open messages' HTML, made safe for their frames. */
    sanitized: {
      queryMany: SanitizeMessage,
      args: ({ props, model, queries }) =>
        openMessages(
          threadOfResult(queries.conversation),
          model,
          props.match
        ).flatMap((message) => {
          const args = sanitizeArgs(props.mailboxId, message);

          return args ? [args] : [];
        }),
    },
    /** The translations being shown. */
    translated: {
      queryMany: TranslateMessage,
      args: ({ props, model, queries }) => {
        const thread = threadOfResult(queries.conversation);

        return model.translations.flatMap((entry) => {
          const message = thread.find((item) => item.id === entry.id);

          if (!entry.shown || !message) return [];

          const safe = queries.sanitized.find(
            (row) => row.args.messageId === entry.id
          )?.result;

          const args = translateArgs(
            props.mailboxId,
            message,
            entry.language,
            bodyOf(message, safe)
          );

          return args ? [args] : [];
        });
      },
    },
  },
  restore: (model) => ({
    ...model,
    // Back from history: a reply may have been saved since, and nothing
    // waits for it any more.
    startedReply: model.startedReply && {
      ...model.startedReply,
      reopened: true,
    },
    makingWay: null,
    // Its reply opens again: an ask it already heard isn't heard twice.
    modeAsk: null,
    sentReply: model.sentReply && {
      ...model.sentReply,
      reply: { ...model.sentReply.reply, reopened: true },
    },
    menu: null,
    confirmDelete: false,
    sendAgain: null,
  }),
}).make({
  init: () => ({
    startedReply: null,
    modeAsk: null,
    makingWay: null,
    sentReply: null,
    closedDraft: null,
    replyReloads: 0,
    makeWayAsks: 0,
    toggled: [],
    details: [],
    quoteShown: [],
    seen: [],
    kept: [],
    menu: null,
    confirmDelete: false,
    sendAgain: null,
    translations: [],
    phone: false,
  }),
  update: {
    ClickedMessageHeader: ($, { id }) =>
      $.evolve({ toggled: (list) => toggle(list, id) }),
    ClickedMessageDetails: ($, { id }) =>
      $.evolve({ details: (list) => toggle(list, id) }),
    ClickedToggleQuote: ($, { id }) =>
      $.evolve({ quoteShown: (list) => toggle(list, id) }),
    ClickedLoadOlder: ($) => $.loadMore("conversation"),
    ClickedRetry: ($) => $.reset("conversation"),
    ClickedAct: ($, { act }) =>
      act === "deleteForever" && !$.model.confirmDelete
        ? $.evolve({ confirmDelete: true })
        : $.evolve({ confirmDelete: false }).emit(
            ReaderEvents.RequestedAct({ act })
          ),
    RequestedCancelDelete: ($) => $.evolve({ confirmDelete: false }),
    ClickedSendAgain: ($, { id }) => {
      const conversation = kept($.queries.conversation);

      const message = AsyncResult.isSuccess(conversation)
        ? conversation.value.items.find((item) => item.id === id)
        : undefined;

      const step = sendAgainStep(message, $.model);

      return step === "send"
        ? $.evolve({ menu: null, sendAgain: { id, phase: "sending" } }).run(
            sendAgainCommand($.props.mailboxId, id)
          )
        : $.evolve({
            menu: null,
            sendAgain:
              step === "confirm"
                ? { id, phase: "confirming" }
                : $.model.sendAgain,
          });
    },
    ConfirmedSendAgain: ($) =>
      $.model.sendAgain?.phase === "confirming"
        ? $.evolve({
            sendAgain: { id: $.model.sendAgain.id, phase: "sending" },
          }).run(sendAgainCommand($.props.mailboxId, $.model.sendAgain.id))
        : $.model,
    RequestedCancelSendAgain: ($) =>
      $.model.sendAgain?.phase === "confirming"
        ? $.evolve({ sendAgain: null })
        : $.model,
    FinishedSendAgain: ($, { title, type }) =>
      $.evolve({ sendAgain: null }).send(
        ToastProvider,
        toast("send-again", title, type)
      ),
    ClickedClose: ($) => $.emit(ReaderEvents.RequestedClose()),
    ClickedStep: ($, { direction }) =>
      $.emit(ReaderEvents.RequestedStep({ direction })),
    ClickedReply: ($, { id, mode }) => {
      const ask = askReply(
        $.model,
        $.queries.conversation,
        $.props.mailbox,
        id,
        mode
      );

      return ask === null ? $.run(openReply(id, mode)) : $.evolve(ask);
    },
    // It stays (Cancel, or it couldn't go): the reply waiting for it doesn't open.
    KeptReply: ($) => $.evolve({ makingWay: null }),
    MadeReplyDraftId: ($, { id, mode, draftId }) =>
      $.evolve({
        startedReply: { messageId: id, draftId, mode, reopened: false },
        makingWay: null,
        sentReply: null,
      }),
    // The page holds it now, and has the last word on it.
    SawSavedReply: ($, { draftId }) =>
      $.model.startedReply?.draftId === draftId
        ? $.evolve({ startedReply: null })
        : $.model,
    RequestedReplyReload: ($) => $.evolve({ replyReloads: (n) => n + 1 }),
    SentElsewhere: ($, { conversationId }) =>
      $.emit(ReaderEvents.SentElsewhere({ conversationId })),
    SentHere: ($, { messageId }) => {
      // Read messages open by default now (the last one) stay open: the
      // sent reply joins below them, and one collapsing then would shorten
      // the page and move the conversation.
      const stayOpen = openMessages(
        threadOfResult($.queries.conversation),
        $.model,
        $.props.match
      )
        .filter(
          (message) => message.isRead && !$.model.toggled.includes(message.id)
        )
        .map((message) => message.id);

      const box = replyBox($.model, $.queries.conversation, $.props.mailbox);

      return $.evolve({
        sentReply: box && { messageId, reply: box.reply },
        // Sent, its draft is gone: the page's copy may say otherwise a moment longer.
        startedReply: null,
        closedDraft: box ? box.reply.draftId : $.model.closedDraft,
        makingWay: null,
        kept: (list) => [...new Set([...list, ...stayOpen])],
      });
    },
    ClosedReply: ($, { draftId }) => {
      const { startedReply, makingWay } = $.model;

      const closed = $.evolve({
        closedDraft: draftId,
        startedReply: startedReply?.draftId === draftId ? null : startedReply,
      });

      // It made way for a reply to another message (a late word from a
      // reply already replaced changes nothing).
      return makingWay?.replacing === draftId
        ? closed
            .evolve({ makingWay: null })
            .run(openReply(makingWay.next.id, makingWay.next.mode))
        : closed;
    },
    ClickedForward: ($, { id }) =>
      $.emit(ReaderEvents.RequestedCompose({ kind: "forward", messageId: id })),
    ClickedPreviewAttachment: ($, { id, attachmentId }) =>
      $.emit(
        ReaderEvents.RequestedAttachmentPreview({
          messageId: id,
          attachmentId,
        })
      ),
    RequestedOpenMenu: ($, { menu }) => $.evolve({ menu }),
    RequestedCloseMenu: ($) => $.evolve({ menu: null }),
    PickedMoveFolder: ($, { value }) => {
      const folder = $.props.folders.find((item) => item.id === value);
      const name = value === "inbox" ? "Inbox" : (folder?.name ?? value);

      return $.evolve({ menu: null }).emit(
        ReaderEvents.RequestedMove({
          folderId: value === "inbox" ? null : value,
          name,
        })
      );
    },
    PickedConversationAction: ($, { value }) => {
      const next = $.evolve({ menu: null });

      return Schema.is(ConversationAct)(value)
        ? next.emit(ReaderEvents.RequestedAct({ act: value }))
        : next;
    },
    PickedMessageAction: ($, { id, value }) => {
      const next = $.evolve({ menu: null });
      const conversation = kept($.queries.conversation);

      const message = AsyncResult.isSuccess(conversation)
        ? conversation.value.items.find((item) => item.id === id)
        : undefined;

      const mode = Schema.decodeUnknownOption(ReplyMode)(
        value.startsWith("reply:") ? value.slice("reply:".length) : null
      );

      // The menu's replies go the way the Reply buttons do.
      const reply = (replyMode: typeof ReplyMode.Type | null) => {
        const ask = askReply(
          $.model,
          conversation,
          $.props.mailbox,
          id,
          replyMode
        );

        return ask === null
          ? next.run(openReply(id, replyMode))
          : next.evolve(ask);
      };

      if (mode._tag === "Some") return reply(mode.value);

      switch (value) {
        case "reply": {
          return reply(null);
        }

        case "forward": {
          return next.emit(
            ReaderEvents.RequestedCompose({ kind: "forward", messageId: id })
          );
        }

        case "original": {
          return next.emit(ReaderEvents.RequestedOriginal({ messageId: id }));
        }

        case "sendAgain": {
          const step = sendAgainStep(message, $.model);

          return step === "send"
            ? $.evolve({ menu: null, sendAgain: { id, phase: "sending" } }).run(
                sendAgainCommand($.props.mailboxId, id)
              )
            : step === "confirm"
              ? $.evolve({ menu: null, sendAgain: { id, phase: "confirming" } })
              : next;
        }

        case "markUnread": {
          // Seen here already: it stays unread while it is on screen.
          return $.evolve({
            menu: null,
            seen: (list) => (list.includes(id) ? list : [...list, id]),
          }).emit(ReaderEvents.RequestedMarkUnread({ messageId: id }));
        }

        case "print": {
          if (!message) return next;

          const base = bodyOf(
            message,
            $.queries.sanitized.find((row) => row.args.messageId === id)?.result
          );

          if (base === null) return next;

          const shown = $.model.translations.find(
            (item) => item.id === id && item.shown
          );

          const translated = shown
            ? $.queries.translated.find(
                (row) =>
                  row.args.messageId === id &&
                  row.args.language === shown.language
              )?.result
            : undefined;

          const shownBody =
            translated && AsyncResult.isSuccess(translated)
              ? translated.value
              : base.value;

          return next.run(
            PrintMessage.make({
              subject: message.subject || "(no subject)",
              rows: [
                [
                  "From",
                  message.fromName
                    ? `${message.fromName} <${message.fromAddress}>`
                    : message.fromAddress,
                ],
                ["To", message.toAddresses.join(", ")],
                ...(message.ccAddresses.length > 0
                  ? [["Cc", message.ccAddresses.join(", ")] as const]
                  : []),
                ["Date", fullDate(message.timelineAt)],
              ],
              format: base.format,
              body:
                base.format === "text" &&
                message.quotedText &&
                !message.bodyText
                  ? ""
                  : shownBody,
              quotedText:
                base.format === "text" || message.hasSeparateHtmlQuote
                  ? message.quotedText
                  : null,
            })
          );
        }

        case "download": {
          return next.run(
            DownloadFile.make({
              href: originalSourceUrl($.props.mailboxId, id),
              filename: `${id}.eml`,
            })
          );
        }

        case "translate": {
          const entry = $.model.translations.find((item) => item.id === id);

          return $.evolve({
            menu: null,
            translations: withTranslation($.model.translations, {
              id,
              language: entry?.language ?? BROWSER_LANGUAGE,
              shown: true,
            }),
          });
        }

        case "translateTo": {
          return $.evolve({ menu: `language:${id}` });
        }

        case "originalLanguage": {
          return $.evolve({
            menu: null,
            translations: $.model.translations.map((item) =>
              item.id === id ? { ...item, shown: false } : item
            ),
          });
        }

        default: {
          return value.startsWith("module:")
            ? next.emit(
                ReaderEvents.RequestedModuleMessageAction({
                  actionId: value.slice("module:".length),
                  messageId: id,
                })
              )
            : next.emit(
                ReaderEvents.RequestedMessageAction({
                  action: value,
                  messageId: id,
                })
              );
        }
      }
    },
    PickedAttachmentAction: ($, { id, attachmentId, value }) =>
      $.evolve({ menu: null }).emit(
        ReaderEvents.RequestedModuleAttachmentAction({
          actionId: value,
          messageId: id,
          attachmentId,
        })
      ),
    ClickedPanel: ($, { panel }) =>
      $.emit(
        ReaderEvents.RequestedPanel({
          panel: $.props.panel === panel ? null : panel,
        })
      ),
    ClosedPanelSheet: ($) =>
      $.emit(ReaderEvents.RequestedPanel({ panel: null })),
    ChangedViewport: ($, { phone }) => $.evolve({ phone }),
    SawMessage: ($, { id }) =>
      $.model.seen.includes(id)
        ? $.model
        : $.evolve({ seen: (list) => [...list, id] }).emit(
            ReaderEvents.SawMessage({ messageId: id })
          ),
    PickedTranslationLanguage: ($, { id, language }) =>
      $.evolve({
        menu: null,
        translations: withTranslation($.model.translations, {
          id,
          language,
          shown: true,
        }),
      }),
    ClickedShowOriginalLanguage: ($, { id }) =>
      $.evolve({
        translations: $.model.translations.map((item) =>
          item.id === id ? { ...item, shown: false } : item
        ),
      }),
    ClickedRetryTranslation: ($, { id }) => {
      const row = $.queries.translated.find(
        (item) => item.args.messageId === id
      );

      return row ? $.run(RetryTranslation.make(row.args)) : $.model;
    },
    PressedOriginalShortcut: ($) => {
      const conversation = kept($.queries.conversation);

      if (!AsyncResult.isSuccess(conversation)) return $.model;

      const last = threadOf(conversation.value.pages).findLast(
        (message) => message.hasOriginal
      );

      return last
        ? $.emit(ReaderEvents.RequestedOriginal({ messageId: last.id }))
        : $.model;
    },
  },
  subscriptions: ({ model, queries }) => [
    savedReplySubscription(model, queries.conversation),
    HtmlSubscription.onMediaQuery("(max-width: 760px)", (phone) =>
      ReaderMessage.ChangedViewport({ phone })
    ),
    HtmlSubscription.keySequences([
      // Cmd/Ctrl+Alt+U: the original of the newest received message.
      {
        key: "u",
        alt: true,
        mod: true,
        message: ReaderMessage.PressedOriginalShortcut(),
        whileTyping: true,
      },
      {
        key: "¨",
        alt: true,
        mod: true,
        message: ReaderMessage.PressedOriginalShortcut(),
        whileTyping: true,
      },
    ]),
  ],
  // In place of the folder's name, once it has loaded.
  head: ({ queries }) => {
    const conversation = kept(queries.conversation);

    return AsyncResult.isSuccess(conversation)
      ? [Head.title(subjectOf(threadOf(conversation.value.pages)))]
      : [];
  },
  view: (h, model) => {
    const { props } = h;

    return AsyncResult.match(kept(h.queries.conversation), {
      onInitial: () => LoadingView(h, props, model),
      onFailure: (failure) => {
        const error = AsyncResult.error(failure);

        const message =
          error._tag === "Some"
            ? error.value.message
            : "Couldn't load this conversation.";

        return h.section
          .class("mx-reader")
          .attr("aria-label", "Conversation")
          .children(
            ReaderBar(h, props, null, model),
            h.div.class("mx-doc").children(
              h.div
                .class("banner banner-warn")
                .attr("role", "alert")
                .children(
                  h.div.children(
                    h.b("Couldn't open this conversation"),
                    h.small(message)
                  ),
                  h.button
                    .class("btn btn-quiet btn-sm")
                    .attr("type", "button")
                    .on("click", ReaderMessage.ClickedRetry())
                    .children("Try again")
                )
            )
          );
      },
      onSuccess: ({ value }) => {
        const { pages } = value;
        // A loaded conversation has its first page.
        const head = pages[0];

        if (!head) {
          return h.section
            .class("mx-reader")
            .attr("aria-label", "Conversation");
        }

        const thread = threadOf(pages);
        const target = replyTarget(thread);

        const hasMore =
          value.more._tag === "Available" || value.more._tag === "Loading";

        return h.section
          .class("mx-reader")
          .attr("aria-label", "Conversation")
          .onMount(OpenAtTop({ id: props.conversationId }))
          .children(
            ReaderBar(h, props, head, model),
            SidePanel(h, props.mailboxId, props.panel, model.phone, thread),
            h.div.class("mx-doc").children(
              h.h1
                .class("mx-subject")
                .attr("dir", "auto")
                .children(subjectOf(thread)),
              hasMore &&
                h.button
                  .class("mx-older")
                  .attrs({ type: "button" })
                  .on("click", ReaderMessage.ClickedLoadOlder())
                  .children(Icon(h, ChevronUp), "Load earlier messages"),
              value.more._tag === "Failed" &&
                h.p
                  .class("mx-older-failed")
                  .attr("role", "alert")
                  .children(
                    h.span("Couldn't load earlier messages."),
                    h.button
                      .class("mx-older")
                      .attrs({ type: "button" })
                      .on("click", ReaderMessage.ClickedLoadOlder())
                      .children(Icon(h, RotateCw), "Retry earlier messages")
                  ),
              thread.flatMap((message, index) => {
                const searchQuote = props.quote && message.id === props.match;

                const body = bodyOf(
                  message,
                  h.queries.sanitized.find(
                    (row) => row.args.messageId === message.id
                  )?.result
                );

                const entry = model.translations.find(
                  (item) => item.id === message.id
                );

                const translated =
                  entry?.shown === true
                    ? h.queries.translated.find(
                        (row) =>
                          row.args.messageId === message.id &&
                          row.args.language === entry.language
                      )?.result
                    : undefined;

                // Compared with the last message that says who it went to.
                const previous = thread
                  .slice(0, index)
                  .findLast((earlier) => participantsOf(earlier) !== null);

                const change = previous && audienceChange(previous, message);

                const view = MessageView(h, {
                  message,
                  open:
                    defaultOpen(
                      message,
                      index,
                      thread.length,
                      props.match,
                      model
                    ) !== model.toggled.includes(message.id),
                  mailboxId: props.mailboxId,
                  quoteShown:
                    searchQuote !== model.quoteShown.includes(message.id),
                  focusQuote: searchQuote,
                  menu: model.menu,
                  seen: model.seen.includes(message.id),
                  detailsShown: model.details.includes(message.id),
                  shared: props.mailbox?.kind === "shared",
                  canSend: props.canSend,
                  canOrganize: props.canOrganize,
                  sendingAgain: model.sendAgain?.id === message.id,
                  body,
                  translationAvailable:
                    head.translationEnabled &&
                    Boolean(message.bodyText || message.bodyHtml),
                  translation: entry ?? null,
                  translated: translated ?? null,
                  now: props.now,
                });

                return change
                  ? [AudienceChange(h, message.id, change), view]
                  : [view];
              }),
              props.canSend &&
                h.div
                  .class("mx-reply-slot")
                  .attr("data-sent", model.sentReply?.messageId)
                  .onMount(HoldReplyPlace({}))
                  .children(
                    (() => {
                      const box = boxOf(model, thread, head, props.mailbox);

                      if (box === null) return null;

                      const { reply, source, plan } = box;

                      // The page's copy of this reply's saved draft, if any.
                      const saved = savedReplyDraft(head, reply.draftId);

                      return Composer(h, {
                        key: `reply-${reply.draftId}-${model.replyReloads}`,
                        props: {
                          id: reply.draftId,
                          presentation: "reply",
                          mailbox: box.mailbox,
                          mailboxes: [box.mailbox],
                          opening: Opening.Reply({
                            source: {
                              id: source.id,
                              conversationId: source.conversationId,
                              subject: source.subject,
                              fromAddress: source.fromAddress,
                              fromName: source.fromName,
                              preview: source.preview,
                              replyToMismatch: replyToMismatchOf(source),
                            },
                            plan,
                            mode:
                              reply.mode !== null &&
                              plan.actions.some(
                                (action) => action.mode === reply.mode
                              )
                                ? reply.mode
                                : plan.defaultMode,
                            saved: reply.saved,
                            reopened: reply.reopened,
                            // Opens with the page's copy, unasked.
                            ...(saved && { draft: saved }),
                          }),
                          ...(saved && { savedVersion: saved.version }),
                          // Only the reply asked hears it, once per opening.
                          ...(model.modeAsk?.draftId === reply.draftId &&
                            model.modeAsk.reloads === model.replyReloads &&
                            plan.actions.some(
                              (action) => action.mode === model.modeAsk?.mode
                            ) && {
                              modeAsk: {
                                mode: model.modeAsk.mode,
                                asks: model.modeAsk.asks,
                              },
                            }),
                          // Only the reply asked to make way hears it.
                          ...(model.makingWay?.replacing === reply.draftId && {
                            makeWay: model.makeWayAsks,
                          }),
                          userName: props.userName,
                          minimized: false,
                        },
                        onEmit: {
                          Closed: () =>
                            ReaderMessage.ClosedReply({
                              draftId: reply.draftId,
                            }),
                          Sent: ({ result }) =>
                            result.detached ||
                            result.conversationId !== props.conversationId
                              ? ReaderMessage.SentElsewhere({
                                  conversationId: result.conversationId,
                                })
                              : ReaderMessage.SentHere({
                                  messageId: result.messageId,
                                }),
                          HeldOpen: () => undefined,
                          RequestedReload: () =>
                            ReaderMessage.RequestedReplyReload(),
                          RequestedMinimize: () => undefined,
                          RequestedRestore: () => undefined,
                          ChangedSubject: () => undefined,
                          KeptDraft: () => ReaderMessage.KeptReply(),
                        },
                        fallback: () =>
                          h.p
                            .class("mx-reader-empty")
                            .children(
                              "The reply couldn't be shown. Your draft is kept in Drafts."
                            ),
                      });
                    })() ??
                      (target &&
                        h.button
                          .class("mx-reply-box")
                          .attrs({
                            type: "button",
                            "aria-label": replyLabel(target.action),
                          })
                          .on(
                            "click",
                            ReaderMessage.ClickedReply({
                              id: target.message.id,
                              mode: target.action.mode,
                            })
                          )
                          .children(
                            Icon(h, Reply),
                            target.action.mode === "reply"
                              ? `Reply to ${sender(target.message)}`
                              : replyLabel(target.action)
                          ))
                  )
            ),
            DeleteConfirm(h, model.confirmDelete),
            SendAgainConfirm(h, model.sendAgain?.phase === "confirming")
          );
      },
    });
  },
});

const ReplySource = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  subject: Schema.String,
  fromAddress: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  preview: Schema.String,
  security: Schema.optionalKey(Schema.NullOr(MessageSecurity)),
  replyPlan: Schema.optionalKey(Schema.Unknown),
});

/** The page's saved reply's message when it isn't loaded with the page. */
function replySourceOf(
  head: { readonly replyDraftSource?: unknown },
  messageId: string
) {
  const source = Schema.decodeUnknownOption(ReplySource)(head.replyDraftSource);

  return source._tag === "Some" && source.value.id === messageId
    ? source.value
    : undefined;
}

const SavedReplyVersion = Schema.Struct({
  id: Schema.String,
  version: Schema.Number,
});

function savedReplyDraft(
  head: { readonly replyDraft?: unknown },
  draftId: string
) {
  const draft = head.replyDraft;

  return Schema.is(SavedReplyVersion)(draft) && draft.id === draftId
    ? draft
    : null;
}

const isSavedReply = Schema.is(
  Schema.Struct({
    id: Schema.String,
    sourceEmailId: Schema.String,
    replyMode: Schema.optionalKey(Schema.Unknown),
  })
);

type ConversationResult = AsyncResult.AsyncResult<
  {
    readonly pages: Parameters<typeof threadOf>[0] &
      readonly {
        readonly replyDraft?: unknown;
        readonly replyDraftSource?: unknown;
      }[];
  },
  unknown
>;

/**
 * Once the page holds the reply started here, it has the last word on it
 * (discarded or sent elsewhere, the box goes): the reader stops keeping it.
 */
function savedReplySubscription(
  model: typeof ReaderModel.Type,
  result: ConversationResult
) {
  const saved = savedReplyId(result);

  return (
    saved !== null &&
    model.startedReply?.draftId === saved &&
    Subscription.make("saved-reply", saved, () =>
      Stream.make(ReaderMessage.SawSavedReply({ draftId: saved }))
    )
  );
}

/** The id of the page's saved reply draft, if it has one. */
function savedReplyId(result: ConversationResult) {
  const draft = headOfResult(result)?.replyDraft;

  return isSavedReply(draft) ? draft.id : null;
}

/**
 * The reply in the box: a sent one until its message shows in the thread,
 * else one started here that the page doesn't hold yet (its text is only
 * here, even when another window's reply took the conversation's place),
 * else the page's saved draft, unless closed here. Once the page holds a
 * reply, it has the last word: discarded or sent elsewhere, it goes from
 * the page, and so from the box.
 */
function replyOf(
  model: typeof ReaderModel.Type,
  thread: readonly { readonly id: string }[],
  head: { readonly replyDraft?: unknown }
) {
  const { sentReply, startedReply } = model;

  if (
    sentReply &&
    !thread.some((message) => message.id === sentReply.messageId)
  ) {
    return { ...sentReply.reply, sent: true };
  }

  const draft = head.replyDraft;

  if (startedReply) return { ...startedReply, saved: false, sent: false };

  // A saved draft's mode is the one saved with it.
  return isSavedReply(draft) && draft.id !== model.closedDraft
    ? {
        messageId: draft.sourceEmailId,
        draftId: draft.id,
        saved: true,
        reopened: false,
        mode: Option.getOrNull(
          Schema.decodeUnknownOption(ReplyMode)(draft.replyMode)
        ),
        sent: false,
      }
    : null;
}

/**
 * The reply box, when it can show: its reply, the message it answers (a
 * saved reply's may be on an earlier page: the page names it,
 * `replyDraftSource`) and that message's plan. Its view and the Reply
 * buttons both go by it.
 */
function boxOf(
  model: typeof ReaderModel.Type,
  thread: readonly MessageDetail[],
  head: { readonly replyDraft?: unknown; readonly replyDraftSource?: unknown },
  mailbox: (typeof ReaderProps.Type)["mailbox"]
) {
  const reply = replyOf(model, thread, head);

  if (reply === null || mailbox === null) return null;

  const source =
    thread.find((message) => message.id === reply.messageId) ??
    replySourceOf(head, reply.messageId);

  const plan =
    source && Schema.decodeUnknownOption(ReplyPlan)(source.replyPlan);

  return source && plan && Option.isSome(plan)
    ? { reply, source, plan: plan.value, mailbox }
    : null;
}

/** The reply box as the handlers see it (as the view does: the loaded conversation). */
function replyBox(
  model: typeof ReaderModel.Type,
  result: ConversationResult,
  mailbox: (typeof ReaderProps.Type)["mailbox"]
) {
  const head = headOfResult(result);

  return head ? boxOf(model, threadOfResult(result), head, mailbox) : null;
}

/**
 * Asking for a reply to message `id`: null opens a new one (nothing in the
 * box, or a reply just sent). A reply shown for it switches to the action
 * picked; one shown for another message is asked to make way first, as the
 * conversation keeps one reply draft.
 */
function askReply(
  model: typeof ReaderModel.Type,
  result: ConversationResult,
  mailbox: (typeof ReaderProps.Type)["mailbox"],
  id: string,
  mode: typeof ReplyMode.Type | null
) {
  const box = replyBox(model, result, mailbox);

  if (box === null || box.reply.sent) return null;

  const { draftId, messageId } = box.reply;

  if (messageId === id) {
    return mode === null
      ? {}
      : {
          modeAsk: {
            draftId,
            mode,
            asks: (model.modeAsk?.asks ?? 0) + 1,
            reloads: model.replyReloads,
          },
        };
  }

  return {
    makingWay: { replacing: draftId, next: { id, mode } },
    makeWayAsks: model.makeWayAsks + 1,
  };
}

export const Reader = ReaderNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      PrintMessage.layer,
      DownloadFile.layer,
      SendMessageAgain.layer
    ).pipe(Layer.provideMerge(MailDataLayer))
  )
);
