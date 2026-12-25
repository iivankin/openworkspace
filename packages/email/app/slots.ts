/**
 * `@open-workspace/email/client`: the slots mail's reader offers other
 * modules' client parts, as `ClientModule.extensions` entries:
 *
 *     import type {} from "@open-workspace/email/client";
 *
 *     extensions: { "email.messageActions": [createNote] }
 *
 * Types only: importing it declares the slots and adds no code to the app.
 * Mail's other files are not an API.
 */
import type { HostShared } from "@open-workspace/core/ui";
import type { Effect } from "effect";
import type { HttpClient } from "effect/http";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

/**
 * What an action does when it runs: talks to the workspace through the
 * app's `HttpClient`. Its success may name what happened ("Note created"),
 * which mail shows; a failure's message is shown as the error.
 */
export type MailAction<Context> = (
  context: Context
) => Effect.Effect<
  string | void,
  { readonly message: string } | string,
  HttpClient.HttpClient
>;

/** Something a module draws inside the reader, from plain props (render your own component, keyed). */
export type ReaderView<Props> = <M>(
  h: Html.H<M>,
  props: Props
) => View.Content<M, HostShared>;

/** An attachment of a stored message. */
export type MailAttachment = {
  readonly id: string;
  readonly filename: string;
  /** Without parameters, e.g. "text/calendar". */
  readonly contentType: string;
  /** In bytes. */
  readonly size: number;
};

/** What an attachment action runs with. */
export type AttachmentActionContext = {
  readonly mailboxId: string;
  readonly messageId: string;
  readonly attachment: MailAttachment;
  /** Downloads the attachment; fails with a sentence if it can't. */
  readonly content: () => Effect.Effect<Blob, string, HttpClient.HttpClient>;
};

/** An entry in an attachment's menu, under a message. */
export type AttachmentAction = {
  /** Unique within the module. */
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly run: MailAction<AttachmentActionContext>;
};

/** What a message action runs with. */
export type MessageActionContext = {
  readonly mailboxId: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly subject: string;
  readonly from: { readonly name: string | null; readonly address: string };
  /** When it was sent or received, as an ISO 8601 string. */
  readonly date: string;
};

/** An entry in a message's "More actions" menu. */
export type MessageAction = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly run: MailAction<MessageActionContext>;
};

/** What a card on every message gets. */
export type EveryMessageCardProps = {
  readonly mailboxId: string;
  readonly messageId: string;
  /** When it arrived, as an ISO 8601 string; null for one sent from here. */
  readonly receivedAt: string | null;
};

/** What a card for a kind of part gets: the message and the part it is for. */
export type MessageCardProps = Omit<EveryMessageCardProps, "receivedAt"> & {
  /** The message's first part of the card's `contentTypes`. */
  readonly part: {
    readonly id: string;
    readonly contentType: string;
    readonly filename: string;
    /** Where the part downloads from (same origin, the session's cookie). */
    readonly url: string;
  };
};

/**
 * A card above a message's text, shown when the message has a part of one of
 * `contentTypes` (compared without parameters, e.g. "text/calendar" for an
 * invitation), once for its first such part.
 */
export type MessageCard = {
  readonly id: string;
  readonly contentTypes: readonly string[];
  readonly view: ReaderView<MessageCardProps>;
};

/**
 * A card above every message's text, after those for its parts. It knows
 * itself whether it has something to say, and renders hidden when not.
 */
export type EveryMessageCard = {
  readonly id: string;
  readonly view: ReaderView<EveryMessageCardProps>;
};

/** What a message panel gets: the open conversation's sender. */
export type MessagePanelProps = {
  readonly mailboxId: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly from: { readonly name: string | null; readonly address: string };
};

/**
 * A side panel next to the open conversation, about the latest incoming
 * message's sender (else the latest message's), e.g. meetings with them.
 * Its toggle is in the conversation's toolbar; one panel is open at a time,
 * in a sheet on phones.
 */
export type MessagePanel = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly view: ReaderView<MessagePanelProps>;
};

declare module "@open-workspace/core/ui" {
  interface ClientExtensions {
    "email.attachmentActions": AttachmentAction;
    "email.messageActions": MessageAction;
    "email.messageCards": MessageCard;
    "email.everyMessageCards": EveryMessageCard;
    "email.messagePanels": MessagePanel;
  }
}
