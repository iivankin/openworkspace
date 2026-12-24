import { Predicate } from "effect";
import type { IconNode } from "lucide";

import type { MessageDetail } from "../../shared/api/mail-schemas.ts";

/**
 * What a message's own features (sender safety) see of it: the reader draws
 * their panels under its header and their entries in its "More actions"
 * menu; a picked entry reaches the mail screen as `RequestedMessageAction`.
 */
export type MessageContext = {
  readonly mailboxId: string;
  readonly message: MessageDetail;
  /** The person may change the mailbox's folders, rules and blocked or trusted senders. */
  readonly canOrganize: boolean;
  readonly canSend: boolean;
  /** The app's clock (ms), for dates written relative to today. */
  readonly now: number;
};

export type MessageMenuEntry = {
  readonly id: string;
  readonly label: string | ((context: MessageContext) => string);
  readonly icon: IconNode;
  readonly applies: (context: MessageContext) => boolean;
  /** Entries of one group sit together, after the reader's own. */
  readonly group?: string;
};

/** An entry's label for a message. */
export const entryLabel = (entry: MessageMenuEntry, context: MessageContext) =>
  Predicate.isString(entry.label) ? entry.label : entry.label(context);
