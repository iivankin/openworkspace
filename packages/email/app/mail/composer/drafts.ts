/**
 * A composer's draft as it saves: its fields and files from the Model, its
 * body as the editor holds it now. The save protocol (the version a write
 * expects, a save whose answer was lost) is the composer's Model; the
 * writes themselves run in the `MailOutbox` (outbox.ts).
 */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { composerBodyLimitError } from "../../../shared/mail.ts";
import { EditorSession } from "../../editor/editor-session.ts";
import { MailClient } from "../api.ts";
import { DraftBody, DraftFields } from "./draft-body.ts";
import { holdsOnlyOpening } from "./opening.ts";

/** The body and files a draft saves, as of now. */
export const readDraftBody = (
  editor: EditorSession["Service"],
  fields: DraftFields,
  attachments: DraftBody["attachments"]
) => {
  const content = editor.engine().content();

  const body: DraftBody = {
    ...fields,
    expectedVersion: 0,
    bodyText: content.bodyText,
    bodyHtml: content.bodyHtml || null,
    editorHtml: content.editorHtml,
    attachments,
    storedImages: [...content.storedImages],
  };

  return { content, body };
};

/** The draft as it would save now. */
export const DraftRead = Schema.Struct({
  body: DraftBody,
  /** Compared with the last save's: an unchanged draft isn't written again. */
  key: Schema.String,
  /** Nothing beyond what it opened with: a new draft isn't created for it. */
  blank: Schema.Boolean,
  /** Too long to save: what to tell the person. */
  limit: Schema.NullOr(Schema.String),
});

export type DraftRead = typeof DraftRead.Type;

const ReadArgs = {
  fields: DraftFields,
  /** The fields hold nothing beyond the opening; with the body, the draft is blank. */
  fieldsBlank: Schema.Boolean,
  openingText: Schema.String,
  /** The message's finished uploads (`draftAttachments`). */
  attachments: DraftBody.fields.attachments,
};

/** The draft as it would save now. */
const readDraft = (
  editor: EditorSession["Service"],
  args: {
    readonly fields: DraftFields;
    readonly fieldsBlank: boolean;
    readonly openingText: string;
    readonly attachments: DraftBody["attachments"];
  }
) => {
  const { content, body } = readDraftBody(
    editor,
    args.fields,
    args.attachments
  );

  return {
    body,
    key: JSON.stringify(body),
    blank:
      args.fieldsBlank &&
      holdsOnlyOpening(
        content.bodyText,
        body.attachments.length,
        args.openingText
      ),
    limit: composerBodyLimitError(body),
  } satisfies DraftRead;
};

/** Reads the draft as a save would write it now. */
export class ReadComposerDraft extends Command.Service<ReadComposerDraft>()(
  "mail/ReadComposerDraft",
  { args: ReadArgs, success: DraftRead }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      // The last edit is reported first, so the text the Model shows agrees.
      return (args) =>
        Effect.andThen(
          editor.flush,
          Effect.sync(() => readDraft(editor, args))
        );
    })
  );
}

/**
 * After an edit, what the outbox should save if the composer went now
 * (null: nothing, when no save is needed): a navigation can beat the block
 * the edit asked for, and the composer is gone before it could save.
 */
export class NoteComposerDraft extends Command.Service<NoteComposerDraft>()(
  "mail/NoteComposerDraft",
  {
    args: {
      ...ReadArgs,
      expectedVersion: Schema.Number,
      replay: Schema.NullOr(DraftBody),
      lastSavedKey: Schema.String,
    },
    success: Schema.NullOr(DraftBody),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return ({ lastSavedKey, expectedVersion, replay, ...args }) =>
        Effect.sync(() => {
          const read = readDraft(editor, args);

          const saves =
            read.key !== lastSavedKey &&
            read.limit === null &&
            !(expectedVersion === 0 && replay === null && read.blank);

          return saves ? read.body : null;
        });
    })
  );
}

/**
 * Sends from another mailbox: a draft saved in the old one is deleted (the
 * next save writes it in the new one).
 */
export class ChangeComposerMailbox extends Command.Service<ChangeComposerMailbox>()(
  "mail/ChangeComposerMailbox",
  {
    args: {
      from: Schema.String,
      draftId: Schema.String,
      /** The saved draft's version; 0 when nothing was saved. */
      version: Schema.Number,
    },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ from, draftId, version }) =>
        version
          ? client.compose
              // At the version this window saved: a draft another window
              // changed since stays (a spare copy in Drafts, never lost edits).
              .deleteDraft({
                params: { id: draftId },
                query: { mailboxId: from, version },
              })
              .pipe(Effect.ignore)
          : Effect.void;
    })
  );
}
