import { moduleExtensions } from "@open-workspace/core/ui";
import { Effect, Predicate, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command } from "effect/ui";

import type { MessageDetail } from "../../shared/api/mail-schemas.ts";
import type { MailAction, MessageActionContext } from "../slots.ts";

/**
 * Runs another module's reader action (`email.messageActions`,
 * `email.attachmentActions`) with the app's HttpClient. Issued from the
 * screen, so it finishes when the reader closes.
 */
export class RunModuleAction extends Command.Service<RunModuleAction>()(
  "mail/RunModuleAction",
  {
    args: {
      actionId: Schema.String,
      mailboxId: Schema.String,
      messageId: Schema.String,
      conversationId: Schema.String,
      subject: Schema.String,
      fromName: Schema.NullOr(Schema.String),
      fromAddress: Schema.String,
      date: Schema.String,
      attachment: Schema.NullOr(
        Schema.Struct({
          id: Schema.String,
          filename: Schema.String,
          contentType: Schema.String,
          size: Schema.Number,
        })
      ),
    },
    success: Schema.Struct({
      ok: Schema.Boolean,
      text: Schema.NullOr(Schema.String),
    }),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<HttpClient.HttpClient>();

      return (args) => {
        const outcome = (run: ReturnType<MailAction<MessageActionContext>>) =>
          run.pipe(
            Effect.provide(context),
            Effect.match({
              onSuccess: (text) => ({ ok: true, text: text ?? null }),
              onFailure: (error) => ({
                ok: false,
                text: Predicate.isString(error) ? error : error.message,
              }),
            }),
            Effect.catchDefect(() =>
              Effect.succeed({
                ok: false,
                text: "That didn't work. Try again.",
              })
            )
          );

        if (args.attachment !== null) {
          const action = moduleExtensions("email.attachmentActions").find(
            (item) => item.id === args.actionId
          );

          if (!action) return Effect.succeed({ ok: true, text: null });
          const { attachment } = args;

          return outcome(
            action.run({
              mailboxId: args.mailboxId,
              messageId: args.messageId,
              attachment,
              content: () =>
                Effect.gen(function* () {
                  const http = yield* HttpClient.HttpClient;

                  const response = yield* http.get(
                    `/api/mail/messages/${encodeURIComponent(args.messageId)}/attachments/${encodeURIComponent(attachment.id)}?mailboxId=${encodeURIComponent(args.mailboxId)}`
                  );

                  if (response.status >= 400) {
                    return yield* Effect.fail(
                      "Couldn't download the attachment"
                    );
                  }

                  const bytes = yield* response.arrayBuffer;

                  return new Blob([bytes], { type: attachment.contentType });
                }).pipe(
                  Effect.mapError((error) =>
                    Predicate.isString(error)
                      ? error
                      : "Couldn't download the attachment"
                  )
                ),
            })
          );
        }

        const action = moduleExtensions("email.messageActions").find(
          (item) => item.id === args.actionId
        );

        if (!action) return Effect.succeed({ ok: true, text: null });

        return outcome(
          action.run({
            mailboxId: args.mailboxId,
            messageId: args.messageId,
            conversationId: args.conversationId,
            subject: args.subject,
            from: { name: args.fromName, address: args.fromAddress },
            date: args.date,
          })
        );
      };
    })
  );
}

/**
 * The args of another module's action on a message of the open
 * conversation, or on one of its attachments; `null` when the message or
 * attachment isn't shown any more.
 */
export function moduleActionArgs(input: {
  readonly actionId: string;
  readonly mailboxId: string;
  readonly messages: readonly MessageDetail[];
  readonly messageId: string;
  readonly attachmentId: string | null;
}) {
  const message = input.messages.find((item) => item.id === input.messageId);

  const attachment =
    input.attachmentId === null
      ? null
      : message?.attachments.find((item) => item.id === input.attachmentId);

  if (!message || attachment === undefined) return null;

  return {
    actionId: input.actionId,
    mailboxId: input.mailboxId,
    messageId: input.messageId,
    conversationId: message.conversationId,
    subject: message.subject,
    fromName: message.fromName,
    fromAddress: message.fromAddress,
    date: message.timelineAt,
    attachment:
      attachment === null
        ? null
        : {
            id: attachment.id,
            filename: attachment.filename,
            contentType: (attachment.contentType.split(";")[0] ?? "").trim(),
            size: attachment.size,
          },
  };
}
