/**
 * `@open-workspace/email/client`: the slots mail offers other modules'
 * browser parts, as `ClientModule.extensions` entries:
 *
 *     import type {} from "@open-workspace/email/client";
 *
 *     extensions: { "email.composerSources": [notePicker] }
 *
 * Types only: importing it declares the slots and adds no code to the app.
 * Views are Effect UI view functions drawn inside mail's own dialogs, with
 * mail's message type `M`; mail's other files are not an API.
 */
import type { HostShared } from "@open-workspace/core/ui";
import type { Effect } from "effect";
import type { HttpClient } from "effect/http";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

// The reader's slots (message and attachment actions, cards, side panels).
export type {
  AttachmentAction,
  AttachmentActionContext,
  EveryMessageCard,
  EveryMessageCardProps,
  MailAction,
  MailAttachment,
  MessageAction,
  MessageActionContext,
  MessageCard,
  MessageCardProps,
  MessagePanel,
  MessagePanelProps,
  ReaderView,
} from "./slots.ts";

/** What a composer source's picker gets. */
export type ComposerSourceContext<M> = {
  /** Attaches the files to the message, like files from this device, and closes the dialog. */
  readonly pick: (files: readonly File[]) => M;
  /** Closes the dialog. */
  readonly close: M;
};

/**
 * Another place to attach files from, next to "This device" in the
 * composer's "Add attachments" menu. Its view opens in a dialog titled `label`.
 */
export type ComposerSource = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly view: <M>(
    h: Html.H<M>,
    context: ComposerSourceContext<M>
  ) => View.Content<M, HostShared>;
};

/** What a composer insert puts at the cursor. */
export type ComposerInsertContent =
  | { readonly text: string }
  | { readonly link: { readonly url: string; readonly text: string } };

/** What a composer insert's view gets. */
export type ComposerInsertContext<M> = {
  /** Puts the content at the cursor and closes the dialog. */
  readonly insert: (content: ComposerInsertContent) => M;
  readonly close: M;
};

/**
 * An entry in the composer's toolbar (the new message window's and the
 * reply's), opened in a dialog titled `label`, that inserts text or a link.
 */
export type ComposerInsert = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly view: <M>(
    h: Html.H<M>,
    context: ComposerInsertContext<M>
  ) => View.Content<M, HostShared>;
};

/** An address a recipient source suggests. */
export type RecipientSuggestion = {
  readonly name?: string | null;
  readonly address: string;
};

/**
 * More suggestions in the recipient fields, after mail's own, e.g. a CRM's
 * contacts. `search` gets what is typed and talks to the workspace through
 * the app's `HttpClient`; it's interrupted when the text changes. A source
 * that fails or takes over 2 seconds adds nothing and never holds mail's
 * suggestions.
 */
export type RecipientSource = {
  readonly id: string;
  readonly search: (
    query: string
  ) => Effect.Effect<
    readonly RecipientSuggestion[],
    unknown,
    HttpClient.HttpClient
  >;
};

declare module "@open-workspace/core/ui" {
  interface ClientExtensions {
    "email.composerSources": ComposerSource;
    "email.composerInserts": ComposerInsert;
    "email.recipientSources": RecipientSource;
  }
}
