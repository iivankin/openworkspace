import type { AppEnv } from "@open-workspace/core/module";
import {
  aiFeatureEnabled,
  aiModel,
  aiObjectRunner,
  overRateLimit,
  fail,
  plainJson,
  run,
  timed,
  WorkerRequest,
} from "@open-workspace/core/module";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import type { BulkConversationAction } from "../../../shared/api/groups/conversations";
import { MailApi } from "../../../shared/api/mail-api";
import { DRAFTS_FOLDER_ID } from "../../../shared/folder-order";
import { CONVERSATION_PAGE_SIZE } from "../../../shared/mail";
import { remoteImageUrls } from "../../../shared/mail-remote";
import { MAX_TRANSLATION_CHARACTERS } from "../../../shared/mail-translation";
import { accessibleMailbox } from "../../mail/access";
import { translateEmailSegments } from "../../mail/ai-translation";
import { mayOrganizeMailbox } from "../../mail/capabilities";
import {
  decodeConversationCursor,
  encodeConversationCursor,
} from "../../mail/conversation-cursor";
import { draftView } from "../../mail/draft-routes";
import { mailboxDraftSenders } from "../../mail/draft-sender";
import { readStoredBody } from "../../mail/edge-cache";
import {
  headerAuthentication,
  senderIntelPending,
  withSenderIntel,
} from "../../mail/header-metadata";
import { listMailboxUsersByIds } from "../../mail/mailbox-directory";
import { emailSecurity } from "../../mail/message-view";
import type { MessageSafetyContext } from "../../mail/message-view";
import { mailboxAliases } from "../../mail/outgoing-context";
import { signRemoteToken } from "../../mail/remote-token";
import { buildReplyPlan } from "../../mail/reply-plan";
import {
  conversationPageView,
  deletedPlaces,
  messagePreview,
  runInBackground,
  toMessageDetail,
} from "../../mail/routes";
import {
  cachedWorkspaceIdentity,
  spamhausDqsKey,
} from "../../mail/security-settings";
import { storedSenderIntel } from "../../mail/sender-intel";
import {
  cachedWorkspaceBlockPatterns,
  shareSpamVerdicts,
} from "../../mail/workspace-safety";
import { mailboxStub } from "../../mailbox";

type MailboxAccess = NonNullable<Awaited<ReturnType<typeof accessibleMailbox>>>;

/** Answers with `body` as JSON carries it (Dates as strings), for the endpoint's Schema to encode. */
// SAFETY: the endpoint's success schema describes the body's JSON form
// (Dates as ISO strings), and HttpApi checks it when encoding the response.
const json = <A, B>(body: B) => plainJson(body) as A;

const readAccess = (c: Context<AppEnv>, mailboxId: string) =>
  Effect.gen(function* () {
    const access = yield* run(() => accessibleMailbox(c, mailboxId, "read"));

    if (!access) return yield* fail("FORBIDDEN", "Mailbox access is required");

    return access;
  });

const cursorOf = (cursor: string | undefined, message: string) =>
  Effect.gen(function* () {
    const value = cursor?.trim();

    if (!value) return null;
    const decoded = decodeConversationCursor(value);

    if (!decoded) return yield* fail("BAD_REQUEST", message);

    return decoded;
  });

/** GET /conversations/:id: the page, its messages' bodies, readers, sender facts and remote image tokens. */
async function conversationView(
  c: Context<AppEnv>,
  access: MailboxAccess,
  input: {
    readonly id: string;
    readonly mailboxId: string;
    readonly limit: number;
    readonly cursor: ReturnType<typeof decodeConversationCursor>;
    readonly match: string | undefined;
  }
) {
  const { mailboxId } = input;
  const self = c.get("user");
  const currentUserId = self.id;
  const mailbox = mailboxStub(c.env, mailboxId);

  // Workspace-wide inputs come from this isolate's cache when it has them,
  // and otherwise load from D1 alongside the mailbox call.
  const workspace = timed(c, "d1", "workspace", () =>
    Promise.all([
      cachedWorkspaceIdentity(c.env.DB),
      cachedWorkspaceBlockPatterns(c.env.DB),
    ])
  );

  // Awaited below, unless the mailbox call fails or finds nothing first.
  workspace.catch((error) =>
    console.warn("Workspace inputs failed to load", error)
  );

  const view = await timed(c, "do", "conversation", () =>
    mailbox.getConversationView(
      input.id,
      currentUserId,
      input.limit,
      input.cursor,
      c.get("authKind") === "session" && access.canSend,
      input.match
    )
  );

  if (!view) return null;

  const otherReaderIds = [
    ...new Set(view.readStates.map((readState) => readState.userId)),
  ].filter((userId) => userId !== currentUserId);

  const [readers, [identity, workspaceBlocks], bodies, aliases] =
    await Promise.all([
      otherReaderIds.length
        ? timed(c, "d1", "readers", () =>
            listMailboxUsersByIds(c.env.DB, mailboxId, otherReaderIds)
          )
        : [],
      workspace,
      Promise.all(
        view.messages.map((stored) =>
          stored.bodyHtmlR2Key ? readStoredBody(c, stored.bodyHtmlR2Key) : null
        )
      ),
      timed(c, "d1", "aliases", () => mailboxAliases(c.env.DB, mailboxId)),
    ]);

  /** One proxy token per remote image URL in the HTML (remote-token.ts). */
  const remoteTokens = async (bodyHtml: string) =>
    Object.fromEntries(
      await Promise.all(
        remoteImageUrls(bodyHtml).map(
          async (url) =>
            [
              url,
              await signRemoteToken(
                c.env.MAIL_REMOTE_KEY,
                currentUserId,
                mailboxId,
                url
              ),
            ] as const
        )
      )
    );

  const readerById = new Map([
    [self.id, { id: self.id, name: self.name }],
    ...readers.map((reader) => [reader.id, reader] as const),
  ]);

  const readStatesByEmail = new Map<string, typeof view.readStates>();

  for (const readState of view.readStates) {
    const states = readStatesByEmail.get(readState.emailId) ?? [];
    states.push(readState);
    readStatesByEmail.set(readState.emailId, states);
  }

  const safety: MessageSafetyContext = { ...view.safety, workspaceBlocks };

  const intelContext = (bodyHtml: string | null) => ({
    bodyHtml,
    workspaceDomains: identity.domains,
    dqsKey: spamhausDqsKey(c.env),
  });

  // The browser gets the conversation at once and the sender lookups (DNS,
  // up to SENDER_INTEL_BUDGET_MS) from a follow-up request, while they run
  // here in the background; other clients get them inline.
  const inline = c.get("authKind") !== "session";
  const now = Date.now();

  const ownAddresses = [
    access.address,
    ...aliases.map((alias) => alias.address),
  ];

  const messages = await Promise.all(
    view.messages.map(async (stored, index) => {
      const bodyHtml = bodies[index] ?? null;
      let email = stored;
      let intelPending = false;

      if (senderIntelPending(stored, now)) {
        if (inline) {
          email = await timed(c, "intel", "sender", () =>
            withSenderIntel(c.env, mailbox, stored, intelContext(bodyHtml))
          );
        } else {
          intelPending = true;
          runInBackground(
            withSenderIntel(c.env, mailbox, stored, intelContext(bodyHtml))
          );
        }
      }

      const readStates = readStatesByEmail.get(email.id) ?? [];

      return {
        ...toMessageDetail(
          email,
          ownAddresses,
          identity,
          view.history,
          safety,
          bodyHtml,
          {
            isRead:
              (email.direction === "outgoing" && access.kind === "personal") ||
              readStates.some(
                (readState) => readState.userId === currentUserId
              ),
            viewedBy: readStates.flatMap((readState) => {
              const reader = readerById.get(readState.userId);

              return reader
                ? [
                    {
                      userId: reader.id,
                      name: reader.name,
                      readAt: readState.readAt,
                    },
                  ]
                : [];
            }),
          }
        ),
        senderIntelPending: intelPending,
        remoteTokens: bodyHtml ? await remoteTokens(bodyHtml) : null,
      };
    })
  );

  const source = view.replyDraftSource;

  const replyDraftSource = source && {
    ...messagePreview(source),
    security: emailSecurity(source, identity, view.history, safety),
    replyPlan: buildReplyPlan(ownAddresses, source),
  };

  return {
    ok: true as const,
    version: view.version,
    replyDraftSource,
    pinnedMessageId: view.pinnedMessageId,
    replyDraft: view.replyDraft ? draftView(view.replyDraft) : null,
    mailboxState: view.mailboxState,
    folderId: view.folderId,
    hasIncoming: view.hasIncoming,
    hasOutgoing: view.hasOutgoing,
    translationEnabled: aiFeatureEnabled("email.translation"),
    messageCount: view.messageCount,
    unreadCount: view.unreadCount,
    nextCursor: view.next ? encodeConversationCursor(view.next) : null,
    messages,
  };
}

/** The conversation ids as the zod schema left them: trimmed and each once. */
const uniqueIds = (ids: readonly string[]) => [
  ...new Set(ids.map((id) => id.trim())),
];

export const ConversationsHandlers = HttpApiBuilder.group(
  MailApi,
  "conversations",
  (handlers) =>
    handlers
      .handle("list", ({ query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* readAccess(c, query.mailboxId);

          const cursor = yield* cursorOf(
            query.cursor,
            "Conversation cursor is invalid"
          );

          const folder = query.folder?.trim() || "inbox";
          const search = query.search?.trim();

          const senders =
            folder === DRAFTS_FOLDER_ID
              ? yield* run(() => mailboxDraftSenders(c.env.DB, access))
              : undefined;

          const page = yield* run(() =>
            timed(c, "do", "conversations", () =>
              mailboxStub(c.env, query.mailboxId).listConversations(
                c.get("user").id,
                folder,
                query.limit ?? CONVERSATION_PAGE_SIZE,
                cursor,
                search,
                query.unreadOnly === "true",
                senders
              )
            )
          );

          if (!page) return yield* fail("NOT_FOUND", "Folder not found");

          return json({
            ok: true as const,
            ...conversationPageView(page, access.address),
          });
        })
      )
      .handle("undoSpam", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          const restored = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).undoSpamDecision(
              c.get("user").id,
              payload.undoId
            )
          );

          if (!restored) {
            return yield* fail(
              "CONFLICT",
              "Could not undo this spam decision. The mail or sender changed, or Undo expired."
            );
          }

          return { ok: true as const };
        })
      )
      .handle("bulk", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const { mailboxId } = query;
          const user = c.get("user");
          const access = yield* readAccess(c, mailboxId);
          const input: BulkConversationAction = payload;
          const conversationIds = uniqueIds(input.conversationIds);
          const stub = mailboxStub(c.env, mailboxId);

          if (input.type === "read") {
            const updatedCount = yield* run(() =>
              stub.bulkSetConversationRead(
                user.id,
                conversationIds,
                input.isRead
              )
            );

            // Marked read or unread, they stay where they are.
            return json({ ok: true as const, updatedCount, places: [] });
          }

          if (input.type === "update") {
            const { update } = input;

            if (
              update.mailboxState === undefined &&
              update.folderId === undefined
            ) {
              return yield* fail("BAD_REQUEST", "Update: No changes supplied");
            }

            const undo = input.undo ?? false;

            if (
              !undo &&
              update.folderId &&
              update.mailboxState &&
              update.mailboxState !== "active"
            ) {
              return yield* fail(
                "BAD_REQUEST",
                "Mailbox state: Moving to a custom folder requires the active mailbox state"
              );
            }

            // Out of Spam it is a verdict for anyone who reads the mailbox;
            // trusting its senders, only for those who may organize it. An
            // Undo only puts them back: no verdict, nobody trusted.
            const by: Parameters<typeof stub.bulkUpdateConversations>[3] = undo
              ? { userId: null, trustSenders: false, undo: true }
              : {
                  userId: user.id,
                  trustSenders: mayOrganizeMailbox(c, access),
                  ...(input.offerUndo !== undefined && {
                    offerUndo: input.offerUndo,
                  }),
                };

            const placed = yield* run(
              async () =>
                await stub.bulkUpdateConversations(
                  conversationIds,
                  input.sourceFolderId.trim(),
                  update,
                  by
                )
            );

            if (placed === null) {
              return yield* fail(
                "NOT_FOUND",
                "Source or target folder not found"
              );
            }

            if (!placed.undoId) {
              yield* run(() =>
                shareSpamVerdicts(c.env.DB, mailboxId, placed.verdicts)
              );
            }

            return json({
              ok: true as const,
              updatedCount: placed.moved.length,
              undoId: placed.undoId ?? undefined,
              places: placed.places,
            });
          }

          if (!access.canSend) {
            return yield* fail(
              "FORBIDDEN",
              "Send access is required to delete conversations permanently"
            );
          }

          // Those still in Trash go; the person hears how many.
          const result = yield* run(() =>
            stub.permanentlyDeleteConversations(conversationIds)
          );

          return json({
            ok: true as const,
            updatedCount: result.deletedIds.length,
            places: deletedPlaces(result.deletedIds),
          });
        })
      )
      .handle("get", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* readAccess(c, query.mailboxId);

          const cursor = yield* cursorOf(
            query.cursor,
            "Message cursor is invalid"
          );

          const view = yield* run(() =>
            conversationView(c, access, {
              id: params.id,
              mailboxId: query.mailboxId,
              limit: query.limit ?? 25,
              cursor,
              match: query.match,
            })
          );

          if (!view) return yield* fail("NOT_FOUND", "Conversation not found");

          return json(view);
        })
      )
      .handle("setMessageRead", ({ params, query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          const updated = yield* run(() =>
            timed(c, "do", "read", async () => {
              const result = await mailboxStub(
                c.env,
                query.mailboxId
              ).setMessageRead(c.get("user").id, params.id, payload.isRead);

              return result
                ? {
                    previousVersion: result.previousVersion,
                    version: result.version,
                  }
                : null;
            })
          );

          if (!updated) return yield* fail("NOT_FOUND", "Message not found");

          return {
            ok: true as const,
            previousVersion: updated.previousVersion,
            version: updated.version,
          };
        })
      )
      .handle("translate", ({ params, query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          const model = aiFeatureEnabled("email.translation")
            ? yield* run(() => aiModel(c.env, "email.translation"))
            : null;

          if (!model) {
            return yield* fail(
              "CONFLICT",
              "Translation is not configured for this workspace"
            );
          }

          const limited = yield* run(() =>
            overRateLimit(
              c,
              "RATE_LIMIT_20",
              "mail-translation",
              c.get("user").id
            )
          );

          if (limited) {
            return yield* fail("RATE_LIMITED", "Too many translation requests");
          }

          const message = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).getEmail(params.id)
          );

          if (!message) return yield* fail("NOT_FOUND", "Message not found");
          const segments = payload.segments.map((segment) => segment.trim());

          if (segments.join("").length > MAX_TRANSLATION_CHARACTERS) {
            return yield* fail(
              "BAD_REQUEST",
              "Message is too long to translate"
            );
          }

          const translations = yield* Effect.tryPromise(() =>
            translateEmailSegments({
              segments,
              language: payload.language.trim(),
              run: aiObjectRunner(model),
            })
          ).pipe(
            Effect.catch(() =>
              fail("BAD_GATEWAY", "Could not translate this message")
            )
          );

          return { ok: true as const, translations };
        })
      )
      .handle("authentication", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);
          const mailbox = mailboxStub(c.env, query.mailboxId);
          const message = yield* run(() => mailbox.getEmail(params.messageId));

          if (!message?.rawMimeR2Key || message.direction !== "incoming") {
            return yield* fail("NOT_FOUND", "Original message not found");
          }

          const from = message.fromJson[0]?.address ?? "";

          const [identity, history] = yield* run(() =>
            Promise.all([
              cachedWorkspaceIdentity(c.env.DB),
              mailbox.getSenderHistory(from ? [from] : []),
            ])
          );

          return json({
            ok: true as const,
            original: {
              subject: message.subject,
              from: message.fromJson[0]?.address ?? "unknown@invalid",
              to: message.toJson.map((recipient) => recipient.address),
              messageId: message.messageIdHeader,
              receivedAt: message.timelineAt.toISOString(),
              envelopeFrom: message.envelopeFrom,
              envelopeTo: message.envelopeTo,
            },
            authentication: headerAuthentication(message),
            security: emailSecurity(message, identity, history),
            senderIntel: storedSenderIntel(message.senderIntelJson),
          });
        })
      )
);
