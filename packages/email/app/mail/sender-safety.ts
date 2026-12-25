/**
 * Sender safety in the reader: the panel under a message's header (warnings
 * about the sender, a block or report on record, unsubscribe), the entries
 * it adds to the message's "More actions" menu, and the host on the mail
 * screen that runs them: unsubscribe, block, unblock, trust, report spam,
 * and "Filter messages like this".
 */
import {
  ActionFailed,
  FormDialog,
  Icon,
  StepSearch,
} from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Ban,
  ExternalLink,
  ListFilter,
  LoaderCircle,
  MailMinus,
  OctagonAlert,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from "lucide";

import { MessageDetail } from "../../shared/api/mail-schemas.ts";
import type { MessageSecurity } from "../../shared/mail-authentication.ts";
import type { SecurityWarning } from "../../shared/mail-sender-intel.ts";
import { failureText } from "../settings/queries.ts";
import { GetConversation, GetFolders, ListMailboxes } from "./api.ts";
import { MailChanges, MailChangesMessage } from "./changes.ts";
import { MailDialog } from "./dialog.ts";
import type { MessageContext, MessageMenuEntry } from "./extensions.ts";
import { listFormat } from "./format.ts";
import { listPlace, NavigateMail, resolve } from "./location.ts";
import type { Resolved } from "./location.ts";
import {
  BlockSender,
  GetSenderIntel,
  OrganizeLayer,
  ReportMessage,
  TrustSender,
  UnblockSender,
  Unsubscribe,
} from "./organize-api.ts";
import { locationOf, parseMailRoute } from "./routes.ts";
import { filterDraft, RuleEditor } from "./rules.ts";

/* What a message says about its sender -------------------------------- */

const securityOf = (message: MessageDetail) => message.security ?? null;

const statusOf = (message: MessageDetail) => message.sender ?? null;

const unsubscriptionOf = (message: MessageDetail) =>
  message.unsubscription ?? null;

export function senderLabel(
  message: Pick<MessageDetail, "fromName" | "fromAddress">
) {
  return message.fromName || message.fromAddress;
}

export function addressDomain(address: string) {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** The message offers a way off its list: a page or an address. */
export function canUnsubscribe(message: MessageDetail) {
  const methods = securityOf(message)?.listUnsubscribe;

  return Boolean(
    message.direction === "incoming" && (methods?.httpsUrl || methods?.mailto)
  );
}

function urlHost(url: string | null | undefined) {
  if (!url) return null;

  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function mailtoAddress(uri: string | null | undefined) {
  if (!uri) return null;

  try {
    return decodeURIComponent(new URL(uri).pathname);
  } catch {
    return null;
  }
}

function warningHeadline(
  warning: SecurityWarning,
  message: MessageDetail,
  security: MessageSecurity | null
) {
  switch (warning.kind) {
    case "dbl_listed": {
      const lists = listFormat(
        warning.lists.map((list) => list.replace(/^DBL /u, "a "))
      );

      return warning.senderDomain
        ? `The sender's domain ${warning.domains[0]} is on the Spamhaus Domain Blocklist as ${lists}.`
        : `Links in this message lead to ${listFormat(warning.domains)}, which Spamhaus lists as ${lists}.`;
    }

    case "lookalike_domain": {
      return `${warning.domain} looks like ${warning.resembles}, but it is a different domain.`;
    }

    case "display_name_impersonation": {
      return `This sender uses the name ${warning.name}, but ${message.fromAddress} is outside your organization.`;
    }

    case "zen_listed": {
      return warning.severity === "danger"
        ? `The sending server ${warning.ip} is on a Spamhaus blocklist (${listFormat(warning.lists)}).`
        : `The sending server ${warning.ip} is in an end-user address range (${listFormat(warning.lists)}).`;
    }

    case "embedded_address": {
      return `The sender's name shows ${warning.claimed}, but the message came from ${message.fromAddress}.`;
    }

    case "unverified_sender": {
      return warning.severity === "danger"
        ? `This message claims to be from ${message.fromAddress} in your workspace, but we couldn't verify it. Someone outside may be impersonating them.`
        : `We couldn't verify that this message came from ${warning.domain ?? message.fromAddress}.`;
    }

    case "reply_to_mismatch": {
      return `Replies go to ${warning.address}, not to ${security?.fromDomain ?? "the sender's domain"}.`;
    }

    case "addressed_elsewhere": {
      const via = warning.forwardedVia
        ? ` through ${warning.forwardedVia}`
        : "";

      return warning.severity === "danger"
        ? `This account alert is about ${warning.addressedTo}, not you, and was forwarded to you${via}. Real alerts only go to the account they are about.`
        : `This message was written for ${warning.addressedTo} and forwarded to you${via}.`;
    }

    default: {
      return warning satisfies never;
    }
  }
}

function shortDay(at: number, now: number) {
  const date = new Date(at);

  return date.toLocaleDateString(dateLocale, {
    month: "short",
    day: "numeric",
    year:
      date.getFullYear() === new Date(now).getFullYear()
        ? undefined
        : "numeric",
  });
}

const unsubscribedCopy = {
  done: "Unsubscribed",
  requested: "Unsubscribe requested",
  opened: "Unsubscribe page opened",
  failed: null,
} as const;

/* The panel under a message's header ---------------------------------- */

const SafetyAction = Schema.Literals([
  "safety:unsubscribe",
  "safety:unblock",
  "safety:trust",
  "original",
]);

export const SenderPanelMessage = UiSchema.TaggedEnum({
  ClickedAction: { action: SafetyAction },
  /** The sender lookups are slow enough to say so. */
  WaitedForLookups: {},
});

export const SenderPanelEvents = UiSchema.TaggedEnum({
  RequestedAction: { action: Schema.String },
});

/**
 * One calm banner for every sender warning on a message (the most serious
 * is the headline), what people decided about the sender, and unsubscribe.
 * A message the conversation answered before its sender lookups finished
 * fetches their result here.
 */
export const SenderPanelNoDeps = Html.component({
  name: "SenderPanel",
  props: Schema.Struct({
    mailboxId: Schema.String,
    message: MessageDetail,
    canOrganize: Schema.Boolean,
    now: Schema.Number,
  }),
  model: Schema.Struct({ slow: Schema.Boolean }),
  message: SenderPanelMessage,
  events: SenderPanelEvents,
  queries: {
    intel: {
      query: GetSenderIntel,
      args: ({ props }) =>
        props.message.senderIntelPending
          ? {
              params: { id: props.message.id },
              query: { mailboxId: props.mailboxId },
            }
          : undefined,
    },
  },
  restore: false,
}).make({
  init: () => ({ slow: false }),
  update: {
    ClickedAction: ($, { action }) =>
      $.emit(SenderPanelEvents.RequestedAction({ action })),
    WaitedForLookups: ($) => $.evolve({ slow: true }),
  },
  subscriptions: ({ props, model, queries }) => [
    props.message.senderIntelPending &&
      !model.slow &&
      AsyncResult.isInitial(queries.intel) &&
      Subscription.make("slow-lookups", props.message.id, () =>
        Stream.fromEffect(
          Effect.as(
            Effect.sleep("700 millis"),
            SenderPanelMessage.WaitedForLookups()
          )
        )
      ),
  ],
  view: (h, model) => {
    const { message, canOrganize, now } = h.props;
    const { intel } = h.queries;
    const looked = AsyncResult.isSuccess(intel) ? intel.value : null;

    const security = looked?.security ?? securityOf(message);
    const status = looked?.sender ?? statusOf(message);

    const pending = message.senderIntelPending && AsyncResult.isInitial(intel);

    const warnings = security?.warnings ?? [];
    const [first, ...rest] = warnings;
    const block = status?.block ?? null;
    const record = unsubscriptionOf(message);
    const recordLabel = record ? unsubscribedCopy[record.status] : null;
    const danger = warnings.some((warning) => warning.severity === "danger");

    const act = (action: typeof SafetyAction.Type) =>
      SenderPanelMessage.ClickedAction({ action });

    const notes = [
      block && {
        key: "block",
        text: block.workspace
          ? `An administrator blocked ${block.pattern} for everyone. New messages go to Spam.`
          : `You blocked ${block.scope === "domain" ? `everyone at ${block.pattern.slice(1)}` : block.pattern}. New messages go to Spam.`,
        action:
          !block.workspace && canOrganize
            ? { label: "Unblock", message: act("safety:unblock") }
            : null,
      },
      message.reported && {
        key: "report",
        text: "Reported as spam.",
        action: null,
      },
    ].filter((note) => note !== null && note !== false);

    return h.div.class("mx-safety").children(
      recordLabel && record
        ? h.p
            .class("mx-safety-line")
            .attrs({
              "data-testid": "unsubscribed-label",
              title: `${recordLabel} on ${new Date(record.at).toLocaleString(dateLocale, { dateStyle: "medium", timeStyle: "short" })}${record.target ? ` via ${record.target}` : ""}`,
            })
            .children(
              Icon(h, MailMinus),
              h.span(`${recordLabel} on ${shortDay(record.at, now)}`)
            )
        : canUnsubscribe(message) &&
            h.p
              .class("mx-safety-line")
              .children(
                Icon(h, MailMinus),
                h.span(
                  message.listId
                    ? `Mailing list ${message.listId}`
                    : "Mailing list"
                ),
                h.button
                  .class("mx-safety-link")
                  .attr("type", "button")
                  .on("click", act("safety:unsubscribe"))
                  .children("Unsubscribe")
              ),
      notes.map((note) =>
        h.p
          .key(note.key)
          .class("mx-safety-line")
          .attr("data-testid", "sender-status-notice")
          .children(
            Icon(h, Ban),
            h.span(note.text),
            note.action &&
              h.button
                .class("mx-safety-link")
                .attr("type", "button")
                .on("click", note.action.message)
                .children(note.action.label)
          )
      ),
      first
        ? h.div
            .class("mx-safety-banner", danger ? "danger" : "caution")
            .attrs({ role: "note", "data-testid": "sender-security-banner" })
            .children(
              h.span
                .class("mx-safety-icon")
                .children(Icon(h, danger ? OctagonAlert : ShieldQuestion)),
              h.div.class("mx-safety-text").children(
                h.b(warningHeadline(first, message, security)),
                rest.length > 0 &&
                  h.ul.children(
                    rest.map((warning) =>
                      h.li
                        .key(warning.kind)
                        .children(warningHeadline(warning, message, security))
                    )
                  ),
                h.small(
                  pending
                    ? "Still checking the sender's server and blocklists. "
                    : "",
                  security?.firstTimeSender
                    ? "This is the first message from this address. "
                    : "",
                  "Be careful with links, attachments, and requests for payment or sign-in details."
                ),
                h.span.class("mx-safety-actions").children(
                  canOrganize &&
                    !danger &&
                    !pending &&
                    !block &&
                    !status?.trustedAt &&
                    h.button
                      .class("mx-safety-link")
                      .attrs({
                        type: "button",
                        title:
                          "Trust this sender: hide these hints for future messages",
                      })
                      .on("click", act("safety:trust"))
                      .children("I know this sender"),
                  message.hasOriginal &&
                    h.button
                      .class("mx-safety-link")
                      .attr("type", "button")
                      .on("click", act("original"))
                      .children("Details")
                )
              )
            )
        : pending &&
            model.slow &&
            h.p
              .class("mx-safety-line")
              .attrs({ role: "status", "data-testid": "sender-intel-pending" })
              .children(
                h.span.class("mx-spin-icon").children(Icon(h, LoaderCircle)),
                h.span("Checking the sender's server and blocklists…")
              )
    );
  },
});

export const SenderPanel = SenderPanelNoDeps.pipe(
  Component.provide(OrganizeLayer)
);

/* The panel and menu entries the reader draws for a message ------------- */

const incoming = (context: MessageContext) =>
  context.message.direction === "incoming";

/**
 * Sender safety under a received message's header; `act(action)` asks for
 * one of its actions, as a picked menu entry does.
 */
export const senderSafetyPanel = <M>(
  h: Html.H<M>,
  context: MessageContext,
  act: (action: string) => M
) =>
  incoming(context)
    ? SenderPanel(h, {
        key: `safety-${context.message.id}`,
        props: {
          mailboxId: context.mailboxId,
          message: context.message,
          canOrganize: context.canOrganize,
          now: context.now,
        },
        onEmit: {
          RequestedAction: ({ action }) => act(action),
        },
        fallback: () => h.span.attr("hidden", ""),
      })
    : null;

/** Sender safety's entries in a message's "More actions" menu, after the reader's own. */
export const senderSafetyEntries: readonly MessageMenuEntry[] = [
  {
    id: "safety:unsubscribe",
    label: "Unsubscribe",
    icon: MailMinus,
    group: "sender",
    applies: (context) => canUnsubscribe(context.message),
  },
  {
    id: "safety:unblock",
    icon: ShieldCheck,
    group: "sender",
    label: (context) =>
      `Unblock “${statusOf(context.message)?.block?.pattern ?? ""}”`,
    applies: (context) => {
      const block = statusOf(context.message)?.block;

      return (
        incoming(context) && context.canOrganize && !!block && !block.workspace
      );
    },
  },
  {
    id: "safety:block",
    icon: Ban,
    group: "sender",
    label: (context) => `Block “${senderLabel(context.message)}”`,
    applies: (context) =>
      incoming(context) &&
      context.canOrganize &&
      !statusOf(context.message)?.block,
  },
  {
    id: "safety:filter",
    group: "sender",
    label: "Filter messages like this",
    icon: ListFilter,
    applies: (context) => incoming(context) && context.canOrganize,
  },
  {
    id: "safety:report",
    group: "spam",
    label: "Report spam",
    icon: ShieldAlert,
    applies: (context) => incoming(context) && !context.message.reported,
  },
];

/* The host: the actions' state and writes, hosted on the mail screen ---- */

export const SafetyHostProps = Schema.Struct({
  /** The mail screen's URL, which says the mailbox and the open conversation. */
  path: Schema.String,
  search: Schema.String,
});

/** What the dialogs send the host: the person's answers in them. */
const dialogMessages = {
  RequestedCloseDialog: {},
  PickedBlockScope: { scope: Schema.Literals(["address", "domain"]) },
  ToggledMoveExisting: { checked: Schema.Boolean },
  SubmittedBlockForm: {},
  ClickedUnsubscribe: {},
  ClickedUnsubscribePage: {},
  EditedFilterRule: {},
  SavedFilterRule: {},
};

export const SafetyHostMessage = UiSchema.TaggedEnum({
  ChangedDialog: {},
  ReceivedRequest: { action: Schema.String, messageId: Schema.String },
  ...dialogMessages,
  SucceededBlock: {
    pattern: Schema.String,
    moved: Schema.Number,
    /** The dialog's "move existing mail" was on. */
    movedExisting: Schema.Boolean,
  },
  SucceededUnsubscribe: {
    outcome: Schema.String,
    target: Schema.NullOr(Schema.String),
    url: Schema.NullOr(Schema.String),
    detail: Schema.NullOr(Schema.String),
    name: Schema.String,
  },
  SucceededRecordPageOpened: {},
  SucceededUnblock: { pattern: Schema.String },
  SucceededTrust: { name: Schema.String },
  SucceededReport: {
    undoId: Schema.NullOr(Schema.String),
    left: Schema.Boolean,
  },
  FailedAction: { message: Schema.String },
});

/** The open dialog, for the message it was opened from, with its own choices. */
const SafetyDialog = UiSchema.TaggedEnum({
  Unsubscribe: {
    messageId: Schema.String,
    /** Automatic unsubscribe didn't work: the sender's page, to open by hand. */
    fallback: Schema.NullOr(
      Schema.Struct({
        url: Schema.String,
        detail: Schema.NullOr(Schema.String),
      })
    ),
  },
  Block: {
    messageId: Schema.String,
    scope: Schema.Literals(["address", "domain"]),
    moveExisting: Schema.Boolean,
  },
  Filter: { messageId: Schema.String },
});

const SafetyHostModel = Schema.Struct({
  /**
   * The dialog last opened, kept once closed so it closes in place (its
   * transition, focus back to what opened it); the URL says if it shows.
   */
  dialog: Schema.NullOr(SafetyDialog),
  /** The filter's rule was changed, and closing would lose that. */
  edited: Schema.Boolean,
  /** The conversation left its folder: its list shows once the dialog closed. */
  leaves: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

type HostProps = typeof SafetyHostProps.Type;

/** The dialog the URL opens (`?safety=block/<message id>`), or null. */
const dialogInUrl = ({ path, search }: HostProps) =>
  locationOf(parseMailRoute(path, search)).search.safety ?? null;

const dialogKey = (dialog: typeof SafetyDialog.Type) =>
  `${dialog._tag.toLowerCase()}/${dialog.messageId}`;

/** The dialog the URL opens, with the choices it starts with. */
function newDialog(props: HostProps) {
  const [kind, messageId] = dialogInUrl(props)?.split("/") ?? [];

  if (!messageId) return null;

  switch (kind) {
    case "unsubscribe": {
      return SafetyDialog.Unsubscribe({ messageId, fallback: null });
    }

    case "block": {
      return SafetyDialog.Block({
        messageId,
        scope: "address",
        moveExisting: true,
      });
    }

    case "filter": {
      return SafetyDialog.Filter({ messageId });
    }

    default: {
      return null;
    }
  }
}

const isOpen = ({
  model,
  props,
}: {
  readonly model: typeof SafetyHostModel.Type;
  readonly props: HostProps;
}) => model.dialog !== null && dialogKey(model.dialog) === dialogInUrl(props);

/**
 * Runs sender safety's actions for the mail screen: a headless provider
 * hosted on it (`Component.provide`), so the screen hands it a picked
 * action with `$.send(SafetyHost, ReceivedRequest)` and `SafetyDialogs`
 * draws its dialogs from what it shares. Notices go to `MailChanges`.
 */
const SafetyHostDef = Html.component({
  name: "SafetyHost",
  props: SafetyHostProps,
  model: SafetyHostModel,
  message: SafetyHostMessage,
  shares: {
    value: ({ model, props }) => ({ ...model, open: isOpen({ model, props }) }),
    receives: [
      "ReceivedRequest",
      "RequestedCloseDialog",
      "PickedBlockScope",
      "ToggledMoveExisting",
      "SubmittedBlockForm",
      "ClickedUnsubscribe",
      "ClickedUnsubscribePage",
      "EditedFilterRule",
      "SavedFilterRule",
    ],
  },
  reads: { changes: MailChanges },
  queries: {
    mailboxes: { query: ListMailboxes, args: () => ({}) },
    folders: {
      query: GetFolders,
      args: ($) => {
        const r = resolve($.props, $.queries.mailboxes, null);

        return r.mailboxId === null ? undefined : { mailboxId: r.mailboxId };
      },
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
  restore: (model) => ({ ...model, leaves: false, busy: false }),
});

/** The open conversation's message `id`, once it has loaded. */
function messageOf(
  conversation: AsyncResult.AsyncResult<
    { readonly items: readonly MessageDetail[] },
    unknown
  >,
  id: string | null
) {
  if (id === null) return null;

  // The last answer, also kept by a refresh that failed, as the view shows.
  return Option.match(AsyncResult.value(conversation), {
    onNone: () => null,
    onSome: ({ items }) => items.find((item) => item.id === id) ?? null,
  });
}

const failed = (message: string) => SafetyHostMessage.FailedAction({ message });

/** Where the mail screen is, as the host's props and queries say. */
const where = ($: {
  readonly props: typeof SafetyHostProps.Type;
  readonly queries: {
    readonly mailboxes: Parameters<typeof resolve>[1];
    readonly folders: Parameters<typeof resolve>[2];
  };
}) => resolve($.props, $.queries.mailboxes, $.queries.folders);

/** A sentence for the mail screen's notice; Undo when `undoId` is set. */
const posted = (
  r: Resolved,
  text: string,
  tone: "ok" | "warn" | "error",
  undoId: string | null = null
) =>
  MailChangesMessage.PostedNotice({
    text,
    tone,
    undo: undoId && r.mailboxId ? { mailboxId: r.mailboxId, undoId } : null,
  });

/** The open conversation left its folder (reported, or its sender's mail moved to Spam): its list shows. */
const leaving = (r: Resolved) =>
  r.mailbox && r.conversationId
    ? [NavigateMail.make({ to: listPlace(r.mailbox.id, r), replace: true })]
    : [];

/** A step of its own, so Back closes the dialog; closing goes Back. */
const stepDialog = (value: string | null) =>
  StepSearch.make({ key: "safety", value }).pipe(Command.asNoop);

export const SafetyHostNoDeps = SafetyHostDef.make({
  init: ({ props }) => ({
    dialog: newDialog(props),
    edited: false,
    leaves: false,
    busy: false,
    error: null,
  }),
  onPropsChange: (props, previous) =>
    dialogInUrl(props) === dialogInUrl(previous)
      ? undefined
      : SafetyHostMessage.ChangedDialog(),
  update: {
    ChangedDialog: ($) => {
      const dialog = newDialog($.props);

      if (dialog) return $.evolve({ dialog, edited: false, error: null });

      return $.evolve({ leaves: false }).run(
        ...($.model.leaves ? leaving(where($)) : [])
      );
    },
    ReceivedRequest: ($, { action, messageId }) => {
      const message = messageOf($.queries.conversation, messageId);

      if (!message || $.model.busy) return $.model;
      const r = where($);
      const mailboxId = r.mailboxId ?? "";

      switch (action) {
        case "safety:unsubscribe": {
          return $.run(stepDialog(`unsubscribe/${messageId}`));
        }

        case "safety:block": {
          return $.run(stepDialog(`block/${messageId}`));
        }

        case "safety:filter": {
          return $.run(stepDialog(`filter/${messageId}`));
        }

        case "safety:unblock": {
          const block = statusOf(message)?.block;

          if (!block || block.workspace) return $.model;

          return $.evolve({ busy: true }).run(
            UnblockSender.make({
              params: { id: mailboxId },
              query: { pattern: block.pattern },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  SafetyHostMessage.SucceededUnblock({
                    pattern: block.pattern,
                  }),
                onFailure: (error) => failed(failureText(error)),
              })
            )
          );
        }

        case "safety:trust": {
          const name = senderLabel(message);

          return $.evolve({ busy: true }).run(
            TrustSender.make({
              params: { id: mailboxId },
              payload: { address: message.fromAddress, trusted: true },
            }).pipe(
              Command.match({
                onSuccess: () => SafetyHostMessage.SucceededTrust({ name }),
                onFailure: (error) => failed(failureText(error)),
              })
            )
          );
        }

        case "safety:report": {
          const open = r.conversationId;

          return $.evolve({ busy: true }).run(
            ReportMessage.make({
              params: { id: messageId },
              query: { mailboxId },
            }).pipe(
              Command.match({
                onSuccess: ({ undoId, places }) =>
                  SafetyHostMessage.SucceededReport({
                    undoId,
                    left: places.some(
                      (place) =>
                        (place.from === open ||
                          place.conversationId === open) &&
                        place.left
                    ),
                  }),
                onFailure: (error) => failed(failureText(error)),
              })
            )
          );
        }

        default: {
          return $.model;
        }
      }
    },
    RequestedCloseDialog: ($) =>
      $.model.busy ? $.model : $.run(stepDialog(null)),
    PickedBlockScope: ($, { scope }) =>
      $.evolve({
        dialog: (dialog) =>
          dialog?._tag === "Block" ? { ...dialog, scope } : dialog,
      }),
    ToggledMoveExisting: ($, { checked }) =>
      $.evolve({
        dialog: (dialog) =>
          dialog?._tag === "Block"
            ? { ...dialog, moveExisting: checked }
            : dialog,
      }),
    SubmittedBlockForm: ($) => {
      const { dialog } = $.model;

      if (!isOpen($) || dialog?._tag !== "Block" || $.model.busy) {
        return $.model;
      }

      const message = messageOf($.queries.conversation, dialog.messageId);

      if (!message) return $.model;

      const pattern =
        dialog.scope === "domain"
          ? `@${addressDomain(message.fromAddress)}`
          : message.fromAddress;

      return $.evolve({ busy: true, error: null }).run(
        BlockSender.make({
          params: { id: where($).mailboxId ?? "" },
          payload: { pattern, moveExisting: dialog.moveExisting },
        }).pipe(
          Command.match({
            onSuccess: ({ block, places }) =>
              SafetyHostMessage.SucceededBlock({
                pattern: block.pattern,
                moved: places.length,
                movedExisting: dialog.moveExisting,
              }),
            onFailure: (error) => failed(failureText(error)),
          })
        )
      );
    },
    SucceededBlock: ($, { pattern, moved, movedExisting }) => {
      const r = where($);
      const leaves = moved > 0 && movedExisting;
      const open = isOpen($);

      // Closing goes Back, so the list takes the conversation's place after it.
      return $.evolve({ busy: false, leaves: open && leaves })
        .send(
          MailChanges,
          posted(
            r,
            moved
              ? `Blocked ${pattern}; moved mail from ${moved} conversation${moved === 1 ? "" : "s"} to Spam`
              : `Blocked ${pattern}`,
            "ok"
          )
        )
        .run(...(open ? [stepDialog(null)] : leaves ? leaving(r) : []));
    },
    ClickedUnsubscribe: ($) => {
      const message = messageOf(
        $.queries.conversation,
        dialogMessageId($.model.dialog)
      );

      if (!message || $.model.busy) return $.model;
      const name = senderLabel(message);

      return $.evolve({ busy: true, error: null }).run(
        Unsubscribe.make({
          params: { id: message.id },
          query: { mailboxId: where($).mailboxId ?? "" },
          payload: { method: "auto" },
        }).pipe(
          Command.match({
            onSuccess: (result) =>
              SafetyHostMessage.SucceededUnsubscribe({
                outcome: result.outcome,
                target: result.unsubscription?.target ?? null,
                url: result.url,
                detail: result.detail,
                name,
              }),
            onFailure: (error) => failed(failureText(error)),
          })
        )
      );
    },
    SucceededUnsubscribe: ($, result) => {
      const done = (text: string, tone: "ok" | "error") =>
        $.evolve({ busy: false })
          .send(MailChanges, posted(where($), text, tone))
          .run(stepDialog(null));

      switch (result.outcome) {
        case "done": {
          return done(`Unsubscribed from ${result.name}`, "ok");
        }

        case "requested": {
          return done(
            `Unsubscribe email sent to ${result.target ?? "the list"}`,
            "ok"
          );
        }

        case "link": {
          const { url, detail } = result;

          return url
            ? $.evolve({
                busy: false,
                dialog: (dialog) =>
                  dialog?._tag === "Unsubscribe"
                    ? { ...dialog, fallback: { url, detail } }
                    : dialog,
              })
            : done(result.detail ?? "Could not unsubscribe", "error");
        }

        default: {
          return done(result.detail ?? "Could not unsubscribe", "error");
        }
      }
    },
    // The link opens the page itself (a new tab, no referrer); this records it.
    ClickedUnsubscribePage: ($) => {
      const message = messageOf(
        $.queries.conversation,
        dialogMessageId($.model.dialog)
      );

      if (!message) return $.run(stepDialog(null));

      return $.evolve({ busy: true }).run(
        Unsubscribe.make({
          params: { id: message.id },
          query: { mailboxId: where($).mailboxId ?? "" },
          payload: { method: "link" },
        }).pipe(
          Command.match({
            onSuccess: () => SafetyHostMessage.SucceededRecordPageOpened(),
            onFailure: (error) => failed(failureText(error)),
          })
        )
      );
    },
    SucceededRecordPageOpened: ($) =>
      $.evolve({ busy: false }).run(stepDialog(null)),
    SucceededUnblock: ($, { pattern }) =>
      $.evolve({ busy: false }).send(
        MailChanges,
        posted(where($), `Unblocked ${pattern}`, "ok")
      ),
    SucceededTrust: ($, { name }) =>
      $.evolve({ busy: false }).send(
        MailChanges,
        posted(where($), `${name} marked as safe`, "ok")
      ),
    SucceededReport: ($, { undoId, left }) => {
      const r = where($);

      return $.evolve({ busy: false })
        .send(
          MailChanges,
          undoId
            ? posted(r, "Reported as spam", "ok", undoId)
            : posted(r, "There was no mail to report here any more", "warn")
        )
        .run(...(left ? leaving(r) : []));
    },
    FailedAction: ($, { message }) =>
      isOpen($) &&
      ($.model.dialog?._tag === "Block" ||
        $.model.dialog?._tag === "Unsubscribe")
        ? $.evolve({ busy: false, error: message })
        : $.evolve({ busy: false }).send(
            MailChanges,
            posted(where($), message, "error")
          ),
    EditedFilterRule: ($) => $.evolve({ edited: true }),
    SavedFilterRule: ($) =>
      $.send(MailChanges, posted(where($), "Rule created", "ok")).run(
        stepDialog(null)
      ),
  },
});

type HostH = Html.H<typeof SafetyDialogsMessage.Type>;

/** What the host shares: its state, and whether its dialog shows. */
type HostModel = typeof SafetyHostModel.Type & { readonly open: boolean };

/** The message the open dialog is about. */
const dialogMessageId = (dialog: HostModel["dialog"]) =>
  dialog?.messageId ?? null;

function UnsubscribeDialog(
  h: HostH,
  model: HostModel,
  message: MessageDetail,
  props: typeof SafetyDialogsProps.Type
) {
  const fallback =
    model.dialog?._tag === "Unsubscribe" ? model.dialog.fallback : null;

  const security = securityOf(message);
  const methods = security?.listUnsubscribe;
  const name = senderLabel(message);
  const domain = security?.fromDomain ?? addressDomain(message.fromAddress);
  const mailto = mailtoAddress(methods?.mailto);
  const canMail = Boolean(mailto && props.canSend);
  const automatic = Boolean(methods?.oneClick || canMail);

  const linkUrl =
    fallback?.url ?? (automatic ? null : (methods?.httpsUrl ?? null));

  const listPart = message.listId
    ? `the list ${message.listId}`
    : "these messages";

  const body = linkUrl
    ? [
        h.p(
          fallback
            ? `${fallback.detail ?? "We couldn't unsubscribe automatically."} You can finish on the sender's page.`
            : `${name} only offers an unsubscribe page. Nothing is opened until you choose to.`
        ),
        h.p(
          "It opens in a new tab on ",
          h.b(urlHost(linkUrl) ?? "the sender's site"),
          ", outside OpenWorkspace."
        ),
      ]
    : [
        h.p(
          methods?.oneClick
            ? `We'll ask ${domain} to stop sending ${listPart} to ${props.address}.`
            : `We'll email ${mailto} from ${props.address} to stop sending ${listPart} to ${props.address}.`
        ),
        methods?.oneClick &&
          canMail &&
          h.p(
            `If their server doesn't answer, we'll email ${mailto} from ${props.address} instead.`
          ),
        h.p("No links in the message are opened."),
      ];

  return MailDialog(h, {
    key: "unsubscribe",
    open: model.open && model.dialog?._tag === "Unsubscribe",
    title: `Unsubscribe from ${name}?`,
    onClose: SafetyDialogsMessage.RequestedCloseDialog(),
    body: h.div
      .class("mx-dlg-text")
      .children(
        model.error !== null && ActionFailed(h, { message: model.error }),
        ...body
      ),
    footer: h.div.style({ display: "contents" }).children(
      h.button
        .class("btn btn-quiet")
        .attr("type", "button")
        .on("click", SafetyDialogsMessage.RequestedCloseDialog())
        .children("Cancel"),
      linkUrl
        ? h.a
            .class("btn btn-primary")
            .attrs({
              href: linkUrl,
              target: "_blank",
              rel: "noopener noreferrer",
              referrerpolicy: "no-referrer",
            })
            .on("click", SafetyDialogsMessage.ClickedUnsubscribePage())
            .children(Icon(h, ExternalLink), "Open unsubscribe page")
        : h.button
            .class("btn btn-primary")
            .attr("type", "button")
            .disabled(model.busy)
            .on("click", SafetyDialogsMessage.ClickedUnsubscribe())
            .children(model.busy ? "Unsubscribing…" : "Unsubscribe")
    ),
  });
}

function BlockDialog(
  h: HostH,
  model: HostModel,
  message: MessageDetail,
  mailboxAddress: string
) {
  // Closed, it keeps the choices it opens with.
  const { scope, moveExisting } =
    model.dialog?._tag === "Block"
      ? model.dialog
      : { scope: "address", moveExisting: true };

  const domain = addressDomain(message.fromAddress);
  const ownDomain = domain === addressDomain(mailboxAddress);

  const choices = [
    {
      value: "address" as const,
      label: message.fromAddress,
      hint: "Only this address",
      disabled: false,
    },
    {
      value: "domain" as const,
      label: `@${domain}`,
      hint: "Everyone at this domain",
      disabled: ownDomain,
    },
  ];

  return FormDialog(h, {
    key: "block",
    open: model.open && model.dialog?._tag === "Block",
    title: `Block ${senderLabel(message)}?`,
    detail:
      "New messages will go straight to Spam for everyone using this mailbox. The sender isn't told, and you can unblock at any time.",
    submit: model.busy ? "Blocking…" : "Block",
    danger: true,
    busy: model.busy,
    error: model.error,
    onSubmit: SafetyDialogsMessage.SubmittedBlockForm(),
    onCancel: SafetyDialogsMessage.RequestedCloseDialog(),
    fields: h.div.style({ display: "contents" }).children(
      h.fieldset.class("mx-choices").children(
        h.legend.class("mx-sr").children("What to block"),
        choices.map((choice) =>
          h.label
            .key(choice.value)
            .class("mx-choice", choice.disabled && "disabled")
            .children(
              h.input
                .attrs({
                  type: "radio",
                  name: "block-scope",
                  value: choice.value,
                })
                .checked(scope === choice.value)
                .disabled(choice.disabled)
                .on(
                  "change",
                  SafetyDialogsMessage.PickedBlockScope({ scope: choice.value })
                ),
              h.span.children(h.b(choice.label), h.small(choice.hint))
            )
        )
      ),
      h.label.class("mx-check").children(
        h.input
          .attr("type", "checkbox")
          .checked(moveExisting)
          .on("change", ({ checked }) =>
            SafetyDialogsMessage.ToggledMoveExisting({ checked })
          ),
        h.span("Also move existing conversations to Spam")
      )
    ),
  });
}

/** Hosted by the mail screen, which provides its Layers (`SafetyHostLayer`). */
export const SafetyHost = SafetyHostNoDeps;

/** What the host runs on: the organize API and mail navigation. */
export const SafetyHostLayer = Layer.mergeAll(
  OrganizeLayer,
  NavigateMail.layer,
  StepSearch.layer
);

/* The dialogs, drawn on the mail screen from what the host shares -------- */

export const SafetyDialogsProps = Schema.Struct({
  mailboxId: Schema.String,
  address: Schema.String,
  canSend: Schema.Boolean,
  /** The open conversation, as the mail screen reads it. */
  conversationId: Schema.NullOr(Schema.String),
  match: Schema.String,
});

/** What the dialogs send: the host's own messages, handed on to it. */
const SafetyDialogsMessage = UiSchema.TaggedEnum(dialogMessages);

/** Sender safety's dialogs: unsubscribe, block and "Filter messages like this". */
export const SafetyDialogsNoDeps = Html.component({
  name: "SafetyDialogs",
  props: SafetyDialogsProps,
  model: Schema.Null,
  message: SafetyDialogsMessage,
  reads: { safety: SafetyHost },
  queries: {
    conversation: {
      query: GetConversation,
      args: ({ props }) =>
        props.conversationId === null
          ? undefined
          : {
              mailboxId: props.mailboxId,
              conversationId: props.conversationId,
              match: props.match,
            },
    },
  },
}).make({
  init: () => null,
  update: ($, message) => $.send(SafetyHost, message),
  view: (h) => {
    const model = h.reads.safety;
    const { conversation } = h.queries;

    const message = messageOf(conversation, dialogMessageId(model.dialog));

    if (!message) return h.div.class("mx-safety-host");

    return h.div.class("mx-safety-host").children(
      UnsubscribeDialog(h, model, message, h.props),
      BlockDialog(h, model, message, h.props.address),
      model.open &&
        model.dialog?._tag === "Filter" &&
        MailDialog(h, {
          key: "filter",
          open: true,
          wide: true,
          title: "Filter messages like this",
          detail:
            "A rule for new mail, shared with everyone who can access this mailbox.",
          unsaved: model.edited,
          onClose: SafetyDialogsMessage.RequestedCloseDialog(),
          body: RuleEditor(h, {
            key: `filter-${message.id}`,
            props: {
              mailboxId: h.props.mailboxId,
              ruleId: null,
              initial: filterDraft(message),
            },
            onEmit: {
              Saved: () => SafetyDialogsMessage.SavedFilterRule(),
              Edited: () => SafetyDialogsMessage.EditedFilterRule(),
              Cancelled: () => SafetyDialogsMessage.RequestedCloseDialog(),
            },
            fallback: () => h.span.attr("hidden", ""),
          }),
        })
    );
  },
});

export const SafetyDialogs = SafetyDialogsNoDeps.pipe(
  Component.provide(OrganizeLayer)
);
