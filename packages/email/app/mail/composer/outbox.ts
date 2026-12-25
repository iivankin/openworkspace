/**
 * The outbox: the writes of a draft that must outlive its composer. Saves,
 * sends and discards run here, in a provider mail hosts on the app
 * (`ClientModule.providers`), so closing a composer or leaving Mail
 * interrupts none of them. Each draft's writes run one at a time (queued
 * Commands, grouped by draft), with the version the composer's Model expects
 * as an argument.
 *
 * Composers send their requests (`$.send(MailOutbox, …)`) and read the
 * answers back from its shared value: the last answer for each draft, and
 * the drafts with writes pending, which a composer opening the draft waits
 * out so what it loads is current. Each composer reports its draft id; a
 * draft no composer reports any more was left, and the outbox saves what it
 * kept for it: the draft of a send being prepared, and the edits no save
 * covers yet (`NotedDraft`). A send that fails once its composer went is
 * the outbox's to tell the person about.
 */
import { addToast } from "@open-workspace/core/ui";
import { Context, Effect, Layer, Scheduler, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";

import { isTransient, MailClient, MailTag, toMailError } from "../api.ts";
import { DRAFT_CHANGED, DraftBody } from "./draft-body.ts";
import {
  draftWrite,
  OutboxAnswer,
  outboxRequests,
  SendBody,
  SendTarget,
} from "./outbox-schemas.ts";

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

type Failure = ReturnType<typeof toMailError>;

/** No answer, or the server's own fault: the write may have happened. */
const uncertain = (failure: Failure) =>
  failure.code === "NETWORK" || failure.code === "INTERNAL_ERROR";

/** A write that failed, and the save whose answer was lost, if any. */
type WriteFailure = {
  readonly failure: Failure;
  readonly unconfirmed: DraftBody | null;
};

/**
 * Browsers refuse a keepalive request whose body is over 64 KiB; a larger
 * draft goes as an ordinary request, which a closing page may cut off.
 */
const KEEPALIVE_MAX_BYTES = 60_000;

const fitsKeepalive = (payload: DraftBody & { expectedVersion: number }) =>
  new TextEncoder().encode(JSON.stringify(payload)).byteLength <
  KEEPALIVE_MAX_BYTES;

/**
 * Writes the draft at `expectedVersion`, a lost save first; the version the
 * server holds after.
 */
const writeDraft = (
  client: MailClient["Service"],
  args: {
    readonly mailboxId: string;
    readonly draftId: string;
    readonly expectedVersion: number;
    readonly replay: DraftBody | null;
    readonly body: DraftBody;
    readonly keepalive: boolean;
  }
) =>
  Effect.gen(function* () {
    /** Writes `attempt` at `expectedVersion`; the version the server holds after. */
    const write = (attempt: DraftBody, expectedVersion: number) => {
      const payload = { ...attempt, expectedVersion };

      return client.compose
        .saveDraft({
          params: { id: args.draftId },
          query: { mailboxId: args.mailboxId },
          payload,
        })
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            keepalive: args.keepalive && fitsKeepalive(payload),
          }),
          Effect.map(({ draft }) => draft.version),
          Effect.mapError((error) => {
            const failure = toMailError(error);

            return {
              failure,
              unconfirmed: uncertain(failure) ? attempt : null,
            } satisfies WriteFailure;
          })
        );
    };

    const replayed = args.replay
      ? yield* write(args.replay, args.expectedVersion)
      : args.expectedVersion;

    return args.replay &&
      JSON.stringify(args.replay) === JSON.stringify(args.body)
      ? replayed
      : yield* write(args.body, replayed);
  });

export const OutboxMessage = UiSchema.TaggedEnum({
  ...outboxRequests,
  /** The open composers' draft ids, as they report them. */
  ChangedComposers: { drafts: Schema.Array(Schema.String) },
  /** `notice`: the toast to show (a send that failed after its composer went). */
  FinishedSaveDraft: {
    draftId: Schema.String,
    answer: OutboxAnswer,
    /** What it saved: its edit count and the version the server holds now. */
    saved: Schema.NullOr(
      Schema.Struct({ edits: Schema.Number, version: Schema.Number })
    ),
    notice: Schema.NullOr(
      Schema.Struct({ title: Schema.String, description: Schema.String })
    ),
    /** Refused as signed out: the sign-in page that comes up says so. */
    signedOut: Schema.Boolean,
  },
  FinishedSend: {
    draftId: Schema.String,
    answer: OutboxAnswer,
    failure: Schema.NullOr(
      Schema.Struct({
        message: Schema.String,
        /** No answer or the server's own fault: it may have been sent. */
        uncertain: Schema.Boolean,
        version: Schema.Number,
        unconfirmed: Schema.NullOr(DraftBody),
      })
    ),
  },
  FinishedDiscard: { draftId: Schema.String, answer: OutboxAnswer },
});

export type OutboxMessage = typeof OutboxMessage.Type;

const UNCONFIRMED =
  "Delivery could not be confirmed. Check Sent before sending again.";

const NOT_SENT = "The message was not sent.";

/** What says where the message is, when its send failed after its composer went. */
const SendNotice = Schema.Struct({
  title: Schema.String,
  /** It may have been sent (its draft is then gone, and can't be saved). */
  uncertain: Schema.Boolean,
});

/**
 * Saves a draft. `notice` is set for the draft a failed send left behind,
 * whose composer is gone: the toast says where the message is.
 */
export class SaveOutboxDraft extends Command.Service<SaveOutboxDraft>()(
  "mail/SaveOutboxDraft",
  {
    args: {
      ...draftWrite,
      body: DraftBody,
      edits: Schema.Number,
      notice: Schema.NullOr(SendNotice),
      keepalive: Schema.Boolean,
    },
    success: OutboxMessage,
    mode: "queue",
    group: ["draftId"],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        writeDraft(client, args).pipe(
          Effect.match({
            onSuccess: (version) =>
              OutboxMessage.FinishedSaveDraft({
                draftId: args.draftId,
                answer: OutboxAnswer.SavedDraft({ edits: args.edits, version }),
                saved: { edits: args.edits, version },
                notice:
                  args.notice === null
                    ? null
                    : {
                        title: args.notice.title,
                        description: "Message saved in Drafts.",
                      },
                signedOut: false,
              }),
            onFailure: ({ failure, unconfirmed }) => {
              const changed = failure.code === "DRAFT_CHANGED";

              return OutboxMessage.FinishedSaveDraft({
                draftId: args.draftId,
                answer: OutboxAnswer.FailedSaveDraft({
                  message: changed
                    ? DRAFT_CHANGED
                    : failure.code === "NETWORK"
                      ? "Could not save the draft"
                      : failure.message,
                  stopped: changed,
                  unconfirmed,
                }),
                saved: null,
                notice:
                  args.notice === null
                    ? null
                    : {
                        title: args.notice.title,
                        description:
                          args.notice.uncertain || changed
                            ? UNCONFIRMED
                            : `Could not save the draft: ${failure.message}`,
                      },
                signedOut: failure.code === "UNAUTHORIZED",
              });
            },
          })
        );
    })
  );
}

/**
 * Sends a message: the last save first if its answer was lost, or the first
 * one, then the message, naming the draft so the server deletes it: what is
 * in Drafts wasn't sent. A lost answer or a server failure is asked once
 * more with the same request id.
 */
export class SendOutboxMessage extends Command.Service<SendOutboxMessage>()(
  "mail/SendOutboxMessage",
  {
    args: {
      ...draftWrite,
      /** The message as a draft, when none was saved. */
      unsaved: Schema.NullOr(DraftBody),
      target: SendTarget,
      body: SendBody,
      requestId: Schema.String,
    },
    success: OutboxMessage,
    mode: "queue",
    group: ["draftId"],
    invalidates: () => [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        Effect.gen(function* () {
          const { target, body, draftId, mailboxId } = args;

          const failed = (failure: {
            readonly message: string;
            readonly detail: string | null;
            readonly retryable: boolean;
            readonly version: number;
            readonly unconfirmed: DraftBody | null;
          }) =>
            OutboxMessage.FinishedSend({
              draftId,
              answer: OutboxAnswer.FailedSendMessage(failure),
              failure: {
                message: failure.message,
                uncertain: failure.detail === UNCONFIRMED,
                version: failure.version,
                unconfirmed: failure.unconfirmed,
              },
            });

          const notSent =
            target.kind === "reply"
              ? "Could not send reply"
              : "Could not send message";

          const first = args.replay ?? args.unsaved;

          // A first save refused (Drafts is full, the conversation has another
          // reply) keeps nothing back: the message goes without a draft.
          const saved = first
            ? yield* writeDraft(client, {
                ...args,
                replay: null,
                body: first,
                keepalive: false,
              }).pipe(
                Effect.map(
                  (version) => ({ version, unconfirmed: null }) as const
                ),
                Effect.catch(({ unconfirmed }) =>
                  Effect.succeed({
                    version: args.replay || unconfirmed ? null : 0,
                    unconfirmed,
                  } as const)
                )
              )
            : { version: args.expectedVersion, unconfirmed: null };

          if (saved.version === null) {
            return failed({
              message: notSent,
              detail: NOT_SENT,
              retryable: false,
              version: args.expectedVersion,
              unconfirmed: saved.unconfirmed,
            });
          }

          const { version } = saved;
          const { forwardedAttachmentIds, ...content } = body;

          const common: typeof content & {
            mailboxId: string;
            requestId: string;
            draftId?: string;
            draftVersion?: number;
          } = { mailboxId, ...content, requestId: args.requestId };

          // A saved draft is named, so the server deletes it with the send.
          if (version) {
            common.draftId = draftId;
            common.draftVersion = version;
          }

          const recipients: Pick<SendTarget, "to" | "cc" | "bcc"> & {
            replyTo?: string;
          } = { to: target.to, cc: target.cc, bcc: target.bcc };

          if (target.replyTo) recipients.replyTo = target.replyTo;

          const send =
            target.kind === "reply"
              ? client.compose.reply({
                  params: { id: target.sourceEmailId ?? "" },
                  payload: {
                    ...common,
                    mode: target.mode ?? "reply",
                    cc: target.cc,
                    bcc: target.bcc,
                  },
                })
              : target.kind === "forward"
                ? client.compose.forward({
                    params: { id: target.sourceEmailId ?? "" },
                    payload: {
                      ...common,
                      ...recipients,
                      forwardedAttachmentIds,
                    },
                  })
                : client.compose.send({
                    payload: {
                      ...common,
                      ...recipients,
                      subject: target.subject,
                    },
                  });

          return yield* send.pipe(
            Effect.retry({
              times: 1,
              while: (error) => isTransient(toMailError(error).code),
            }),
            Effect.match({
              onSuccess: (sent) =>
                OutboxMessage.FinishedSend({
                  draftId,
                  answer: OutboxAnswer.SentMessage({
                    result: {
                      messageId: sent.messageId,
                      conversationId: sent.conversationId,
                      transportState: sent.transportState,
                      transportError: sent.transportError,
                      detached: sent.detached,
                      externalizedAttachments: sent.externalizedAttachments,
                      bodyHtml: body.bodyHtml ?? null,
                    },
                  }),
                  failure: null,
                }),
              onFailure: (error) => {
                const failure = toMailError(error);

                return failed({
                  message:
                    failure.code === "NETWORK" ? notSent : failure.message,
                  detail: uncertain(failure) ? UNCONFIRMED : null,
                  retryable: isTransient(failure.code),
                  version,
                  unconfirmed: null,
                });
              },
            })
          );
        });
    })
  );
}

/** Deletes the draft, if one was saved: a lost save is written first, so its version is known. */
export class DiscardOutboxDraft extends Command.Service<DiscardOutboxDraft>()(
  "mail/DiscardOutboxDraft",
  {
    args: { ...draftWrite, stopped: Schema.Boolean },
    success: OutboxMessage,
    mode: "queue",
    group: ["draftId"],
    invalidates: () => [MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        Effect.gen(function* () {
          const { draftId, mailboxId, stopped } = args;
          let version = args.expectedVersion;

          if (args.replay && !stopped) {
            version = yield* writeDraft(client, {
              ...args,
              body: args.replay,
              keepalive: false,
            });
          }

          // A conflicted local copy leaves the other window's revision alone.
          if (!stopped && version) {
            yield* client.compose
              .deleteDraft({
                params: { id: draftId },
                query: { mailboxId, version },
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    ({
                      failure: toMailError(error),
                      unconfirmed: null,
                    }) satisfies WriteFailure
                )
              );
          }

          return OutboxAnswer.DiscardedDraft();
        }).pipe(
          Effect.catch(({ failure, unconfirmed }) =>
            Effect.succeed(
              OutboxAnswer.FailedDiscardDraft({
                message:
                  failure.code === "NETWORK"
                    ? "Could not discard the draft"
                    : failure.message,
                stopped: failure.code === "CONFLICT",
                version: args.expectedVersion,
                unconfirmed: unconfirmed ?? args.replay,
              })
            )
          ),
          Effect.map((answer) =>
            OutboxMessage.FinishedDiscard({ draftId: args.draftId, answer })
          )
        );
    })
  );
}

/* ------------------------------------------------------------------ */
/* The outbox                                                          */
/* ------------------------------------------------------------------ */

/** A draft the outbox would save if its composer went now. */
const KeptDraft = Schema.Struct({
  ...draftWrite,
  body: DraftBody,
  /** The composer's edit count it covers. */
  edits: Schema.Number,
});

type KeptDraft = typeof KeptDraft.Type;

const HeldDraft = Schema.Struct({
  ...KeptDraft.fields,
  /** Its send went: the draft is saved only if that fails with the composer gone. */
  sending: Schema.Boolean,
});

/** The outbox's last answer about a draft; `seq` tells a new one from one already read. */
export const DraftAnswer = Schema.Struct({
  seq: Schema.Number,
  answer: OutboxAnswer,
});

export type DraftAnswer = typeof DraftAnswer.Type;

const OutboxModel = Schema.Struct({
  /** The drafts of sends being prepared or in flight, by draft id. */
  held: Schema.Record(Schema.String, HeldDraft),
  /** Each open composer's edits no save covers yet, by draft id. */
  noted: Schema.Record(Schema.String, KeptDraft),
  /** The version each draft's last save here returned, by draft id. */
  versions: Schema.Record(Schema.String, Schema.Number),
  /** The writes of each draft not finished yet, by draft id. */
  pending: Schema.Record(Schema.String, Schema.Number),
  /** The drafts an open composer reports. */
  open: Schema.Array(Schema.String),
  /** The last answer about each draft that a composer may still read. */
  answers: Schema.Record(Schema.String, DraftAnswer),
  /** The last answer's number. */
  seq: Schema.Number,
});

type OutboxModel = typeof OutboxModel.Type;

const without = <A>(record: Readonly<Record<string, A>>, draftId: string) =>
  Object.fromEntries(Object.entries(record).filter(([id]) => id !== draftId));

/**
 * A kept draft as it should be written now: a save done here since it was
 * kept moved the version on (and settled a lost save).
 */
const current = (model: OutboxModel, kept: KeptDraft) => {
  const known = model.versions[kept.draftId] ?? 0;

  return known > kept.expectedVersion
    ? ({ ...kept, expectedVersion: known, replay: null } satisfies KeptDraft)
    : kept;
};

const saveKept = (kept: KeptDraft, notice: typeof SendNotice.Type | null) =>
  SaveOutboxDraft.make({
    draftId: kept.draftId,
    mailboxId: kept.mailboxId,
    expectedVersion: kept.expectedVersion,
    replay: kept.replay,
    body: kept.body,
    edits: kept.edits,
    notice,
    keepalive: false,
  });

/** One more write of the draft pending. */
const began = (model: OutboxModel, draftId: string) =>
  ({
    ...model,
    pending: { ...model.pending, [draftId]: (model.pending[draftId] ?? 0) + 1 },
  }) satisfies OutboxModel;

/** The answer to a write of the draft: one write fewer pending, and the answer kept while a composer may read it. */
const finished = (
  model: OutboxModel,
  draftId: string,
  answer: OutboxAnswer
) => {
  const left = (model.pending[draftId] ?? 1) - 1;
  const seq = model.seq + 1;

  return forgetAnswer(
    {
      ...model,
      seq,
      pending:
        left > 0
          ? { ...model.pending, [draftId]: left }
          : without(model.pending, draftId),
      answers: { ...model.answers, [draftId]: { seq, answer } },
    },
    draftId
  );
};

/** A draft with no composer and no write pending has nobody to answer. */
function forgetAnswer(model: OutboxModel, draftId: string) {
  const next: OutboxModel =
    model.open.includes(draftId) || model.pending[draftId] !== undefined
      ? model
      : { ...model, answers: without(model.answers, draftId) };

  return next;
}

/**
 * A composer went: closed while its files were checked, the draft held for
 * the send is kept in Drafts; closed with edits no save covered, they are
 * saved.
 */
const leave = (model: OutboxModel, draftId: string) => {
  const holding = model.held[draftId];
  const noted = model.noted[draftId];

  const next = {
    ...model,
    held: holding?.sending ? model.held : without(model.held, draftId),
    noted: without(model.noted, draftId),
  };

  const kept = holding && !holding.sending ? holding : noted;

  return kept
    ? {
        model: began(next, draftId),
        save: saveKept(current(model, kept), null),
      }
    : { model: forgetAnswer(next, draftId), save: null };
};

/**
 * What a page closing now would lose: each open composer's edits no save
 * covers, as `leave` would save them.
 */
const closingSaves = (model: OutboxModel) =>
  model.open.flatMap((draftId) => {
    const holding = model.held[draftId];
    const kept = holding && !holding.sending ? holding : model.noted[draftId];

    return kept ? [current(model, kept)] : [];
  });

/**
 * Saves `saves` if the page is closed for good (not kept to come back to).
 * A closing page takes no more turns of the scheduler, so each write runs
 * now, in the listener, without yielding, up to its `fetch`, whose
 * keepalive request outlives the page. Its answer is not read; a lost save
 * is replayed by the next write if the page lives on.
 */
const saveOnClose = (saves: readonly KeptDraft[]) =>
  Stream.callback<never, never, MailClient>(() =>
    Effect.gen(function* () {
      const client = yield* MailClient;

      const runNow = Effect.runForkWith(
        Context.make(Scheduler.PreventSchedulerYield, true)
      );

      const closing = (event: PageTransitionEvent) => {
        if (event.persisted) return;

        for (const kept of saves) {
          runNow(
            writeDraft(client, { ...kept, replay: null, keepalive: true }).pipe(
              Effect.catch(({ failure }) =>
                Effect.logWarning(
                  "Could not save the draft as the page closed",
                  failure.message
                )
              )
            )
          );
        }
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => window.addEventListener("pagehide", closing)),
        () => Effect.sync(() => window.removeEventListener("pagehide", closing))
      );
    })
  );

const sendToast = (draftId: string, title: string, description: string) =>
  addToast(`send-${draftId}`, title, "error", description);

/**
 * Mail's outbox, hosted on the app (client.ts) with `mailOutboxLayer`, its
 * writes.
 */
export const MailOutbox = Component.define({
  name: "MailOutbox",
  model: OutboxModel,
  message: OutboxMessage,
  shares: {
    value: ({ model }) => ({
      pending: model.pending,
      answers: model.answers,
      versions: model.versions,
    }),
    // The requests a composer sends.
    receives: [
      "RequestedSaveDraft",
      "HeldSendDraft",
      "ReleasedSendDraft",
      "RequestedSend",
      "RequestedDiscard",
      "NotedDraft",
    ],
    // Each composer reports its draft id: one that goes has left.
    collects: {
      schema: Schema.String,
      onChange: (drafts) => OutboxMessage.ChangedComposers({ drafts }),
    },
  },
  restore: false,
}).make({
  init: () => ({
    held: {},
    noted: {},
    versions: {},
    pending: {},
    open: [],
    answers: {},
    seq: 0,
  }),
  subscriptions: ({ model }) => {
    const saves = closingSaves(model);

    return [
      saves.length > 0 &&
        Subscription.make(
          "save-on-close",
          // What changes them, rather than every draft's text.
          saves
            .map(
              (kept) => `${kept.draftId}@${kept.expectedVersion}+${kept.edits}`
            )
            .join(" "),
          () => saveOnClose(saves)
        ),
    ];
  },
  update: {
    RequestedSaveDraft: ($, { _tag, ...save }) =>
      $.set(began($.model, save.draftId)).run(
        SaveOutboxDraft.make({ ...save, notice: null })
      ),

    NotedDraft: ($, { _tag, body, ...kept }) =>
      $.evolve({
        noted: (noted) =>
          body === null
            ? without(noted, kept.draftId)
            : { ...noted, [kept.draftId]: { ...kept, body } },
      }),

    // The held draft covers the edits noted so far.
    HeldSendDraft: ($, { _tag, ...held }) =>
      $.evolve({
        held: (all) => ({
          ...all,
          [held.draftId]: { ...held, edits: 0, sending: false },
        }),
        noted: (noted) => without(noted, held.draftId),
      }),

    ReleasedSendDraft: ($, { draftId }) =>
      $.evolve({ held: (held) => without(held, draftId) }),

    RequestedSend: ($, { _tag, ...send }) => {
      const holding = $.model.held[send.draftId];
      const model = began($.model, send.draftId);

      return $.set({
        ...model,
        held: holding
          ? { ...model.held, [send.draftId]: { ...holding, sending: true } }
          : model.held,
      }).run(
        SendOutboxMessage.make({
          ...send,
          unsaved: send.expectedVersion ? null : (holding?.body ?? null),
        })
      );
    },

    RequestedDiscard: ($, { _tag, ...discard }) => {
      const model = began($.model, discard.draftId);

      return $.set({
        ...model,
        noted: without(model.noted, discard.draftId),
      }).run(DiscardOutboxDraft.make(discard));
    },

    ChangedComposers: ($, { drafts }) => {
      const open = [...new Set(drafts)];

      const left = $.model.open.filter((draftId) => !open.includes(draftId));

      let model: OutboxModel = { ...$.model, open };
      const saves: ReturnType<typeof saveKept>[] = [];

      for (const draftId of left) {
        const went = leave(model, draftId);
        model = went.model;

        if (went.save) saves.push(went.save);
      }

      return $.set(model).run(...saves);
    },

    FinishedSaveDraft: ($, { draftId, answer, saved, notice, signedOut }) => {
      const noted = $.model.noted[draftId];
      const model = finished($.model, draftId, answer);

      const next = $.set(
        saved
          ? {
              ...model,
              versions: { ...model.versions, [draftId]: saved.version },
              // Edits made after it was read stay noted.
              noted:
                noted && noted.edits <= saved.edits
                  ? without(model.noted, draftId)
                  : model.noted,
            }
          : model
      );

      if (signedOut) return next;

      if (notice) {
        return next.send(
          ToastProvider,
          sendToast(draftId, notice.title, notice.description)
        );
      }

      // Edits saved for a composer that went: with no one to read the
      // answer, a failure is said here, or the edits vanish unnoticed.
      return answer._tag === "FailedSaveDraft" &&
        !$.model.open.includes(draftId)
        ? next.send(
            ToastProvider,
            sendToast(draftId, "Could not save your draft", answer.message)
          )
        : next;
    },

    // A send that fails after its composer went keeps the message in Drafts.
    FinishedSend: ($, { draftId, answer, failure }) => {
      const holding = $.model.held[draftId];
      const alone = !$.model.open.includes(draftId);
      const answered = finished($.model, draftId, answer);

      const model = {
        ...answered,
        held: without(answered.held, draftId),
        versions: without(answered.versions, draftId),
      };

      if (!failure || !alone) return $.set(model);

      // What the composer held is saved over the draft the send named. Had it
      // been sent, that draft is gone, and the save is refused. A message that
      // went without a draft and may be sent isn't saved, or it could go twice.
      return holding && (failure.version || !failure.uncertain)
        ? $.set(began(model, draftId)).run(
            saveKept(
              {
                ...holding,
                expectedVersion: failure.version,
                replay: failure.unconfirmed,
              },
              { title: failure.message, uncertain: failure.uncertain }
            )
          )
        : $.set(model).send(
            ToastProvider,
            sendToast(
              draftId,
              failure.message,
              failure.uncertain ? UNCONFIRMED : NOT_SENT
            )
          );
    },

    FinishedDiscard: ($, { draftId, answer }) => {
      const model = finished($.model, draftId, answer);

      return $.set({
        ...model,
        versions: without(model.versions, draftId),
      });
    },
  },
});

/**
 * The outbox's writes, hosted beside it (mail's `layers`), and the client
 * its save on close writes with.
 */
export const mailOutboxLayer = Layer.mergeAll(
  SaveOutboxDraft.layer,
  SendOutboxMessage.layer,
  DiscardOutboxDraft.layer
).pipe(Layer.provideMerge(MailClient.layer));
