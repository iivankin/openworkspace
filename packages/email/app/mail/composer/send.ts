/**
 * A send, on the composer's side: `SettleComposerSend` settles which files
 * go as links (so what is sent is what the person sees) and reads the
 * message as it will go; the `MailOutbox` (outbox.ts) then sends it. The
 * Model checked the files first (none uploading or failed, within limits).
 */
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { composerBodyLimitError } from "../../../shared/mail.ts";
import { EditorSession } from "../../editor/editor-session.ts";
import { MailClient } from "../api.ts";
import {
  ComposerFiles,
  documentFiles,
  planned,
  projection,
  sentAttachment,
} from "./files.ts";
import { holdsOnlyOpening } from "./opening.ts";
import { SendBody, SendTarget } from "./outbox-schemas.ts";
import type { SentResult } from "./outbox-schemas.ts";
import {
  hasMessageBody,
  PlanOutcome,
  resolvePlan,
  sentBody,
} from "./session.ts";
import { ComposerUploads } from "./uploads.ts";

/** A send's request id, kept for a retry of the same message (`key`). */
export const SendAttempt = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
});

export type SendAttempt = typeof SendAttempt.Type;

export const SettleOutcome = UiSchema.TaggedEnum({
  /** `claimed`: the files it sends, the Worker's once it is sent. */
  SettledSend: {
    body: SendBody,
    attempt: SendAttempt,
    plan: PlanOutcome,
    claimed: Schema.Array(Schema.String),
  },
  RefusedSend: { message: Schema.String, plan: PlanOutcome },
});

export type SettleOutcome = typeof SettleOutcome.Type;

/** The plan's answer applied to the files. */
export const withPlan = (files: ComposerFiles, plan: PlanOutcome) =>
  PlanOutcome.match(plan, {
    PlannedDelivery: (answer) => planned(files, answer),
    FailedPlanDelivery: () => ({ ...files, planKey: null, planError: true }),
    KeptPlan: () => files,
  });

/** The message's uploads as a delivery plan asks about them. */
export const plannedFiles = (files: ComposerFiles) =>
  documentFiles(files).flatMap((file) =>
    file.uploadId
      ? [
          {
            uploadId: file.uploadId,
            intent: file.intent,
            contentId: file.contentId,
          },
        ]
      : []
  );

/**
 * Gets the message ready to send: the delivery plan settled, something to
 * send. The request id is the last attempt's when the same message goes
 * again (it may have been sent), else a new one.
 */
export class SettleComposerSend extends Command.Service<SettleComposerSend>()(
  "mail/SettleComposerSend",
  {
    args: {
      mailboxId: Schema.String,
      target: SendTarget,
      openingText: Schema.String,
      reopened: Schema.Boolean,
      /** The saved draft's version the send names. */
      version: Schema.Number,
      attempt: Schema.NullOr(SendAttempt),
      files: ComposerFiles,
    },
    success: SettleOutcome,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const editor = yield* EditorSession;
      const uploads = yield* ComposerUploads;

      return ({
        mailboxId,
        target,
        openingText,
        reopened,
        version,
        attempt,
        files,
      }) =>
        Effect.gen(function* () {
          yield* editor.flush;

          const plan = yield* resolvePlan(client, editor, {
            context: {
              mailboxId,
              kind: target.kind,
              subject: target.subject,
              sourceEmailId: target.sourceEmailId,
              mode: target.mode,
              cc: target.cc,
              bcc: target.bcc,
              forwardedAttachmentIds: null,
            },
            files: plannedFiles(files),
            forwardedIds:
              target.kind === "forward"
                ? files.forwarded.map((file) => file.id)
                : null,
            known: files.planKey,
          });

          const refuse = (message: string) =>
            SettleOutcome.RefusedSend({ message, plan });

          if (plan._tag === "FailedPlanDelivery") {
            return refuse("Could not check attachment delivery");
          }

          // The text shows the links as they will go before it is read.
          const next = withPlan(files, plan);
          yield* uploads.show({ mailboxId, ...projection(next) });
          editor.engine().reconcileAssets();
          const content = editor.engine().content();
          const bodyLimit = composerBodyLimitError(content);

          if (bodyLimit) return refuse(bodyLimit);

          const submitted = documentFiles(next).filter(
            (file) => file.status === "uploaded" && file.uploadId
          );

          if (
            target.kind !== "forward" &&
            (!(hasMessageBody(content) || submitted.length) ||
              (!reopened &&
                holdsOnlyOpening(
                  content.bodyText,
                  submitted.length,
                  openingText
                )))
          ) {
            return refuse(
              target.kind === "reply"
                ? "Add text or a file to the reply before sending"
                : "Add text or a file to the message before sending"
            );
          }

          const linked = new Set(content.linkedAssetIds);

          const attachments = submitted.flatMap((file) => {
            if (!file.uploadId) return [];

            // A linked inline image goes as a plain attachment.
            return [
              file.intent === "inline" && linked.has(file.id)
                ? sentAttachment(file.uploadId, "attachment", null)
                : sentAttachment(file.uploadId, file.intent, file.contentId),
            ];
          });

          const body: SendBody = {
            ...sentBody(content),
            attachments,
            forwardedAttachmentIds: next.forwarded.map((file) => file.id),
          };

          // Sending saves a message never saved first, as version 1
          // (outbox.ts): its retry is the same message.
          const key = JSON.stringify([target, body, Math.max(version, 1)]);

          return SettleOutcome.SettledSend({
            body,
            attempt:
              attempt?.key === key ? attempt : { id: crypto.randomUUID(), key },
            plan,
            claimed: submitted.map((file) => file.id),
          });
        });
    })
  );
}

/** What a sent message's toast says (as the old app's notifyOutboundResult). */
export function sentToast(result: SentResult, kind: "message" | "reply") {
  const label = kind === "reply" ? "Reply" : "Message";

  if (result.transportState === "failed") {
    return {
      title:
        result.transportError || `${label} could not be prepared for sending`,
      type: "error",
    } as const;
  }

  if (result.transportState === "unconfirmed") {
    return {
      title: result.transportError
        ? `${result.transportError} Submission was not confirmed.`
        : "Submission was not confirmed; automatic resend is disabled",
      type: "warning",
    } as const;
  }

  if (result.externalizedAttachments) {
    return {
      title:
        result.externalizedAttachments === 1
          ? "1 large attachment sent as a 30-day download link"
          : `${result.externalizedAttachments} large attachments sent as 30-day download links`,
      type: "success",
    } as const;
  }

  return {
    title:
      kind === "reply"
        ? result.detached
          ? "Private reply sent"
          : "Reply sent"
        : "Message sent",
    type: "success",
  } as const;
}
