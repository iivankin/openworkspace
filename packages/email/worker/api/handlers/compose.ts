import {
  fail,
  normalizeEmail,
  overRateLimit,
  plainJson,
  run,
  translateErrors,
  WorkerRequest,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { apiFailure } from "@open-workspace/core/shared/api";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import type {
  ComposePayload,
  ForwardPayload,
  ReplyPayload,
} from "../../../shared/api/groups/compose";
import { MailApi } from "../../../shared/api/mail-api";
import { EmailSizeLimitError } from "../../../shared/mail";
import { accessibleMailbox } from "../../mail/access";
import { draftView, storeDraft } from "../../mail/draft-routes";
import { draftSenderResolver } from "../../mail/draft-sender";
import { emailSecurity } from "../../mail/message-view";
import {
  ComposerAttachmentLimitError,
  preflightOutgoingAttachments,
} from "../../mail/outbound";
import {
  deferEmailSentWebhook,
  OutgoingRequestConflictError,
} from "../../mail/outbound-service";
import {
  OutgoingContextError,
  resolveForwardContext,
  resolveReplyContext,
} from "../../mail/outgoing-context";
import { dedupeRecipientFields } from "../../mail/recipients";
import { messagePreview, outgoingResponse } from "../../mail/routes";
import { cachedWorkspaceIdentity } from "../../mail/security-settings";
import { sendMessage } from "../../mail/send-message";
import type { SendRequest } from "../../mail/send-message";
import { withSignature } from "../../mail/signatures";
import {
  createComposerUploadIntent,
  discardComposerUploads,
  finalizeComposerUpload,
  UploadValidationError,
} from "../../mail/uploads";
import { cachedWorkspaceBlockPatterns } from "../../mail/workspace-safety";
import { mailboxStub } from "../../mailbox";
import type { Email } from "../../mailbox/schema";

// What sending and uploading refuse, as the mail routes' `onError` answered.
translateErrors((error) => {
  if (error instanceof EmailSizeLimitError) {
    return apiFailure("TOO_LARGE", error.message);
  }

  if (
    error instanceof ComposerAttachmentLimitError ||
    error instanceof UploadValidationError
  ) {
    return apiFailure("BAD_REQUEST", error.message);
  }

  if (error instanceof OutgoingRequestConflictError) {
    return apiFailure("CONFLICT", error.message);
  }

  if (error instanceof OutgoingContextError) {
    return apiFailure(error.code, error.message);
  }

  return undefined;
});

/** Answers with `body` as JSON carries it (Dates as strings), for the endpoint's Schema to encode. */
// SAFETY: the endpoint's success schema describes the body's JSON form
// (Dates as ISO strings), and HttpApi checks it when encoding the response.
const json = <A, B>(body: B) => plainJson(body) as A;

const access = (
  c: Context<AppEnv>,
  mailboxId: string,
  need: "read" | "send",
  message: string
) =>
  Effect.gen(function* () {
    const found = yield* run(() => accessibleMailbox(c, mailboxId, need));

    if (!found) return yield* fail("FORBIDDEN", message);

    return found;
  });

const SEND_ACCESS = "You can read this mailbox but not send from it.";

/** The outgoing fields with the defaults the zod schemas filled in. */
function content<
  T extends {
    readonly bodyText?: string;
    readonly storedImages?: readonly {
      readonly ownerId: string;
      readonly contentId: string;
    }[];
    readonly attachments?: readonly {
      readonly uploadId: string;
      readonly disposition?: "attachment" | "inline";
      readonly contentId?: string;
    }[];
  },
>(payload: T) {
  return {
    ...payload,
    bodyText: payload.bodyText ?? "",
    storedImages: [...(payload.storedImages ?? [])],
    attachments: (payload.attachments ?? []).map((file) => ({
      ...file,
      disposition: file.disposition ?? ("attachment" as const),
    })),
  };
}

function addressed<
  T extends {
    readonly to?: readonly string[];
    readonly cc?: readonly string[];
    readonly bcc?: readonly string[];
    readonly replyTo?: string;
  },
>(payload: T) {
  return {
    ...dedupeRecipientFields({
      to: [...(payload.to ?? [])],
      cc: [...(payload.cc ?? [])],
      bcc: [...(payload.bcc ?? [])],
    }),
    ...(payload.replyTo !== undefined && {
      replyTo: normalizeEmail(payload.replyTo),
    }),
  };
}

// SAFETY: the decoded payload has the message's fields; the schema types its
// arrays readonly, and sending only reads them.
const composeMessage = (payload: ComposePayload) =>
  ({
    ...content(payload),
    ...addressed(payload),
    subject: payload.subject ?? "",
  }) as Extract<SendRequest, { kind: "new" }>["message"];

// SAFETY: the decoded payload has the message's fields; the schema types its
// arrays readonly, and sending only reads them.
const replyMessage = (payload: ReplyPayload) =>
  ({
    ...content(payload),
    ...(payload.cc && { cc: payload.cc.map(normalizeEmail) }),
    ...(payload.bcc && { bcc: payload.bcc.map(normalizeEmail) }),
  }) as Extract<SendRequest, { kind: "reply" }>["message"];

// SAFETY: the decoded payload has the message's fields; the schema types its
// arrays readonly, and sending only reads them.
const forwardMessage = (payload: ForwardPayload) =>
  ({
    ...content(payload),
    ...addressed(payload),
    ...(payload.forwardedAttachmentIds && {
      forwardedAttachmentIds: [...payload.forwardedAttachmentIds],
    }),
  }) as Extract<SendRequest, { kind: "forward" }>["message"];

/** Sends from the request's mailbox: 201 when the message is new, 200 when the request id was sent already. */
const sendFrom = (request: SendRequest) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    const mailbox = yield* access(
      c,
      request.message.mailboxId,
      "send",
      SEND_ACCESS
    );

    const sent = yield* run(() =>
      sendMessage({
        env: c.env,
        requestUrl: c.req.url,
        sender: c.get("user"),
        mailbox,
        request,
      })
    );

    const body = outgoingResponse(sent.email, sent.detached);

    if (!sent.inserted) {
      return HttpServerResponse.jsonUnsafe(body, { status: 200 });
    }

    return json<typeof body, typeof body>(body);
  });

export const ComposeHandlers = HttpApiBuilder.group(
  MailApi,
  "compose",
  (handlers) =>
    handlers
      .handle("send", ({ payload }) =>
        sendFrom({ kind: "new", message: composeMessage(payload) })
      )
      .handle("reply", ({ params, payload }) =>
        sendFrom({
          kind: "reply",
          sourceEmailId: params.id,
          message: replyMessage(payload),
        })
      )
      .handle("forward", ({ params, payload }) =>
        sendFrom({
          kind: "forward",
          sourceEmailId: params.id,
          message: forwardMessage(payload),
        })
      )
      .handle("sendAgain", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);
          const stub = mailboxStub(c.env, query.mailboxId);
          const message = yield* run(() => stub.getEmail(params.id));

          if (!message || message.direction !== "outgoing") {
            return yield* fail("NOT_FOUND", "Outgoing message not found");
          }

          const resent = yield* run(() =>
            stub.resendOutgoing(message.id, c.req.url)
          );

          if (!resent) {
            return yield* fail(
              "CONFLICT",
              "Only failed or unconfirmed messages can be sent again"
            );
          }

          deferEmailSentWebhook({
            env: c.env,
            mailboxId: query.mailboxId,
            email: resent,
          });

          return json({
            ok: true as const,
            messageId: resent.id,
            transportState: resent.transportState,
            transportError: resent.transportError,
          });
        })
      )
      .handle("forwardSource", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(
            c,
            query.mailboxId,
            "read",
            "Mailbox access is required"
          );

          const view = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).getMessageSenderView(params.id)
          );

          if (!view) {
            return yield* fail("NOT_FOUND", "Forwarded message not found");
          }

          const { email } = view;

          const [identity, workspaceBlocks] = yield* run(() =>
            Promise.all([
              cachedWorkspaceIdentity(c.env.DB),
              cachedWorkspaceBlockPatterns(c.env.DB),
            ])
          );

          return json({
            ok: true as const,
            message: {
              ...messagePreview(email),
              attachments: email.attachmentsJson.map(
                ({ id, filename, size }) => ({ id, filename, size })
              ),
              security: emailSecurity(email, identity, view.history, {
                ...view.safety,
                workspaceBlocks,
              }),
            },
          });
        })
      )
      .handle("preflight", ({ payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const input = content(payload);
          const user = c.get("user");

          const mailbox = yield* access(
            c,
            input.mailboxId,
            "send",
            SEND_ACCESS
          );

          const limited = yield* run(() =>
            overRateLimit(
              c,
              "RATE_LIMIT_120",
              "mail-attachment-preflight",
              `${user.id}:${input.mailboxId}`
            )
          );

          if (limited) {
            return yield* fail("RATE_LIMITED", "Too many attachment checks");
          }

          const result = yield* run(async () => {
            let subject = input.kind === "compose" ? (input.subject ?? "") : "";
            let related: Email | null = null;
            let forwarded: Email | null = null;
            let includeRelatedContext = false;

            if (input.kind === "forward") {
              const context = await resolveForwardContext({
                env: c.env,
                mailboxId: input.mailboxId,
                sourceEmailId: input.sourceEmailId,
              });

              forwarded = context.source;
              subject = context.subject;
            } else if (input.kind === "reply") {
              const context = await resolveReplyContext({
                env: c.env,
                mailboxId: input.mailboxId,
                ownAddress: mailbox.address,
                sourceEmailId: input.sourceEmailId,
                mode: input.mode,
                cc: input.cc?.map(normalizeEmail),
                bcc: input.bcc?.map(normalizeEmail),
              });

              related = context.source;
              subject = context.subject;
              includeRelatedContext = context.includeRelatedContext;
            }

            const message = await withSignature({
              env: c.env,
              sender: user,
              mailbox,
              kind: input.kind === "compose" ? "new" : "reply",
              message: input,
            });

            return preflightOutgoingAttachments({
              env: c.env,
              compose: {
                mailboxId: input.mailboxId,
                userId: user.id,
                subject,
                bodyText: message.bodyText,
                bodyHtml: message.bodyHtml,
                inlineImages: message.inlineImages,
                attachments: message.attachments,
                forwardedAttachmentIds:
                  input.kind === "forward"
                    ? input.forwardedAttachmentIds && [
                        ...input.forwardedAttachmentIds,
                      ]
                    : undefined,
              },
              related,
              forwarded,
              includeRelatedContext,
            });
          });

          return { ok: true as const, ...result };
        })
      )
      .handle("createUpload", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const user = c.get("user");
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);

          const limited = yield* run(() =>
            overRateLimit(c, "RATE_LIMIT_30", "mail-upload", user.id)
          );

          if (limited) {
            return yield* fail("RATE_LIMITED", "Too many attachment uploads");
          }

          const upload = yield* run(() =>
            createComposerUploadIntent({
              env: c.env,
              mailboxId: query.mailboxId,
              userId: user.id,
              filename: payload.filename,
              contentType: payload.contentType,
              size: payload.size,
            })
          );

          return { ok: true as const, upload };
        })
      )
      .handle("completeUpload", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);

          const upload = yield* run(() =>
            finalizeComposerUpload({
              env: c.env,
              mailboxId: query.mailboxId,
              userId: c.get("user").id,
              uploadId: params.id,
            })
          );

          return { ok: true as const, upload };
        })
      )
      .handle("discardUpload", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);
          yield* run(() =>
            discardComposerUploads({
              env: c.env,
              mailboxId: query.mailboxId,
              userId: c.get("user").id,
              uploadIds: [params.id],
            })
          );

          return { ok: true as const };
        })
      )
      .handle("recipientSuggestions", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const mailbox = yield* access(
            c,
            params.id,
            "read",
            "Mailbox access is required"
          );

          const suggestions = yield* run(() =>
            mailboxStub(c.env, params.id).suggestRecipients(
              mailbox.address,
              query.q ?? "",
              query.limit ?? 8
            )
          );

          return json({ ok: true as const, suggestions });
        })
      )
      .handle("drafts", ({ query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);

          const { drafts, version } = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).versionedDrafts(
              c.get("user").id
            )
          );

          return json({
            ok: true as const,
            drafts: drafts.map((draft) => draftView(draft)),
            version,
          });
        })
      )
      .handle("draft", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const mailbox = yield* access(
            c,
            query.mailboxId,
            "send",
            SEND_ACCESS
          );

          const row = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).draftForEditor(
              c.get("user").id,
              params.id
            )
          );

          if (!row) return yield* fail("NOT_FOUND", "Draft was not found");

          const sender = yield* run(() =>
            draftSenderResolver(c.env, mailbox)(row.parent)
          );

          return json({
            ok: true as const,
            draft: draftView(row.draft, sender.address),
          });
        })
      )
      .handle("saveDraft", ({ params, query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const mailbox = yield* access(
            c,
            query.mailboxId,
            "send",
            SEND_ACCESS
          );

          const result = yield* run(() =>
            storeDraft(
              { env: c.env, user: c.get("user"), mailbox },
              params.id,
              {
                expectedVersion: payload.expectedVersion,
                kind: payload.kind,
                sourceEmailId: payload.sourceEmailId ?? null,
                forwardedAttachmentIds: payload.forwardedAttachmentIds
                  ? [...payload.forwardedAttachmentIds]
                  : null,
                conversationId: payload.conversationId ?? null,
                replyMode: payload.replyMode ?? null,
                to: [...(payload.to ?? [])],
                cc: [...(payload.cc ?? [])],
                bcc: [...(payload.bcc ?? [])],
                replyTo: payload.replyTo ?? null,
                subject: payload.subject ?? "",
                bodyText: payload.bodyText ?? "",
                bodyHtml: payload.bodyHtml ?? null,
                editorHtml: payload.editorHtml ?? null,
                attachments: (payload.attachments ?? []).map((file) => ({
                  ...file,
                  disposition: file.disposition ?? "attachment",
                })),
                storedImages: [...(payload.storedImages ?? [])],
              }
            )
          );

          if (result.status === "invalid") {
            return yield* fail("BAD_REQUEST", result.message);
          }

          if (result.status === "limit") {
            return yield* fail(
              "CONFLICT",
              "Too many drafts: send or discard some first"
            );
          }

          if (result.status === "conflict") {
            const changed = {
              ok: false,
              error: {
                code: "DRAFT_CHANGED",
                message: "This draft was changed in another window",
              },
              draft: result.draft ? draftView(result.draft) : null,
            } as const;

            return yield* Effect.fail(
              json<
                {
                  readonly ok: false;
                  readonly error: {
                    readonly code: "DRAFT_CHANGED";
                    readonly message: string;
                  };
                  readonly draft: never;
                },
                typeof changed
              >(changed)
            );
          }

          return json({ ok: true as const, draft: draftView(result.draft) });
        })
      )
      .handle("discardDrafts", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);

          const discarded = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).discardDrafts(
              c.get("user").id,
              payload.drafts.map((draft) => ({ ...draft }))
            )
          );

          return { ok: true as const, discarded };
        })
      )
      .handle("deleteDraft", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* access(c, query.mailboxId, "send", SEND_ACCESS);

          const deleted = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).deleteDraft(
              c.get("user").id,
              params.id,
              query.version
            )
          );

          if (!deleted && query.version !== undefined) {
            return yield* fail(
              "CONFLICT",
              "This draft changed or was removed. Reopen it before discarding."
            );
          }

          return { ok: true as const };
        })
      )
);
