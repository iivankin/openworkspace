/**
 * What every composer (the compose window and the inline reply) runs on:
 * its uploads (uploads.ts), the `EditorSession` on top of them, and the
 * Commands that work on the editor. A composer provides `composerLayer`
 * locally, so all of it lives exactly as long as the composer, and survives
 * minimizing. Writes that must outlive it (saves, sends, discards) go
 * through the `MailOutbox` (outbox.ts).
 */
import { Effect, Layer, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { replyActionModes } from "../../../shared/mail.ts";
import {
  EditorSession,
  makeEditorSession,
} from "../../editor/editor-session.ts";
import type { ComposerContent } from "../../editor/engine.ts";
import { Fragment } from "../../editor/model/node.ts";
import { parseHtml } from "../../editor/parse/html.ts";
import {
  appendOnceTransaction,
  swapBlocksTransaction,
} from "../../editor/parse/paste.ts";
import { MailClient } from "../api.ts";
import { FileIntent, sentAttachment } from "./files.ts";
import { ComposerUploads } from "./uploads.ts";

/** The composer's editor, on its uploads: it reads their files and reports the ones the text holds. */
export const EditorOnFiles = Layer.effect(
  EditorSession,
  Effect.gen(function* () {
    const uploads = yield* ComposerUploads;

    const session = makeEditorSession({
      assets: uploads.assets,
      onAssetIdsChange: uploads.noteShown,
    });

    yield* Effect.addFinalizer(() => Effect.sync(() => session.dispose()));

    return session;
  })
);

/** Takes a file out of the text, as an undo step; false when the text doesn't hold it. */
export class RemoveComposerAsset extends Command.Service<RemoveComposerAsset>()(
  "mail/RemoveComposerAsset",
  { args: { id: Schema.String }, success: Schema.Boolean }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return ({ id }) => editor.removeAsset(id);
    })
  );
}

/* ------------------------------------------------------------------ */
/* Delivery plan (which files go as links)                             */
/* ------------------------------------------------------------------ */

export const PlanContext = Schema.Struct({
  mailboxId: Schema.String,
  kind: Schema.Literals(["compose", "reply", "forward"]),
  subject: Schema.String,
  sourceEmailId: Schema.NullOr(Schema.String),
  mode: Schema.NullOr(Schema.Literals(replyActionModes)),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  forwardedAttachmentIds: Schema.NullOr(Schema.Array(Schema.String)),
});

export type PlanContext = typeof PlanContext.Type;

/** The text and images a message sends; its HTML only when it has a body. */
export type SentBody = {
  bodyText: string;
  storedImages: ComposerContent["storedImages"][number][];
  bodyHtml?: string;
};

export const sentBody = (content: ComposerContent) => {
  const body: SentBody = {
    bodyText: content.bodyText,
    storedImages: [...content.storedImages],
  };

  if (hasMessageBody(content) && content.bodyHtml) {
    body.bodyHtml = content.bodyHtml;
  }

  return body;
};

/** A mail app may supply HTML alone; an empty web editor also serializes a paragraph. */
export const hasMessageBody = (content: ComposerContent) =>
  Boolean(
    content.bodyText.trim() ||
    (content.editorHtml === null && content.bodyHtml.trim()) ||
    content.inlineAssetIds.length ||
    content.linkedAssetIds.length ||
    content.storedImages.length
  );

/** A file a delivery plan asks about: an upload of the message. */
export const PlannedFile = Schema.Struct({
  uploadId: Schema.String,
  intent: FileIntent,
  contentId: Schema.NullOr(Schema.String),
});

export type PlannedFile = typeof PlannedFile.Type;

export const PlanOutcome = UiSchema.TaggedEnum({
  /** Which uploads (and forwarded files) go as links, for `key`. */
  PlannedDelivery: {
    key: Schema.String,
    linkedUploadIds: Schema.Array(Schema.String),
    linkedForwardedIds: Schema.Array(Schema.String),
  },
  FailedPlanDelivery: {},
  /** Nothing to ask about, or the plan it has is for the message as it is. */
  KeptPlan: {},
});

export type PlanOutcome = typeof PlanOutcome.Type;

export const PlanArgs = {
  context: PlanContext,
  files: Schema.Array(PlannedFile),
  /** A forward's files; null for any other message. */
  forwardedIds: Schema.NullOr(Schema.Array(Schema.String)),
  /** The settled plan's key: not asked again for the same message. */
  known: Schema.NullOr(Schema.String),
};

/** Asks the Worker how each file will go (its answer shows as link cards in the text). */
export const resolvePlan = (
  client: MailClient["Service"],
  editor: EditorSession["Service"],
  args: {
    readonly context: PlanContext;
    readonly files: readonly PlannedFile[];
    readonly forwardedIds: readonly string[] | null;
    readonly known: string | null;
  }
) =>
  Effect.gen(function* () {
    const { context, files, forwardedIds, known } = args;

    if (!files.length && !forwardedIds?.length) return PlanOutcome.KeptPlan();
    const content = editor.engine().content();

    const key = JSON.stringify([
      context,
      forwardedIds,
      // The text, not its size: another text of the same size is checked again.
      content.bodyText,
      files,
    ]);

    if (key === known) return PlanOutcome.KeptPlan();

    const common = {
      mailboxId: context.mailboxId,
      ...sentBody(content),
      attachments: files.map((file) =>
        sentAttachment(file.uploadId, file.intent, file.contentId)
      ),
    };

    const payload =
      context.kind === "forward"
        ? {
            ...common,
            kind: "forward" as const,
            sourceEmailId: context.sourceEmailId ?? "",
            forwardedAttachmentIds: forwardedIds ?? [],
          }
        : context.kind === "reply"
          ? {
              ...common,
              kind: "reply" as const,
              sourceEmailId: context.sourceEmailId ?? "",
              mode: context.mode ?? "reply",
              cc: context.cc,
              bcc: context.bcc,
            }
          : { ...common, kind: "compose" as const, subject: context.subject };

    return yield* client.compose.preflight({ payload }).pipe(
      Effect.map((result) =>
        PlanOutcome.PlannedDelivery({
          key,
          linkedUploadIds: result.linkedUploadIds,
          linkedForwardedIds: result.linkedForwardedIds,
        })
      ),
      Effect.catch(() => Effect.succeed(PlanOutcome.FailedPlanDelivery()))
    );
  });

/** The advisory plan while editing (failures show as "Could not check attachment delivery"). */
export class PlanComposerDelivery extends Command.Service<PlanComposerDelivery>()(
  "mail/PlanComposerDelivery",
  { args: PlanArgs, success: PlanOutcome, mode: "switch" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const editor = yield* EditorSession;

      return (args) => resolvePlan(client, editor, args);
    })
  );
}

/** Puts the mailbox's signature below the text, unless it is there. */
export class InsertComposerSignature extends Command.Service<InsertComposerSignature>()(
  "mail/InsertComposerSignature",
  { args: { html: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return ({ html }) =>
        Effect.sync(() => {
          const engine = editor.engine();

          const signature = appendOnceTransaction(
            engine.state,
            parseHtml(html).content
          );

          if (signature) engine.dispatch(signature);
          engine.focus();
        });
    })
  );
}

/** No signature is no blocks, not the blank line an empty text opens with. */
const signatureBlocks = (html: string) =>
  html === "" ? Fragment.empty : parseHtml(html).content;

/** The sender changed: another mailbox's signature takes the place of the last one's, unless that was edited. */
export class SwapComposerSignature extends Command.Service<SwapComposerSignature>()(
  "mail/SwapComposerSignature",
  { args: { was: Schema.String, now: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return ({ was, now }) =>
        Effect.sync(() => {
          const engine = editor.engine();

          const swapped = swapBlocksTransaction(
            engine.state,
            signatureBlocks(was),
            signatureBlocks(now)
          );

          if (swapped) engine.dispatch(swapped);
        });
    })
  );
}

/** The text as it is now (the editor reports edits only after a pause). */
export class ReadComposerText extends Command.Service<ReadComposerText>()(
  "mail/ReadComposerText",
  { args: {}, success: Schema.String }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return () => editor.text;
    })
  );
}

/** Puts focus in the text. */
export class FocusComposerText extends Command.Service<FocusComposerText>()(
  "mail/FocusComposerText",
  {
    args: {
      afterMillis: Schema.optional(Schema.Number),
      /** Only when nothing has it: not taken from what was clicked meanwhile. */
      regain: Schema.optional(Schema.Boolean),
    },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      // A dialog closing hands focus back to its opener first: wait it out.
      return ({ afterMillis, regain }) =>
        Effect.gen(function* () {
          if (afterMillis) yield* Effect.sleep(afterMillis);

          const active = document.activeElement;
          const taken = active !== null && active !== document.body;

          if (!(regain && taken)) yield* editor.focus;
        });
    })
  );
}

/** A module insert (`email.composerInserts`) at the cursor; the message to show when it can't go in. */
export class InsertComposerContent extends Command.Service<InsertComposerContent>()(
  "mail/InsertComposerContent",
  {
    args: {
      content: Schema.Union([
        Schema.Struct({ text: Schema.String }),
        Schema.Struct({
          link: Schema.Struct({ url: Schema.String, text: Schema.String }),
        }),
      ]),
    },
    success: Schema.NullOr(Schema.String),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const editor = yield* EditorSession;

      return ({ content }) =>
        editor.insert(content).pipe(
          Effect.as(null),
          Effect.catch((error) => Effect.succeed(error.message))
        );
    })
  );
}
