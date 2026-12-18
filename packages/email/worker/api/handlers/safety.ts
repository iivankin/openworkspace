import type { AppEnv } from "@open-workspace/core/module";
import {
  createId,
  fail,
  overRateLimit,
  plainJson,
  run,
  timed,
  WorkerRequest,
} from "@open-workspace/core/module";
import {
  normalizeExternalEmailAddress,
  required,
} from "@open-workspace/core/shared";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import { MailApi } from "../../../shared/api/mail-api";
import { normalizeBlockPattern } from "../../../shared/mail-feedback";
import { accessibleMailbox } from "../../mail/access";
import { mayOrganizeMailbox } from "../../mail/capabilities";
import { oneClickFetcher } from "../../mail/demo-routes";
import { readStoredBody } from "../../mail/edge-cache";
import {
  senderIntelPending,
  withSenderIntel,
} from "../../mail/header-metadata";
import {
  emailListKey,
  emailSecurity,
  senderStatus,
} from "../../mail/message-view";
import type { MessageSafetyContext } from "../../mail/message-view";
import { submitOutgoing } from "../../mail/outbound-service";
import { senderLogoUrl } from "../../mail/routes";
import {
  cachedWorkspaceIdentity,
  spamhausDqsKey,
} from "../../mail/security-settings";
import { storedSenderIntel } from "../../mail/sender-intel";
import {
  mailtoUnsubscribeAddress,
  oneClickHost,
  postOneClick,
} from "../../mail/unsubscribe";
import {
  blocksOwnMailDomain,
  cachedWorkspaceBlockPatterns,
  mailboxBlockRefused,
  shareSpamVerdicts,
  workspaceBlockPatterns,
} from "../../mail/workspace-safety";
import { mailboxStub } from "../../mailbox";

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

/**
 * Access to change how the mailbox is organized (the senders it blocks or
 * trusts, among others): `capabilities.ts`' `organizeRefusal`.
 */
export const organizeAccess = (c: Context<AppEnv>, mailboxId: string) =>
  Effect.gen(function* () {
    const access = yield* readAccess(c, mailboxId);

    if (!mayOrganizeMailbox(c, access)) {
      return yield* fail(
        "FORBIDDEN",
        "Only people who manage teams can change a shared inbox's folders, rules, AI sorting and blocked or trusted senders"
      );
    }

    return access;
  });

/** Report spam of messages or conversations, and the verdicts shared with the workspace. */
async function reportSpam(
  env: Env,
  mailboxId: string,
  input: Parameters<ReturnType<typeof mailboxStub>["reportSpam"]>[0]
) {
  const result = await mailboxStub(env, mailboxId).reportSpam(input);

  if (!result) return null;

  if (!result.undoId) {
    await shareSpamVerdicts(env.DB, mailboxId, result.verdicts);
  }

  return result;
}

type UnsubscribeOutcome = {
  readonly outcome: "done" | "requested" | "opened" | "link" | "failed";
  readonly unsubscription: unknown;
  readonly url: string | null;
  readonly detail: string | null;
};

/**
 * POST /messages/:id/unsubscribe: one-click where the sender offers it, else
 * an email to the list from this mailbox, else the sender's page for the
 * person to open. Each attempt is recorded on the list.
 */
async function unsubscribe(
  c: Context<AppEnv>,
  access: NonNullable<Awaited<ReturnType<typeof accessibleMailbox>>>,
  input: { mailboxId: string; messageId: string; method: "auto" | "link" }
) {
  const { mailboxId } = input;
  const user = c.get("user");
  const mailbox = mailboxStub(c.env, mailboxId);

  // Stored at ingestion from the original; never taken from the client. The
  // handler checked the message and its unsubscribe options first.
  const email = required(
    await mailbox.getEmail(input.messageId),
    "the message to unsubscribe from exists"
  );

  const methods = required(
    email.listUnsubscribeJson,
    "the message has unsubscribe options"
  );

  const listKey = required(emailListKey(email), "the message names its list");

  const record = (
    method: "one_click" | "mailto" | "link",
    status: "done" | "requested" | "opened" | "failed",
    target: string | null,
    detail: string | null
  ) =>
    mailbox.recordUnsubscription({
      listKey,
      emailId: email.id,
      method,
      status,
      target,
      detail,
      userId: user.id,
    });

  if (input.method === "link") {
    return {
      outcome: "opened",
      unsubscription: await record(
        "link",
        "opened",
        oneClickHost(
          required(methods.httpsUrl, "a link unsubscribe has the page")
        ),
        null
      ),
      url: methods.httpsUrl,
      detail: null,
    } satisfies UnsubscribeOutcome;
  }

  let detail: string | null = null;

  if (methods.oneClick && methods.httpsUrl) {
    const result = await postOneClick(methods.httpsUrl, oneClickFetcher(c.env));

    if (result.ok) {
      return {
        outcome: "done",
        unsubscription: await record(
          "one_click",
          "done",
          oneClickHost(methods.httpsUrl),
          result.redirected ? `Answered ${result.status} instead of 2xx` : null
        ),
        url: null,
        detail: null,
      } satisfies UnsubscribeOutcome;
    }

    detail = result.detail;
  }

  const listAddress = methods.mailto
    ? mailtoUnsubscribeAddress(methods.mailto)
    : null;

  // Any incoming mail can name a target: one at the workspace's own
  // domain would be a colleague, written to from this person's address.
  const mailto =
    listAddress && !blocksOwnMailDomain(listAddress.toLowerCase())
      ? listAddress
      : null;

  if (listAddress && !mailto) {
    detail = `Won't email ${listAddress} to unsubscribe: it is an address of this workspace`;
  }

  if (mailto && access.canSend) {
    const submission = await submitOutgoing({
      env: c.env,
      requestUrl: c.req.url,
      compose: {
        requestId: crypto.randomUUID(),
        mailboxId,
        userId: user.id,
        to: [mailto],
        cc: [],
        bcc: [],
        subject: "unsubscribe",
        bodyText: "unsubscribe",
        attachments: [],
      },
      conversationId: createId("conv"),
      related: null,
      forwarded: null,
      includeRelatedContext: false,
      fromAddress: access.address,
      fromName: access.displayName,
    });

    const failed = submission.email.transportState === "failed";

    const unsubscription = await record(
      "mailto",
      failed ? "failed" : "requested",
      mailto,
      failed ? submission.email.transportError : detail
    );

    if (!failed) {
      return {
        outcome: "requested",
        unsubscription,
        url: null,
        detail,
      } satisfies UnsubscribeOutcome;
    }

    detail =
      submission.email.transportError ??
      "The unsubscribe email could not be sent";
  }

  if (methods.httpsUrl) {
    // Opening the page is left to the person, in a new tab, after this answer.
    return {
      outcome: "link",
      unsubscription: null,
      url: methods.httpsUrl,
      detail,
    } satisfies UnsubscribeOutcome;
  }

  if (mailto && !access.canSend) return { refusal: "forbidden" } as const;

  return {
    outcome: "failed",
    unsubscription: await record(
      methods.oneClick ? "one_click" : "mailto",
      "failed",
      null,
      detail
    ),
    url: null,
    detail,
  } satisfies UnsubscribeOutcome;
}

export const SafetyHandlers = HttpApiBuilder.group(
  MailApi,
  "safety",
  (handlers) =>
    handlers
      .handle("unsubscribe", ({ params, query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* readAccess(c, query.mailboxId);

          const stored = yield* run(() =>
            mailboxStub(c.env, query.mailboxId).getEmail(params.id)
          );

          if (!stored || stored.direction !== "incoming") {
            return yield* fail("NOT_FOUND", "Message not found");
          }

          const methods = stored.listUnsubscribeJson;

          if (
            !methods ||
            !emailListKey(stored) ||
            (!methods.httpsUrl && !methods.mailto)
          ) {
            return yield* fail(
              "CONFLICT",
              "This message has no unsubscribe option"
            );
          }

          const limited = yield* run(() =>
            overRateLimit(
              c,
              "RATE_LIMIT_20",
              "mail-unsubscribe",
              c.get("user").id
            )
          );

          if (limited) {
            return yield* fail("RATE_LIMITED", "Too many unsubscribe requests");
          }

          if (payload.method === "link" && !methods.httpsUrl) {
            return yield* fail(
              "CONFLICT",
              "This message has no unsubscribe page"
            );
          }

          const result = yield* run(() =>
            unsubscribe(c, access, {
              mailboxId: query.mailboxId,
              messageId: params.id,
              method: payload.method,
            })
          );

          if ("refusal" in result) {
            return yield* fail(
              "FORBIDDEN",
              "Unsubscribing by email requires send access to this mailbox"
            );
          }

          return json({ ok: true as const, ...result });
        })
      )
      .handle("reportMessage", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          const result = yield* run(() =>
            reportSpam(c.env, query.mailboxId, {
              emailId: params.id,
              userId: c.get("user").id,
            })
          );

          if (!result) return yield* fail("NOT_FOUND", "Message not found");

          return json({
            ok: true as const,
            places: result.places,
            undoId: result.undoId,
          });
        })
      )
      .handle("reportConversations", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          // Each conversation's received mail, as moving it into Spam does.
          const result = yield* run(() =>
            reportSpam(c.env, query.mailboxId, {
              conversationIds: [...payload.conversationIds],
              userId: c.get("user").id,
            })
          );

          return json({ ok: true as const, places: result?.places ?? [] });
        })
      )
      .handle("notSpamConversations", ({ query, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* readAccess(c, query.mailboxId);

          // As Not spam does for each conversation's received mail: feedback,
          // trusted senders (for those who may organize the mailbox), and back
          // into the threads they were kept out of.
          const result = yield* run(async () => {
            const done = await mailboxStub(c.env, query.mailboxId).markNotSpam({
              conversationIds: [...payload.conversationIds],
              userId: c.get("user").id,
              trustSenders: mayOrganizeMailbox(c, access),
            });

            await shareSpamVerdicts(
              c.env.DB,
              query.mailboxId,
              done?.verdicts ?? []
            );

            return done;
          });

          return json({ ok: true as const, places: result?.places ?? [] });
        })
      )
      .handle("notSpamMessage", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* readAccess(c, query.mailboxId);

          // Its sender is trusted only by those who may organize the mailbox.
          const result = yield* run(async () => {
            const done = await mailboxStub(c.env, query.mailboxId).markNotSpam({
              emailIds: [params.id],
              userId: c.get("user").id,
              trustSenders: mayOrganizeMailbox(c, access),
            });

            await shareSpamVerdicts(
              c.env.DB,
              query.mailboxId,
              done?.verdicts ?? []
            );

            return done;
          });

          // Where its conversation is now; none when it wasn't in Spam.
          return json({ ok: true as const, places: result?.places ?? [] });
        })
      )
      .handle("blockedSenders", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, params.id);

          const [blocked, workspace] = yield* run(() =>
            Promise.all([
              mailboxStub(c.env, params.id).listBlockedSenders(),
              workspaceBlockPatterns(c.env.DB),
            ])
          );

          return json({
            ok: true as const,
            blocked,
            workspace: [...workspace].map(([pattern, at]) => ({
              pattern,
              blockedAt: at,
            })),
          });
        })
      )
      .handle("blockSender", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const access = yield* organizeAccess(c, params.id);
          const pattern = normalizeBlockPattern(payload.pattern);

          if (!pattern) {
            return yield* fail(
              "BAD_REQUEST",
              "Enter an email address or a domain"
            );
          }

          if (mailboxBlockRefused(access.address, pattern)) {
            return yield* fail(
              "BAD_REQUEST",
              "This mailbox cannot block its own address or domain"
            );
          }

          const result = yield* run(() =>
            mailboxStub(c.env, params.id).blockSender(
              pattern,
              payload.moveExisting
            )
          );

          return json({ ok: true as const, ...result });
        })
      )
      .handle("unblockSender", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);
          const pattern = normalizeBlockPattern(query.pattern);

          const unblocked =
            pattern !== null &&
            (yield* run(() =>
              mailboxStub(c.env, params.id).unblockSender(pattern)
            ));

          if (!unblocked) {
            return yield* fail("NOT_FOUND", "Blocked sender not found");
          }

          return { ok: true as const };
        })
      )
      .handle("trustSender", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);
          yield* run(() =>
            mailboxStub(c.env, params.id).setSenderTrusted(
              normalizeExternalEmailAddress(payload.address),
              payload.trusted
            )
          );

          return { ok: true as const };
        })
      )
      .handle("senderIntel", ({ params, query }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* readAccess(c, query.mailboxId);

          const body = yield* run(async () => {
            const mailbox = mailboxStub(c.env, query.mailboxId);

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

            const view = await timed(c, "do", "message", () =>
              mailbox.getMessageSenderView(params.id)
            );

            if (!view || view.email.direction !== "incoming") return null;
            const stored = view.email;

            const [[identity, workspaceBlocks], bodyHtml] = await Promise.all([
              workspace,
              senderIntelPending(stored) && stored.bodyHtmlR2Key
                ? readStoredBody(c, stored.bodyHtmlR2Key)
                : null,
            ]);

            // Joins the lookup the conversation request started in this isolate.
            const email = await timed(c, "intel", "sender", () =>
              withSenderIntel(c.env, mailbox, stored, {
                bodyHtml,
                workspaceDomains: identity.domains,
                dqsKey: spamhausDqsKey(c.env),
              })
            );

            const safety: MessageSafetyContext = {
              ...view.safety,
              workspaceBlocks,
            };

            return {
              ok: true as const,
              senderIntel: storedSenderIntel(email.senderIntelJson),
              senderIntelPending: false as const,
              security: emailSecurity(email, identity, view.history, safety),
              sender: senderStatus(email, safety),
              senderLogoUrl: senderLogoUrl(email),
            };
          });

          if (!body) return yield* fail("NOT_FOUND", "Message not found");

          return json(body);
        })
      )
);
