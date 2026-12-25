/** The reader's parts: its bar, the side panel, the loading view and a message. */
import {
  ConfirmDialog,
  Icon,
  linkedText,
  moduleExtensions,
} from "@open-workspace/core/ui";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Mount } from "effect/ui";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Download,
  Ellipsis,
  FileText,
  Folder,
  Forward,
  FolderInput,
  Globe,
  Inbox,
  Languages,
  LoaderCircle,
  Mail,
  MailOpen,
  Paperclip,
  Printer,
  Reply,
  ReplyAll,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide";

import type {
  MessageAttachment,
  MessageDetail,
} from "../../shared/api/mail-schemas.ts";
import { attachmentPreview } from "../../shared/attachment-preview.ts";
import { baseSubject } from "../../shared/mail.ts";
import type {} from "../slots.ts";
import { MESSAGE_PAGE_SIZE } from "./api.ts";
import type { MailError } from "./api.ts";
import { conversationActionsIn } from "./changes.ts";
import { ReplyPlan } from "./composer/opening.ts";
import type { ReplyAction } from "./composer/opening.ts";
import { DeliveryStatus } from "./delivery-status.ts";
import { MailDialog } from "./dialog.ts";
import { entryLabel } from "./extensions.ts";
import {
  fileKind,
  formatBytes,
  fullDate,
  listFormat,
  messageTime,
  orderedFolders,
  tintOf,
} from "./format.ts";
import { ShowMessageHtml } from "./message-frame.ts";
import { verdictCopy } from "./original-message.ts";
import { OpenAtTop, WatchRead } from "./reader-mounts.ts";
import { ReaderMessage, sender } from "./reader-schema.ts";
import type {
  Body,
  H,
  ReaderModelType,
  ReaderPropsType,
  TranslationEntry,
} from "./reader-schema.ts";
import { senderFace } from "./sender-face.ts";
import { senderSafetyEntries, senderSafetyPanel } from "./sender-safety.ts";
import {
  BROWSER_LANGUAGE,
  languageChoices,
  languageName,
} from "./translation.ts";
import { ActionMenu, IconButton, MailToolbar } from "./ui.ts";
import type { ToolSlot } from "./ui.ts";

/** A reply action's name: Reply, Reply all, Reply to list, Follow up. */
export function replyLabel(action: ReplyAction | undefined) {
  switch (action?.mode) {
    case "reply_all": {
      return "Reply all";
    }

    case "reply_list": {
      return "Reply to list";
    }

    case "continue": {
      return "Follow up";
    }

    default: {
      return "Reply";
    }
  }
}

export const DeleteConfirm = (h: H, open: boolean) =>
  ConfirmDialog(h, {
    key: "delete-forever",
    open,
    title: "Delete permanently?",
    detail:
      "This conversation will be deleted for everyone who reads this mailbox. This can't be undone.",
    confirm: "Delete permanently",
    danger: true,
    onConfirm: ReaderMessage.ClickedAct({ act: "deleteForever" }),
    onCancel: ReaderMessage.RequestedCancelDelete(),
  });

/** Sending again a message whose first send may have gone. */
export const SendAgainConfirm = (h: H, open: boolean) =>
  ConfirmDialog(h, {
    key: "send-again",
    open,
    title: "Send this message again?",
    detail:
      "The first attempt was never confirmed, so it may already have been delivered. Sending again can deliver a duplicate.",
    confirm: "Send again",
    onConfirm: ReaderMessage.ConfirmedSendAgain(),
    onCancel: ReaderMessage.RequestedCancelSendAgain(),
  });

/** A message sent from here that didn't go, or may not have: it can be sent again. */
export const canSendAgain = (
  message: Pick<MessageDetail, "direction" | "transportState">
) =>
  message.direction === "outgoing" &&
  (message.transportState === "failed" ||
    message.transportState === "unconfirmed");

/** Under a message that didn't go: what happened, and Retry or Send again. */
function SendAgainNotice(h: H, message: MessageDetail, sending: boolean) {
  const failed = message.transportState === "failed";

  return h.p
    .key("send-again")
    .class("mx-send-again", failed ? "is-failed" : "is-unconfirmed")
    .children(
      Icon(h, CircleAlert),
      h.span(
        failed
          ? message.transportError || "This message could not be sent."
          : "Submission was not confirmed. Sending again may deliver a duplicate."
      ),
      h.button
        .class("mx-safety-link")
        .attr("type", "button")
        .disabled(sending)
        .on("click", ReaderMessage.ClickedSendAgain({ id: message.id }))
        .children(sending ? "Sending…" : failed ? "Retry" : "Send again")
    );
}

export function ReaderBar(
  h: H,
  props: ReaderPropsType,
  head: {
    readonly unreadCount: number;
    readonly hasIncoming: boolean;
    readonly mailboxState: string;
  } | null,
  model: ReaderModelType
) {
  const actions = conversationActionsIn(props.folder);

  const moveTargets = [
    { value: "inbox", label: "Inbox", icon: Inbox },
    ...orderedFolders(props.folders)
      .filter(
        (folder) => folder.kind === "custom" && folder.id !== props.folder
      )
      .map((folder) => ({
        value: folder.id,
        label: folder.name,
        icon: Folder,
      })),
  ].filter((item) => item.value !== props.folder);

  const more = [
    ...(actions.report && head?.hasIncoming
      ? [{ value: "report", label: "Report spam", icon: ShieldAlert }]
      : []),
    ...(head && head.unreadCount > 0
      ? [{ value: "markRead", label: "Mark as read", icon: MailOpen }]
      : []),
  ];

  const button = (
    value: string,
    options: Omit<
      Parameters<typeof IconButton<typeof ReaderMessage.Type>>[1],
      "tool"
    >
  ) => ({
    value,
    disabled: options.disabled === true,
    draw: (tool: ToolSlot) => IconButton(h, { ...options, tool }),
  });

  return MailToolbar(h, {
    key: "reader-bar",
    label: "Conversation actions",
    class: "mx-reader-bar",
    tools: [
      button("back", {
        label: "Back to list",
        icon: ArrowLeft,
        onPress: ReaderMessage.ClickedClose(),
      }),
      actions.archive &&
        button("archive", {
          label: "Archive conversation",
          icon: Archive,
          text: "Archive",
          onPress: ReaderMessage.ClickedAct({ act: "archive" }),
        }),
      actions.restore &&
        button("restore", {
          label: "Move conversation to Inbox",
          icon: ArchiveRestore,
          text: "Move to Inbox",
          onPress: ReaderMessage.ClickedAct({ act: "restore" }),
        }),
      actions.notSpam &&
        button("not-spam", {
          label: "Not spam",
          icon: ShieldCheck,
          text: "Not spam",
          onPress: ReaderMessage.ClickedAct({ act: "notSpam" }),
        }),
      actions.trash &&
        button("trash", {
          label: "Move conversation to trash",
          icon: Trash2,
          onPress: ReaderMessage.ClickedAct({ act: "trash" }),
        }),
      actions.deleteForever &&
        props.canSend &&
        button("delete-forever", {
          label: "Delete conversation permanently",
          icon: Trash2,
          text: "Delete forever",
          danger: true,
          onPress: ReaderMessage.ClickedAct({ act: "deleteForever" }),
        }),
      moveTargets.length > 0 && {
        value: "move",
        draw: (tool: ToolSlot) =>
          ActionMenu(h, {
            key: "move",
            open: model.menu === "move",
            label: "Move to folder",
            icon: FolderInput,
            heading: "Move to",
            items: moveTargets,
            tool,
            onOpen: ReaderMessage.RequestedOpenMenu({ menu: "move" }),
            onClose: ReaderMessage.RequestedCloseMenu(),
            onPick: (value) => ReaderMessage.PickedMoveFolder({ value }),
          }),
      },
      head?.hasIncoming === true &&
        button("mark-unread", {
          label: "Mark conversation as unread",
          icon: Mail,
          onPress: ReaderMessage.ClickedAct({ act: "markUnread" }),
        }),
      more.length > 0 && {
        value: "more",
        draw: (tool: ToolSlot) =>
          ActionMenu(h, {
            key: "more",
            open: model.menu === "conversation",
            label: "More conversation actions",
            icon: Ellipsis,
            items: more,
            tool,
            onOpen: ReaderMessage.RequestedOpenMenu({ menu: "conversation" }),
            onClose: ReaderMessage.RequestedCloseMenu(),
            onPick: (value) =>
              ReaderMessage.PickedConversationAction({ value }),
          }),
      },
      { content: h.span.class("mx-grow") },
      ...moduleExtensions("email.messagePanels").map((panel) =>
        button(`panel-${panel.id}`, {
          label: panel.label,
          icon: panel.icon,
          pressed: props.panel === panel.id,
          onPress: ReaderMessage.ClickedPanel({ panel: panel.id }),
        })
      ),
      button("previous", {
        label: "Previous conversation",
        icon: ChevronUp,
        disabled: !props.hasPrevious,
        onPress: ReaderMessage.ClickedStep({ direction: "previous" }),
      }),
      button("next", {
        label: "Next conversation",
        icon: ChevronDown,
        disabled: !props.hasNext,
        onPress: ReaderMessage.ClickedStep({ direction: "next" }),
      }),
      {
        value: "close",
        draw: (tool: ToolSlot) =>
          h.span.class("mx-close").children(
            IconButton(h, {
              label: "Close reading pane",
              icon: X,
              tool,
              onPress: ReaderMessage.ClickedClose(),
            })
          ),
      },
    ],
  });
}

function recipientsLine(message: {
  readonly toAddresses: readonly string[];
  readonly ccAddresses: readonly string[];
}) {
  const to = [...message.toAddresses, ...message.ccAddresses];

  if (to.length === 0) return "";

  return `to ${to.length > 3 ? `${to.slice(0, 3).join(", ")} +${to.length - 3}` : to.join(", ")}`;
}

function attachmentHref(
  mailboxId: string,
  messageId: string,
  attachment: MessageAttachment
) {
  return `/api/mail/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}?mailboxId=${encodeURIComponent(mailboxId)}`;
}

const mediaType = (contentType: string) =>
  (contentType.split(";")[0] ?? "").trim().toLowerCase();

const isCalendarFile = (file: MessageAttachment) =>
  ["text/calendar", "application/ics"].includes(mediaType(file.contentType));

/** An invitation comes as a nameless part of the text (stored as "attachment") and again as a file: only the file is listed. */
const repeatsInvitation = (
  file: MessageAttachment,
  all: readonly MessageAttachment[]
) =>
  file.filename === "attachment" &&
  isCalendarFile(file) &&
  all.some((other) => other.filename !== "attachment" && isCalendarFile(other));

/** Other modules' cards: for a message's parts, each once for its first part (`email.messageCards`), then those on every message (`email.everyMessageCards`). */
function messageCards(h: H, mailboxId: string, message: MessageDetail) {
  const target = { mailboxId, messageId: message.id };

  const forParts = moduleExtensions("email.messageCards").flatMap((card) => {
    const part = message.attachments.find((item) =>
      card.contentTypes.includes(mediaType(item.contentType))
    );

    return part === undefined
      ? []
      : [
          h.div
            .key(`card-${card.id}`)
            .class("mx-card")
            .children(
              card.view(h, {
                ...target,
                part: {
                  id: part.id,
                  contentType: mediaType(part.contentType),
                  filename: part.filename,
                  url: attachmentHref(mailboxId, message.id, part),
                },
              })
            ),
        ];
  });

  return [
    ...forParts,
    ...moduleExtensions("email.everyMessageCards").map((card) =>
      h.div
        .key(`every-card-${card.id}`)
        .class("mx-card")
        .children(
          card.view(h, {
            ...target,
            receivedAt:
              message.direction === "incoming" ? message.timelineAt : null,
          })
        )
    ),
  ];
}

/** The open side panel (`email.messagePanels`): about the latest incoming message's sender, else the latest message's. */
export function SidePanel(
  h: H,
  mailboxId: string,
  open: string | null,
  phone: boolean,
  thread: readonly MessageDetail[]
) {
  const panel = moduleExtensions("email.messagePanels").find(
    (item) => item.id === open
  );

  const about =
    thread.findLast((message) => message.direction === "incoming") ??
    thread.at(-1);

  if (!panel || !about) return null;

  const body = panel.view(h, {
    mailboxId,
    messageId: about.id,
    conversationId: about.conversationId,
    from: { name: about.fromName, address: about.fromAddress },
  });

  // A phone has no room beside the conversation: a sheet over it, closed with Esc.
  if (phone) {
    return MailDialog(h, {
      key: `panel-${panel.id}`,
      open: true,
      title: panel.label,
      onClose: ReaderMessage.ClosedPanelSheet(),
      body: h.div.class("mx-side-body").children(body),
    });
  }

  return h.aside
    .class("mx-side")
    .attr("aria-label", panel.label)
    .children(
      h.header.class("mx-side-head").children(
        Icon(h, panel.icon),
        h.h2(panel.label),
        IconButton(h, {
          label: `Close ${panel.label}`,
          icon: X,
          onPress: ReaderMessage.ClickedPanel({ panel: panel.id }),
        })
      ),
      h.div.class("mx-side-body").children(body)
    );
}

/** Above a message's body while it is translated, being translated, or its language is being picked. */
function TranslationBar(
  h: H,
  options: {
    readonly id: string;
    readonly language: string;
    readonly picking: boolean;
    readonly result: AsyncResult.AsyncResult<string, MailError> | null;
  }
) {
  const name = languageName(options.language);

  const failed =
    options.result !== null && AsyncResult.isFailure(options.result)
      ? AsyncResult.error(options.result)
      : null;

  const pending =
    options.result !== null &&
    (AsyncResult.isInitial(options.result) || options.result.waiting);

  const picker = ActionMenu(h, {
    key: `language-${options.id}`,
    open: options.picking,
    label: `Translation language: ${name}`,
    icon: Globe,
    text: name,
    triggerClass: "mx-lang-btn",
    heading: "Translation language",
    items: languageChoices(options.language).map((code) => ({
      value: code,
      label: languageName(code),
    })),
    onOpen: ReaderMessage.RequestedOpenMenu({ menu: `language:${options.id}` }),
    onClose: ReaderMessage.RequestedCloseMenu(),
    onPick: (language) =>
      ReaderMessage.PickedTranslationLanguage({ id: options.id, language }),
  });

  const showOriginal = h.button
    .class("mx-link-btn")
    .attr("type", "button")
    .on("click", ReaderMessage.ClickedShowOriginalLanguage({ id: options.id }))
    .children("Show original");

  if (failed !== null) {
    return h.div
      .class("mx-translation warn")
      .attr("role", "alert")
      .children(
        Icon(h, Languages),
        h.span
          .class("mx-translation-text")
          .children(
            failed._tag === "Some"
              ? failed.value.message
              : "Could not translate this message"
          ),
        h.button
          .class("mx-link-btn")
          .attr("type", "button")
          .on(
            "click",
            ReaderMessage.ClickedRetryTranslation({ id: options.id })
          )
          .children("Try again"),
        showOriginal
      );
  }

  return h.div
    .class("mx-translation")
    .attr("role", "status")
    .children(
      pending
        ? h.span.class("mx-spin").children(Icon(h, LoaderCircle))
        : Icon(h, Languages),
      h.span
        .class("mx-translation-text")
        .children(
          options.result === null
            ? "Translate to"
            : pending
              ? `Translating to ${name}…`
              : "Translated to"
        ),
      (options.result === null || !pending) && picker,
      options.result !== null && !pending && showOriginal
    );
}

/**
 * The conversation while it loads, in the reader's own layout: the subject,
 * a place for each older message the first page shows, and the latest
 * message's header filled from the list's row, so nothing moves as the
 * conversation arrives.
 */
export function LoadingView(
  h: H,
  props: ReaderPropsType,
  model: ReaderModelType
) {
  // A Drafts row is the draft, not the conversation's latest message.
  const row = props.summary?.draftId === null ? props.summary : null;
  // The first page holds the latest messages; older read ones show closed.
  const older = row ? Math.min(row.messageCount, MESSAGE_PAGE_SIZE) - 1 : 0;

  const olderUnread = row
    ? Math.min(
        older,
        Math.max(row.unreadCount - (row.direction === "incoming" ? 1 : 0), 0)
      )
    : 0;

  const skeleton = h.div
    .class("mx-body-skel")
    .attr("aria-hidden", "true")
    .children(
      h.div.class("mx-skel"),
      h.div.class("mx-skel"),
      h.div.class("mx-skel mx-skel-short")
    );

  const placeholder = (open: boolean) =>
    open
      ? h.div
          .class("mx-msg")
          .attr("aria-hidden", "true")
          .children(
            h.div
              .class("mx-msg-head")
              .children(
                h.span.class("mx-face mx-face-skel"),
                h.div.class("mx-skel mx-skel-who")
              ),
            skeleton
          )
      : h.div
          .class("mx-msg mx-msg-closed")
          .attr("aria-hidden", "true")
          .children(
            h.div
              .class("mx-msg-peek")
              .children(
                h.span.class("mx-face mx-face-skel"),
                h.div.class("mx-skel mx-skel-who")
              )
          );

  const latest = () => {
    if (!row) return placeholder(true);
    const name = sender(row);
    const tint = tintOf(row.fromAddress);

    return h.div.class("mx-msg").children(
      h.div.class("mx-msg-head").children(
        h.span
          .class("mx-face")
          .style({ background: tint.background, color: tint.color })
          .attr("aria-hidden", "true")
          .children(...senderFace(h, name, row.senderLogoUrl)),
        // Laid out as the loaded header is, so nothing moves when it comes.
        h.div.class("mx-msg-who").children(
          h.span.class("mx-who-line").children(
            h.span.class("mx-who-name").children(
              h.b(
                // The name on its own, apart from the address.
                h.span(name),
                row.fromName
                  ? h.span.class("mx-addr").children(` <${row.fromAddress}>`)
                  : null
              )
            )
          ),
          h.span
            .class("mx-who-to")
            .children(h.small(recipientsLine(row) || "Details"))
        ),
        h.time
          .attr("title", fullDate(row.timelineAt))
          .children(messageTime(row.timelineAt, new Date(props.now))),
        // Where Reply and More actions go (34px buttons, 10px apart).
        h.span
          .class("mx-actions-skel")
          .style({ width: props.canSend ? "78px" : "34px" })
          .attr("aria-hidden", "true")
      ),
      skeleton
    );
  };

  return h.section
    .class("mx-reader")
    .attrs({ "aria-label": "Loading conversation", "aria-busy": "true" })
    .onMount(OpenAtTop({ id: props.conversationId }))
    .children(
      ReaderBar(h, props, null, model),
      h.div.class("mx-doc").children(
        row
          ? h.h1
              .class("mx-subject")
              .attr("dir", "auto")
              .children(baseSubject(row.subject) || "(no subject)")
          : h.div.class("mx-skel mx-skel-title"),
        Array.from({ length: older }, (_, index) =>
          placeholder(index >= older - olderUnread)
        ),
        latest()
      )
    );
}

/**
 * What the sender line says besides the name: your own mail, the service
 * that sent it for the sender's domain, mail from outside the organization,
 * and a first message from an address (unless a warning says more).
 */
function SenderBadges(h: H, message: MessageDetail, shared: boolean) {
  const { security } = message;
  const own = message.direction === "outgoing";

  const badge = (text: string, hint: string | null, tone: string) =>
    h.span
      .class("mx-badge", tone)
      .attrs(hint === null ? {} : { "data-hint": hint, title: hint })
      .children(text);

  return [
    // A shared mailbox's mail is from it: anyone who may send could have written it.
    own && !shared && badge("You", null, "is-own"),
    security?.via &&
      badge(
        `via ${security.via}`,
        `Sent through ${security.via} on behalf of ${security.fromDomain ?? message.fromAddress}`,
        "is-via"
      ),
    security?.external &&
      !own &&
      badge("External", "This sender is outside your organization", "is-plain"),
    security?.firstTimeSender &&
      !own &&
      security.warnings.length === 0 &&
      badge(
        "New sender",
        "This is the first message from this address, and this mailbox has never written to it",
        "is-new"
      ),
  ];
}

/** The sender check in a word, and who signed or forwarded the message. */
function securityLine(message: MessageDetail) {
  const { security } = message;

  if (!security || security.verdict === "unavailable") return null;

  const verdict = verdictCopy[security.verdict];

  // An authentic signature on mail forwarded from someone else's account is no reassurance.
  const forwarded = security.warnings.some(
    (warning) => warning.kind === "addressed_elsewhere"
  );

  return {
    title:
      forwarded && security.verdict === "verified"
        ? "Signed, but forwarded"
        : verdict.title,
    tone: forwarded ? "warn" : verdict.tone,
    extra: [
      security.signedBy && `signed by ${security.signedBy}`,
      security.forwardedVia && `forwarded via ${security.forwardedVia}`,
    ].filter(Boolean),
  };
}

/** Every address on the message, its date, and the sender check, under its header. */
function MessageDetails(h: H, message: MessageDetail) {
  const rows: [string, string][] = [
    [
      "From",
      message.fromName
        ? `${message.fromName} <${message.fromAddress}>`
        : message.fromAddress,
    ],
    ["To", message.toAddresses.join(", ") || "—"],
  ];

  if (message.ccAddresses.length > 0) {
    rows.push(["Cc", message.ccAddresses.join(", ")]);
  }

  if (message.bccAddresses.length > 0) {
    rows.push(["Bcc", message.bccAddresses.join(", ")]);
  }

  if (message.replyToAddresses.length > 0) {
    rows.push(["Reply-to", message.replyToAddresses.join(", ")]);
  }

  if (message.viaList) rows.push(["Mailing list", message.viaList]);
  rows.push(["Date", fullDate(message.timelineAt)]);
  const check = securityLine(message);

  return h.dl
    .key("details")
    .class("mx-details")
    .attrs({ role: "group", "aria-label": "Message details" })
    .children(
      rows.map(([term, value]) =>
        h.div.key(term).children(h.dt(term), h.dd(value))
      ),
      (check !== null || message.hasOriginal) &&
        h.div.key("security").children(
          h.dt("Security"),
          h.dd(
            check &&
              h.span
                .class("mx-check", `is-${check.tone}`)
                .children(check.title),
            check?.extra.map((text) => h.span.children(` · ${text}`)),
            message.hasOriginal &&
              h.button
                .class("mx-safety-link")
                .attr("type", "button")
                .on(
                  "click",
                  ReaderMessage.PickedMessageAction({
                    id: message.id,
                    value: "original",
                  })
                )
                .children(check ? " · Details" : "Show original")
          )
        )
    );
}

/** The people a reply plan names. */
const Participants = Schema.Struct({
  participants: Schema.Array(Schema.String),
});

/** Who a message's conversation was with when it went; null without a reply plan (a send that failed). */
export function participantsOf(message: MessageDetail) {
  const plan = Schema.decodeUnknownOption(Participants)(message.replyPlan);

  return plan._tag === "Some" ? plan.value.participants : null;
}

/**
 * Who joined or left between two messages of a conversation, from their
 * reply plans' participants: "Ana joined", "Ben left", or "Recipients
 * changed" when some did each. Null when the people are the same.
 */
export function audienceChange(
  previous: MessageDetail,
  current: MessageDetail
) {
  const was = participantsOf(previous);
  const is = participantsOf(current);

  if (was === null || is === null) return null;

  const before = new Set(was);
  const after = new Set(is);
  const added = is.filter((address) => !before.has(address));
  const removed = was.filter((address) => !after.has(address));

  if (added.length === 0 && removed.length === 0) return null;

  if (removed.length === 0) return `${added.join(", ")} joined`;

  if (added.length === 0) return `${removed.join(", ")} left`;

  return "Recipients changed";
}

/** The line between two messages where the people changed. */
export const AudienceChange = (h: H, id: string, text: string) =>
  h.p.key(`audience-${id}`).class("mx-audience").children(h.span(text));

export function MessageView(
  h: H,
  options: {
    readonly message: MessageDetail;
    readonly open: boolean;
    readonly mailboxId: string;
    readonly quoteShown: boolean;
    readonly focusQuote: boolean;
    readonly menu: string | null;
    readonly seen: boolean;
    /** Its details are shown under the header. */
    readonly detailsShown: boolean;
    /** A shared mailbox says who viewed its messages, sent ones too. */
    readonly shared: boolean;
    readonly canSend: boolean;
    readonly canOrganize: boolean;
    /** Its Retry or Send again is on its way. */
    readonly sendingAgain: boolean;
    readonly body: Body;
    readonly translationAvailable: boolean;
    readonly translation: TranslationEntry | null;
    readonly translated: AsyncResult.AsyncResult<string, MailError> | null;
    readonly now: number;
  }
) {
  const { message } = options;
  const name = sender(message);
  const plan = Schema.decodeUnknownOption(ReplyPlan)(message.replyPlan);

  const [primaryAction, ...otherActions] =
    plan._tag === "Some" ? plan.value.actions : [];

  const tint = tintOf(message.fromAddress);
  const now = new Date(options.now);

  const face = h.span
    .class("mx-face")
    .style({ background: tint.background, color: tint.color })
    .attr("aria-hidden", "true")
    .children(...senderFace(h, name, message.senderLogoUrl));

  const files = message.attachments.filter(
    (file) =>
      (file.disposition === "attachment" || file.contentId === null) &&
      !repeatsInvitation(file, message.attachments)
  );

  if (!options.open) {
    return h.article
      .key(message.id)
      .class("mx-msg mx-msg-closed")
      .attrs({ "data-message-id": message.id, "data-expanded": "false" })
      .children(
        h.button
          .class("mx-msg-peek")
          .attrs({
            type: "button",
            "aria-label": `Show message from ${name}, ${messageTime(message.timelineAt, now)}`,
          })
          .on("click", ReaderMessage.ClickedMessageHeader({ id: message.id }))
          .children(
            face,
            h.b(name),
            h.span
              .class("mx-peek-text")
              .attr("dir", "auto")
              .children(message.preview),
            files.length > 0 &&
              h.span
                .class("mx-clip")
                .attr("aria-label", "Has attachments")
                .children(Icon(h, Paperclip)),
            h.time
              .attr("title", fullDate(message.timelineAt))
              .children(messageTime(message.timelineAt, now))
          )
      );
  }

  const quoteText = message.quotedText;
  const { body } = options;

  // The HTML document holds the quote already. Where it's marked, the toggle
  // folds it in place; otherwise, and in a forward, it stays in sight.
  const quoteInBody =
    body?.format === "document" && !message.hasSeparateHtmlQuote;

  const quoteFolds =
    quoteText !== null &&
    quoteInBody &&
    body.hasHtmlQuote &&
    !/^\s*(?:fwd?|wg)\s*:/iu.test(message.subject);

  const showing = options.translation?.shown === true;
  const picking = options.menu === `language:${message.id}`;

  const shownText =
    showing && options.translated && AsyncResult.isSuccess(options.translated)
      ? options.translated.value
      : null;

  const context = {
    mailboxId: options.mailboxId,
    message,
    canOrganize: options.canOrganize,
    canSend: options.canSend,
    now: options.now,
  };

  const extraEntries = senderSafetyEntries.filter((entry) =>
    entry.applies(context)
  );

  const attachmentActions = moduleExtensions("email.attachmentActions");

  const watch =
    (message.direction === "incoming" || options.shared) &&
    !message.isRead &&
    !options.seen;

  const article = h.article
    .key(message.id)
    .class("mx-msg")
    .attrs({ "data-message-id": message.id, "data-expanded": "true" });

  return (
    watch
      ? article.onMount(
          WatchRead({ id: message.id }).pipe(
            Mount.map((id) => ReaderMessage.SawMessage({ id }))
          )
        )
      : article
  ).children(
    h.header.class("mx-msg-head").children(
      face,
      h.div.class("mx-msg-who").children(
        h.span.class("mx-who-line").children(
          h.button
            .class("mx-who-name")
            .attrs({
              type: "button",
              "aria-label": `Collapse message from ${name}`,
            })
            .on("click", ReaderMessage.ClickedMessageHeader({ id: message.id }))
            .children(
              h.b(
                // The name on its own, apart from the address.
                h.span(name),
                message.fromName
                  ? h.span
                      .class("mx-addr")
                      .children(` <${message.fromAddress}>`)
                  : null
              )
            ),
          SenderBadges(h, message, options.shared)
        ),
        h.button
          .class("mx-who-to")
          .attrs({
            type: "button",
            "aria-expanded": options.detailsShown ? "true" : "false",
            "aria-label": options.detailsShown
              ? "Hide message details"
              : "Show message details",
          })
          .on("click", ReaderMessage.ClickedMessageDetails({ id: message.id }))
          .children(
            h.small(recipientsLine(message) || "Details"),
            Icon(h, ChevronDown)
          )
      ),
      h.time
        .attr("title", fullDate(message.timelineAt))
        .children(messageTime(message.timelineAt, now)),
      DeliveryStatus(h, {
        key: `delivery-${message.id}`,
        open: options.menu === `delivery:${message.id}`,
        message,
        onOpen: ReaderMessage.RequestedOpenMenu({
          menu: `delivery:${message.id}`,
        }),
        onClose: ReaderMessage.RequestedCloseMenu(),
      }),
      options.canSend &&
        IconButton(h, {
          label: `${replyLabel(primaryAction)} to this message`,
          icon: primaryAction?.mode === "reply_all" ? ReplyAll : Reply,
          onPress: ReaderMessage.ClickedReply({
            id: message.id,
            mode: primaryAction?.mode ?? null,
          }),
        }),
      ActionMenu(h, {
        key: `menu-${message.id}`,
        open: options.menu === `message:${message.id}`,
        label: "More actions",
        icon: Ellipsis,
        items: [
          ...(options.canSend
            ? [
                // The message's other reply actions, then Forward.
                ...otherActions.map((action) => ({
                  value: `reply:${action.mode}`,
                  label: replyLabel(action),
                  ariaLabel: `${replyLabel(action)} to this message`,
                  icon: action.mode === "reply_all" ? ReplyAll : Reply,
                })),
                { value: "forward", label: "Forward", icon: Forward },
              ]
            : []),
          ...(options.translationAvailable
            ? [
                showing
                  ? {
                      value: "originalLanguage",
                      label: "Show original language",
                      icon: Languages,
                    }
                  : {
                      value: "translate",
                      label: options.translation
                        ? "Show translation"
                        : `Translate to ${languageName(BROWSER_LANGUAGE)}`,
                      icon: Languages,
                    },
                { value: "translateTo", label: "Translate to…", icon: Globe },
              ]
            : []),
          ...(options.canSend && canSendAgain(message)
            ? [
                {
                  value: "sendAgain",
                  label:
                    message.transportState === "failed"
                      ? "Retry sending"
                      : "Send again",
                  icon: RotateCw,
                },
              ]
            : []),
          ...(message.direction === "incoming" && message.isRead
            ? [
                {
                  value: "markUnread",
                  label: "Mark as unread from here",
                  icon: Mail,
                },
              ]
            : []),
          ...extraEntries.map((entry) => ({
            value: entry.id,
            label: entryLabel(entry, context),
            icon: entry.icon,
          })),
          ...moduleExtensions("email.messageActions").map((action) => ({
            value: `module:${action.id}`,
            label: action.label,
            icon: action.icon,
          })),
          { value: "print", label: "Print", icon: Printer },
          ...(message.hasOriginal
            ? [
                {
                  value: "download",
                  label: "Download message",
                  icon: Download,
                },
                { value: "original", label: "Show original", icon: FileText },
              ]
            : []),
        ],
        onOpen: ReaderMessage.RequestedOpenMenu({
          menu: `message:${message.id}`,
        }),
        onClose: ReaderMessage.RequestedCloseMenu(),
        onPick: (value) =>
          ReaderMessage.PickedMessageAction({ id: message.id, value }),
      })
    ),
    options.detailsShown && MessageDetails(h, message),
    options.canSend &&
      canSendAgain(message) &&
      SendAgainNotice(h, message, options.sendingAgain),
    h.div
      .key("sender-safety")
      .class("mx-panel")
      .children(
        senderSafetyPanel(h, context, (value) =>
          ReaderMessage.PickedMessageAction({ id: message.id, value })
        )
      ),
    messageCards(h, options.mailboxId, message),
    (showing || picking) &&
      TranslationBar(h, {
        id: message.id,
        language: options.translation?.language ?? BROWSER_LANGUAGE,
        picking,
        result: showing ? options.translated : null,
      }),
    body === null
      ? h.div
          .class("mx-body-skel")
          .attr("aria-hidden", "true")
          .children(
            h.div.class("mx-skel"),
            h.div.class("mx-skel"),
            h.div.class("mx-skel mx-skel-short")
          )
      : body.format === "document"
        ? h.iframe
            .key(`frame-${message.id}`)
            .class("mx-frame")
            .attrs({
              title: `HTML body of ${baseSubject(message.subject) || "(no subject)"}`,
              sandbox:
                "allow-popups allow-popups-to-escape-sandbox allow-same-origin",
              referrerpolicy: "no-referrer",
              lang:
                shownText === null ? undefined : options.translation?.language,
            })
            .onMount(
              ShowMessageHtml({
                srcDoc: shownText ?? body.value,
                hideQuote: quoteFolds && !options.quoteShown,
                focusQuote: quoteFolds && options.focusQuote,
              })
            )
        : h.div
            .class("mx-text")
            .attr("dir", "auto")
            .attr(
              "lang",
              shownText === null ? undefined : options.translation?.language
            )
            .children(...linkedText(h, shownText ?? body.value)),
    quoteText &&
      (quoteFolds || (body !== null && !quoteInBody)) &&
      h.button
        .class("mx-quote-toggle")
        .attrs({
          type: "button",
          "aria-expanded": options.quoteShown ? "true" : "false",
          "aria-label": options.quoteShown
            ? "Hide quoted text"
            : "Show quoted text",
        })
        .on("click", ReaderMessage.ClickedToggleQuote({ id: message.id }))
        .children("···"),
    options.quoteShown &&
      quoteText &&
      !quoteInBody &&
      h.blockquote
        .class("mx-text mx-quoted")
        .attr("dir", "auto")
        .children(...linkedText(h, quoteText)),
    files.length > 0 &&
      h.ul
        .class("mx-files")
        .attr("aria-label", "Attachments")
        .children(
          files.map((file) =>
            h.li
              .key(file.id)
              .class("mx-file")
              .children(
                h.span.class("mx-file-kind").children(fileKind(file.filename)),
                h.a
                  .class("mx-file-name")
                  .attrs({
                    href: attachmentHref(options.mailboxId, message.id, file),
                    download: file.filename,
                  })
                  .children(
                    h.b(file.filename),
                    h.small(formatBytes(file.size))
                  ),
                attachmentPreview(file) !== null &&
                  h.button
                    .class("mx-file-preview")
                    .attrs({
                      type: "button",
                      "aria-label": `Preview ${file.filename}`,
                    })
                    .on(
                      "click",
                      ReaderMessage.ClickedPreviewAttachment({
                        id: message.id,
                        attachmentId: file.id,
                      })
                    )
                    .children("Preview"),
                attachmentActions.length > 0 &&
                  ActionMenu(h, {
                    key: `attachment-${message.id}-${file.id}`,
                    open:
                      options.menu === `attachment:${message.id}:${file.id}`,
                    label: `More actions for ${file.filename}`,
                    icon: Ellipsis,
                    items: attachmentActions.map((action) => ({
                      value: action.id,
                      label: action.label,
                      icon: action.icon,
                    })),
                    onOpen: ReaderMessage.RequestedOpenMenu({
                      menu: `attachment:${message.id}:${file.id}`,
                    }),
                    onClose: ReaderMessage.RequestedCloseMenu(),
                    onPick: (value) =>
                      ReaderMessage.PickedAttachmentAction({
                        id: message.id,
                        attachmentId: file.id,
                        value,
                      }),
                  })
              )
          )
        ),
    // Only a shared mailbox says who read a message: a personal one has one reader.
    options.shared &&
      message.viewedBy.length > 0 &&
      h.p
        .class("mx-viewed")
        .children(
          `Viewed by ${listFormat(message.viewedBy.map((viewer) => viewer.name))}`
        )
  );
}
