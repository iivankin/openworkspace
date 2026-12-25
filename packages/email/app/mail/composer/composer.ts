/**
 * A message being written: the floating compose window (a new message, a
 * forward, a reopened draft; full screen on a phone) or the reply in the
 * reader. Its files are its Model's (files.ts), uploaded by
 * `ComposerUploads` (uploads.ts), with the rich-text editor on top
 * (session.ts); its writes go through the `MailOutbox` (outbox.ts), so they
 * outlive it.
 *
 * - The save protocol is the Model's (composer-protocol.ts).
 * - Autosave: about two seconds after edits stop, at once when the page is
 *   hidden (another app, a closed tab: the OS may discard it unasked), when
 *   it minimizes or closes, and before leaving with unsaved edits
 *   (`Router.blocked`).
 * - Send: Send or Cmd/Ctrl+Enter; the draft is deleted by the server.
 * - Files: "Add attachments" (this device or another module's source),
 *   the toolbar's image button, paste or drop; straight to R2.
 *
 * Its parts: composer-model.ts (state and derived facts),
 * composer-protocol.ts (saves, sends, discards), composer-view.ts and
 * composer-files-view.ts (what it looks like).
 */
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription } from "effect/ui";
import { HtmlCommand, HtmlFiles } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { SavedDraft } from "../../../shared/api/groups/compose.ts";

import "./composer.css";
import { EditorSession } from "../../editor/editor-session.ts";
import { composerLayer } from "./composer-layer.ts";
import {
  AfterSave,
  askingDiscard,
  ccValue,
  ChipTitle,
  ComposerDef,
  ComposerEvents,
  ComposerMessage,
  ComposerOverlay,
  ComposerPhase,
  ComposerStatus,
  discarding,
  draftFields,
  emptyValue,
  fieldsBlank,
  isReady,
  isReplyMode,
  keepsWindow,
  kindOf,
  MinimizeButton,
  openMenu,
  recipientsOf,
  replyAction,
  replyOpening,
  ReplySection,
  ReplyToInput,
  saving,
  sending,
  sendTarget,
  unsaved,
  uploadFailed,
  uploading,
} from "./composer-model.ts";
import type { $, ComposerModel, ComposerProps } from "./composer-model.ts";
import {
  afterSaved,
  cancelDiscard,
  changedFiles,
  clickedClose,
  closeNow,
  draftWrite,
  edited,
  failedSave,
  skippedSave,
  startDiscard,
  startMailboxChange,
  startSave,
  startSend,
  toast,
  waitForSave,
} from "./composer-protocol.ts";
import { composerView } from "./composer-view.ts";
import { DRAFT_CHANGED } from "./draft-body.ts";
import {
  admit,
  documentFiles,
  emptyFiles,
  isInlineImage,
  limitError,
  removed,
  planSubject,
  removedForwarded,
  retried,
  took,
} from "./files.ts";
import type { ComposerFiles, FileIntent } from "./files.ts";
import { RetryNavigation } from "./leave.ts";
import {
  holdsOnlyOpening,
  loadsSaved,
  Opening,
  openingSignatureHtml,
  openingTextOf,
  PrepareComposer,
  signatureBlockHtml,
} from "./opening.ts";
import { OutboxAnswer, OutboxRequest } from "./outbox-schemas.ts";
import { MailOutbox } from "./outbox.ts";
import type { DraftAnswer } from "./outbox.ts";
import { SuggestRecipients } from "./recipient-field.ts";
import { recipientField, recordCcEdits } from "./recipients.ts";
import {
  plannedFiles,
  sentToast,
  SettleComposerSend,
  withPlan,
} from "./send.ts";
import {
  FocusComposerText,
  InsertComposerContent,
  InsertComposerSignature,
  PlanComposerDelivery,
  ReadComposerText,
  RemoveComposerAsset,
  SwapComposerSignature,
} from "./session.ts";
import {
  ComposerUploads,
  showFiles,
  TakeComposerFiles,
  UploadComposerFile,
  withUpload,
} from "./uploads.ts";

const BUSY = "Wait for the message to finish sending";

/** Uploads a taken file; its reports come back as `ReportedUpload`. */
const upload = (model: ComposerModel, id: string, replaces: string | null) =>
  UploadComposerFile.make({ id, mailboxId: model.mailboxId, replaces }).pipe(
    Command.map((event) => ComposerMessage.ReportedUpload({ event }))
  );

/**
 * Takes chosen files (images go inline, others attach) unless the limits
 * refuse them; `TookFiles` adds them where they were dropped.
 */
function addFiles(
  $: $,
  model: ComposerModel,
  groups: readonly (readonly [readonly File[], FileIntent])[],
  position: number | null
) {
  if (!groups.some(([files]) => files.length)) return $.set(model);

  if (sending(model)) {
    return $.set(model).send(ToastProvider, toast("files", BUSY));
  }

  const taken: File[] = [];
  const takes = [];
  let error: string | null = null;

  for (const [files, intent] of groups) {
    if (!files.length) continue;
    const admitted = admit(model.files, files, intent, taken);
    error ??= admitted.error;

    if (!admitted.accepted.length) continue;
    taken.push(...admitted.accepted);
    takes.push(
      TakeComposerFiles.make({
        files: admitted.accepted,
        intent,
        position,
      }).pipe(Command.map((result) => ComposerMessage.TookFiles(result)))
    );
  }

  const step = $.set(model).run(...takes);

  return error ? step.send(ToastProvider, toast("files", error)) : step;
}

/** Files dropped on the composer or its text: images go in where they fall, other files attach. */
const addDropped = ($: $, files: readonly File[], position: number | null) =>
  // Taken and ignored while it sends.
  sending($.model)
    ? $.evolve({ dragging: false })
    : addFiles(
        $,
        { ...$.model, dragging: false },
        [
          [files.filter(isInlineImage), "inline"],
          [files.filter((file) => !isInlineImage(file)), "attachment"],
        ],
        position
      );

/** A reply is written below the whole conversation: it comes into sight, with Send if it fits. */
const showReply = HtmlCommand.scrollIntoView(
  ReplySection,
  () => Component.noop,
  { block: "nearest" }
);

/** The files the text holds, now and as they change. */
const shownFiles = Stream.unwrap(
  Effect.gen(function* () {
    const uploads = yield* ComposerUploads;

    return uploads.shown;
  })
);

/** Files pasted or dropped on the text. */
const droppedOnText = Stream.unwrap(
  Effect.gen(function* () {
    const editor = yield* EditorSession;

    return editor.files;
  })
);

/** Loads the draft: what it opens with, and its files and editor. */
const prepareComposer = (props: ComposerProps) =>
  PrepareComposer.make({
    draftId: props.id,
    mailbox: props.mailbox,
    opening: props.opening,
    userName: props.userName,
  }).pipe(
    Command.map((outcome) =>
      outcome._tag === "Prepared"
        ? ComposerMessage.OpenedComposer(outcome)
        : outcome._tag === "FailedPrepare"
          ? ComposerMessage.FailedOpenComposer(outcome)
          : ComposerMessage.FoundNothingSaved()
    )
  );

/**
 * The props with the draft the conversation's page holds left out once it was
 * saved here since: what was typed last is only in the saved one, which loads.
 */
function latestOpening({ props, reads }: $) {
  const { opening } = props;

  if (opening._tag !== "Reply" || opening.draft === undefined) return props;
  const saved = reads.outbox.versions[props.id] ?? 0;
  const { draft, ...rest } = opening;
  const held = Schema.decodeUnknownOption(SavedDraft)(draft);

  return Option.isSome(held) && held.value.version < saved
    ? { ...props, opening: Opening.Reply(rest) }
    : props;
}

/** Done waiting for the outbox: the draft loads, and answers from before were for a composer that went. */
const prepare = ($: $, model: ComposerModel) =>
  $.set({
    ...model,
    status: ComposerStatus.Opening(),
    answered: $.reads.outbox.answers[$.props.id]?.seq ?? 0,
  }).run(prepareComposer(latestOpening($)));

/**
 * What the outbox says now: waiting to load, the draft loads once no write
 * of it is pending; open, a new answer to its write goes on with it.
 */
function readOutbox($: $) {
  const { model, props } = $;
  const { outbox } = $.reads;

  if (model.status._tag === "Waiting") {
    return outbox.pending[props.id] ? $.model : prepare($, model);
  }

  const latest: DraftAnswer | undefined = outbox.answers[props.id];

  if (!latest || latest.seq <= model.answered) return $.model;

  return answered($, { ...model, answered: latest.seq }, latest.answer);
}

/**
 * A send failed or was refused: the footer says why (a toast, for a window
 * minimized to its chip), and the text takes back the focus.
 */
const failedSend = (
  $: $,
  model: ComposerModel,
  files: ComposerFiles,
  text: string
) => {
  const step = changedFiles(
    $,
    { ...model, phase: ComposerPhase.Editing() },
    files
  ).evolve({ sendError: text });

  return $.props.minimized
    ? step.send(ToastProvider, toast("send", text))
    : step.run(
        // Once the text takes edits again.
        FocusComposerText.make({ afterMillis: 60, regain: true }).pipe(
          Command.asNoop
        )
      );
};

/** The outbox's answer to the composer's last write. */
const answered = ($: $, model: ComposerModel, answer: OutboxAnswer) =>
  OutboxAnswer.match(answer, {
    SavedDraft: (saved) =>
      afterSaved($, {
        ...model,
        savedEdits: Math.max(model.savedEdits, saved.edits),
        version: saved.version,
        unconfirmed: null,
        saveError: null,
      }),

    FailedSaveDraft: (failure) =>
      failedSave($, model, {
        message: failure.message,
        stopped: failure.stopped,
        unconfirmed: failure.unconfirmed,
        lastSavedKey: "",
      }),

    SentMessage: ({ result }) => {
      const sent = sentToast(
        result,
        $.props.presentation === "reply" ? "reply" : "message"
      );

      // The Worker owns the files it sent; the rest go with the composer.
      const files = { ...model.files, retain: false };

      return $.set({
        ...model,
        phase: ComposerPhase.Editing(),
        sendAttempt: null,
        stopped: true,
        savedEdits: model.edits,
        files,
      })
        .run(showFiles(model.mailboxId, files))
        .send(ToastProvider, toast("sent", sent.title, sent.type))
        .emit(ComposerEvents.Sent({ result }))
        .emit(ComposerEvents.Closed({ ended: true }));
    },

    // A send that may have gone keeps its request id for the next try.
    FailedSendMessage: (failure) =>
      failedSend(
        $,
        {
          ...model,
          sendAttempt: failure.retryable ? model.sendAttempt : null,
          version: failure.version,
          // The send saved the message, never saved before, as it is.
          savedEdits:
            failure.version && !model.version && !model.unconfirmed
              ? model.edits
              : model.savedEdits,
          unconfirmed: failure.unconfirmed,
        },
        { ...model.files, claimed: [] },
        failure.detail
          ? `${failure.message.replace(/\.$/u, "")}. ${failure.detail}`
          : failure.message
      ),

    // Its uploads go with it.
    DiscardedDraft: () =>
      $.set({
        ...model,
        phase: ComposerPhase.Editing(),
        stopped: true,
        savedEdits: model.edits,
        files: { ...model.files, retain: false },
      })
        .run(showFiles(model.mailboxId, { ...model.files, retain: false }))
        .emit(ComposerEvents.Closed({ ended: true })),

    FailedDiscardDraft: (failure) =>
      $.set({
        ...model,
        phase: ComposerPhase.Editing(),
        stopped: model.stopped || failure.stopped,
        version: failure.version,
        unconfirmed: failure.unconfirmed,
      })
        .send(ToastProvider, toast("discard", failure.message))
        // It stays: a reply waiting for it to make way doesn't open later.
        .emit(ComposerEvents.KeptDraft()),
  });

/** The page going out of sight (another app, a tab closed or switched): what isn't saved may be lost. */
const pageHidden = Stream.callback<"hidden" | "pagehide">((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const hidden = () => {
        if (document.visibilityState === "hidden") {
          Queue.offerUnsafe(queue, "hidden");
        }
      };

      const leaving = () => Queue.offerUnsafe(queue, "pagehide");
      document.addEventListener("visibilitychange", hidden);
      window.addEventListener("pagehide", leaving);

      return { hidden, leaving };
    }),
    ({ hidden, leaving }) =>
      Effect.sync(() => {
        document.removeEventListener("visibilitychange", hidden);
        window.removeEventListener("pagehide", leaving);
      })
  )
);

export const ComposerNoDeps = ComposerDef.make({
  // A saved draft waits for the outbox to finish writing it first (`CheckedOutbox`).
  init: ($) => {
    const waits = loadsSaved($.props.opening);

    const opened = $.set({
      status: waits ? ComposerStatus.Waiting() : ComposerStatus.Opening(),
      answered: 0,
      mailboxId: $.props.mailbox.id,
      to: emptyValue,
      cc: emptyValue,
      bcc: emptyValue,
      ccEdits: {},
      ccTyped: "",
      replyTo: "",
      showCc: false,
      showBcc: false,
      showReplyTo: false,
      openedField: null,
      subject: "",
      replyMode: $.props.opening._tag === "Reply" ? $.props.opening.mode : null,
      bodyText: "",
      openingText: "",
      reopened: false,
      forward: null,
      fromAddress: null,
      files: emptyFiles,
      phase: ComposerPhase.Editing(),
      edits: 0,
      savedEdits: 0,
      saveError: null,
      sendError: null,
      stopped: false,
      version: 0,
      unconfirmed: null,
      lastSavedKey: "",
      sendAttempt: null,
      overlay: null,
      passing: false,
      dragging: false,
    });

    // Restored (Back), it waits like a saved draft: `restore` says "waiting".
    return waits
      ? opened
      : opened.run(Command.skipOnRestore(prepareComposer($.props)));
  },
  update: {
    // Nothing to open again: the reply box comes back, a window closes.
    FoundNothingSaved: ($) => {
      const { model } = $;

      return closeNow($, model, true);
    },

    FailedOpenComposer: ($, message) =>
      $.evolve({ status: ComposerStatus.Failed({ message: message.message }) }),

    OpenedComposer: ($, message) => {
      const { model, props } = $;
      const p = message.prepared;

      const step = $.set({
        ...model,
        status: ComposerStatus.Ready(),
        to: recipientField(p.to),
        cc: recipientField(p.cc),
        bcc: recipientField(p.bcc),
        ccEdits:
          props.presentation === "reply" && p.reopened
            ? recordCcEdits(
                recipientField(replyAction(props, p.replyMode)?.cc ?? [])
                  .recipients,
                recipientField(p.cc).recipients,
                {}
              )
            : {},
        showCc: p.cc.length > 0,
        showBcc: p.bcc.length > 0,
        showReplyTo: p.replyTo !== "",
        replyTo: p.replyTo,
        subject: p.subject,
        replyMode: p.replyMode ?? replyOpening(props)?.mode ?? null,
        version: p.version,
        openingText: p.openingText,
        reopened: p.reopened,
        forward: p.forward,
        fromAddress: p.fromAddress,
        files: p.files,
      })
        .emit(ComposerEvents.ChangedSubject({ subject: p.subject }))
        .run(
          // What was shared uploads now.
          ...p.files.held.flatMap((file) =>
            file.status === "uploading" ? [upload(model, file.id, null)] : []
          ),
          // Asked for now; one saved with the conversation leaves it at its top.
          ...(props.presentation === "reply" && !loadsSaved(props.opening)
            ? [showReply]
            : []),
          // A new message or forward starts in To (its autofocus), the rest in the text.
          ...(props.presentation === "window" &&
          !p.reopened &&
          p.to.length === 0
            ? []
            : [FocusComposerText.make({}).pipe(Command.asNoop)])
        );

      return p.notice
        ? step.send(ToastProvider, toast("files", p.notice))
        : step;
    },

    TookFiles: ($, { files, position }) => {
      const { model } = $;

      return changedFiles(
        $,
        model,
        took(model.files, files),
        files,
        position
      ).run(...files.map((file) => upload(model, file.id, null)));
    },

    ReportedUpload: ($, { event }) =>
      changedFiles($, $.model, withUpload($.model.files, event)),

    ChangedShownFiles: ($, { ids }) =>
      changedFiles($, $.model, { ...$.model.files, shown: ids }),

    DroppedOnText: ($, { files, position }) => addDropped($, files, position),

    // Counted at once, so closing or leaving right after typing saves it.
    StartedBodyEdit: ($) => edited($, {}),

    ChangedBody: ($, message) => {
      const { model } = $;

      return message.text === model.bodyText && model.edits > 0
        ? $.model
        : edited($, { bodyText: message.text });
    },

    ChangedTo: ($, message) => edited($, { to: message.value }),

    ChangedCc: ($, message) => {
      const { model, props } = $;

      if (props.presentation === "reply") {
        const before = ccValue(props, model).recipients;

        return edited($, {
          ccEdits: recordCcEdits(
            before,
            message.value.recipients,
            model.ccEdits
          ),
          ccTyped: message.value.input,
          showCc: true,
        });
      }

      return edited($, { cc: message.value });
    },

    ChangedBcc: ($, message) => edited($, { bcc: message.value }),

    UpdatedSubject: ($, message) =>
      edited($, { subject: message.value }).emit(
        ComposerEvents.ChangedSubject({ subject: message.value })
      ),

    // On to the text, as mail apps do.
    FinishedSubject: ($) =>
      $.run(FocusComposerText.make({}).pipe(Command.asNoop)),

    UpdatedReplyTo: ($, message) => edited($, { replyTo: message.value }),

    ClickedShowCc: ($) => $.evolve({ showCc: true, openedField: "cc" }),

    ClickedShowBcc: ($) => $.evolve({ showBcc: true, openedField: "bcc" }),

    ClickedShowReplyTo: ($) =>
      $.evolve({ showReplyTo: true }).run(
        HtmlCommand.focus(ReplyToInput, () => Component.noop)
      ),

    PickedFrom: ($, message) => {
      const { model } = $;
      const next = { ...model, overlay: null };

      if (message.mailboxId === model.mailboxId || sending(model)) {
        return $.set(next);
      }

      const change = AfterSave.SwitchMailbox({ mailboxId: message.mailboxId });

      // The old mailbox's draft is deleted once the save in flight is done.
      return saving(model)
        ? $.set(waitForSave(next, change))
        : startMailboxChange($, next, message.mailboxId);
    },

    ChangedMailbox: ($, message) => {
      const { model, props } = $;
      const kind = kindOf(props, model) === "compose" ? "new" : "reply";

      const signature = (mailboxId: string) => {
        const mailbox = props.mailboxes.find(({ id }) => id === mailboxId);

        return mailbox
          ? openingSignatureHtml(mailbox, kind, props.userName)
          : "";
      };

      const was = signature(model.mailboxId);
      const now = signature(message.mailboxId);

      // The next save writes a new draft in the new mailbox.
      return edited($, {
        mailboxId: message.mailboxId,
        fromAddress: null,
        version: 0,
        unconfirmed: null,
        lastSavedKey: "",
        // Holding only a signature it's still blank.
        openingText:
          model.openingText === openingTextOf(was)
            ? openingTextOf(now)
            : model.openingText,
        // Files taken out, kept for undo, are the last mailbox's.
        files: { ...model.files, held: documentFiles(model.files) },
      }).run(SwapComposerSignature.make({ was, now }).pipe(Command.asNoop));
    },

    // The menu's items are the plan's modes.
    PickedReplyMode: ($, message) =>
      isReplyMode(message.mode)
        ? edited($, { replyMode: message.mode, overlay: null }).run(showReply)
        : $.model,

    ElapsedAutosaveDelay: ($) => {
      const { model } = $;

      return model.phase._tag === "Editing" && unsaved(model)
        ? startSave($, model)
        : $.model;
    },

    HidPage: ($) => {
      const { model } = $;

      return model.phase._tag === "Editing" && unsaved(model)
        ? startSave($, model, null, true)
        : $.model;
    },

    ElapsedPlanDelay: ($) => {
      const { model, props } = $;

      return !isReady(model) || sending(model)
        ? $.model
        : $.run(
            PlanComposerDelivery.make({
              context: {
                mailboxId: model.mailboxId,
                kind: kindOf(props, model),
                subject: model.subject,
                sourceEmailId: draftFields(props, model).sourceEmailId,
                mode: draftFields(props, model).replyMode,
                cc: recipientsOf(props, model).cc,
                bcc: recipientsOf(props, model).bcc,
                forwardedAttachmentIds: null,
              },
              files: plannedFiles(model.files),
              forwardedIds:
                kindOf(props, model) === "forward"
                  ? model.files.forwarded.map((file) => file.id)
                  : null,
              known: model.files.planKey,
            }).pipe(
              Command.map((plan) => ComposerMessage.PlannedDelivery({ plan }))
            )
          );
    },

    // A send settles its own plan.
    PlannedDelivery: ($, { plan }) =>
      sending($.model)
        ? $.model
        : changedFiles($, $.model, withPlan($.model.files, plan)),

    ReadDraft: ($, message) => {
      const { model, props } = $;
      const { read, edits, keepalive } = message;

      if (model.stopped) {
        return failedSave($, model, {
          message: DRAFT_CHANGED,
          stopped: true,
          unconfirmed: model.unconfirmed,
          lastSavedKey: model.lastSavedKey,
        });
      }

      // Discarded meanwhile, unchanged, or blank and never saved.
      if (
        discarding(model) ||
        read.key === model.lastSavedKey ||
        (model.version === 0 && model.unconfirmed === null && read.blank)
      ) {
        return skippedSave($, edits);
      }

      if (read.limit) {
        return failedSave($, model, {
          message: read.limit,
          stopped: false,
          unconfirmed: model.unconfirmed,
          lastSavedKey: model.lastSavedKey,
        });
      }

      return $.set({ ...model, lastSavedKey: read.key }).send(
        MailOutbox,
        OutboxRequest.RequestedSaveDraft({
          ...draftWrite(props, model),
          body: read.body,
          edits,
          keepalive,
        })
      );
    },

    CheckedOutbox: ($) => readOutbox($),

    ChangedOutbox: ($) => readOutbox($),

    ReadNotedDraft: ($, { _tag, ...noted }) =>
      $.send(MailOutbox, OutboxRequest.NotedDraft(noted)),

    ClickedSend: ($) => {
      const { model, props } = $;

      if (!isReady(model) || sending(model) || discarding(model)) {
        return $.model;
      }

      const recipients = recipientsOf(props, model);

      const reject = (text: string) => $.evolve({ sendError: text });

      if (
        props.presentation === "reply" &&
        !replyAction(props, model.replyMode)
      ) {
        return reject("Reply is no longer available");
      }

      if (recipients.error) return reject(recipients.error);

      const mailbox =
        props.mailboxes.find((m) => m.id === model.mailboxId) ?? props.mailbox;

      if (!mailbox.canSend) return reject("This mailbox is read-only");

      if (model.stopped) {
        return reject("This draft changed. Reopen it before sending.");
      }

      const next = { ...model, overlay: null };

      // A save in flight goes first: the send names the version it writes.
      return saving(model)
        ? $.set(waitForSave(next, AfterSave.Send()))
        : startSend($, next);
    },

    ReadSendDraft: ($, message) => {
      const { model, props } = $;
      const refuse = (text: string) => failedSend($, model, model.files, text);

      if (uploading(model)) {
        return refuse("Wait for attachments to finish uploading");
      }

      if (uploadFailed(model)) {
        return refuse("Retry or remove failed attachments");
      }

      const limit = limitError(model.files);

      if (limit) return refuse(limit);

      // Kept in Drafts if the composer goes before the message does.
      return $.send(
        MailOutbox,
        OutboxRequest.HeldSendDraft({
          ...draftWrite(props, model),
          body: message.read.body,
        })
      ).run(
        SettleComposerSend.make({
          mailboxId: model.mailboxId,
          target: sendTarget(props, model),
          openingText: model.openingText,
          reopened: model.reopened,
          version: model.version,
          attempt: model.sendAttempt,
          files: model.files,
        }).pipe(
          Command.map((outcome) =>
            outcome._tag === "SettledSend"
              ? ComposerMessage.SettledSend(outcome)
              : ComposerMessage.RefusedSend(outcome)
          )
        )
      );
    },

    RefusedSend: ($, message) => {
      const { model, props } = $;

      return failedSend(
        $,
        model,
        withPlan(model.files, message.plan),
        message.message
      ).send(
        MailOutbox,
        OutboxRequest.ReleasedSendDraft({ draftId: props.id })
      );
    },

    SettledSend: ($, message) => {
      const { model, props } = $;

      return changedFiles(
        $,
        { ...model, sendAttempt: message.attempt },
        {
          ...withPlan(model.files, message.plan),
          claimed: message.claimed,
        }
      ).send(
        MailOutbox,
        OutboxRequest.RequestedSend({
          ...draftWrite(props, model),
          target: sendTarget(props, model),
          body: message.body,
          requestId: message.attempt.id,
        })
      );
    },

    ClickedClose: ($) => clickedClose($, $.model),

    ClickedMinimize: ($) => {
      const { model } = $;
      // Restored, focus is the window's, not the field's.
      const next = { ...model, overlay: null, openedField: null };

      return (
        unsaved(model) && model.phase._tag === "Editing"
          ? startSave($, next)
          : $.set(next)
      )
        .emit(ComposerEvents.RequestedMinimize())
        .run(HtmlCommand.focus(ChipTitle, () => Component.noop));
    },

    ClickedRestore: ($) =>
      $.emit(ComposerEvents.RequestedRestore()).run(
        HtmlCommand.focus(MinimizeButton, () => Component.noop)
      ),

    ClickedDiscard: ($) => {
      const { model, props } = $;

      if (sending(model) || discarding(model)) return $.model;

      // A reply holding nothing goes without asking; read the text as it is now.
      return props.presentation === "reply" &&
        !model.reopened &&
        fieldsBlank(props, model)
        ? $.run(
            ReadComposerText.make({}).pipe(
              Command.map((text) =>
                ComposerMessage.ReadDiscardText({ text, replacing: false })
              )
            )
          )
        : $.evolve({
            overlay: ComposerOverlay.ConfirmDiscard({ replacing: false }),
          });
    },

    // The conversation keeps one reply draft: this one goes, asking first
    // unless it holds nothing; one already gone just closes.
    AskedToMakeWay: ($) => {
      const { model, props } = $;

      if (model.stopped) return $.emit(ComposerEvents.Closed({ ended: true }));

      // Going already: its Closed lets the other reply open.
      if (discarding(model)) return $.model;

      if (sending(model)) return $.emit(ComposerEvents.KeptDraft());

      return !model.reopened && fieldsBlank(props, model)
        ? $.run(
            ReadComposerText.make({}).pipe(
              Command.map((text) =>
                ComposerMessage.ReadDiscardText({ text, replacing: true })
              )
            )
          )
        : $.evolve({
            overlay: ComposerOverlay.ConfirmDiscard({ replacing: true }),
          });
    },

    ReadDiscardText: ($, message) => {
      const { model } = $;

      if (
        !holdsOnlyOpening(
          message.text,
          documentFiles(model.files).length,
          model.openingText
        )
      ) {
        return $.evolve({
          overlay: ComposerOverlay.ConfirmDiscard({
            replacing: message.replacing,
          }),
        });
      }

      return saving(model)
        ? $.set(waitForSave(model, AfterSave.Discard()))
        : startDiscard($, model);
    },

    RequestedCancelDiscard: ($) => cancelDiscard($),

    ConfirmedDiscard: ($) => {
      const { model } = $;

      if (sending(model) || discarding(model)) return $.model;

      return saving(model)
        ? $.set(waitForSave({ ...model, overlay: null }, AfterSave.Discard()))
        : startDiscard($, model);
    },

    RequestedOpenMenu: ($, message) =>
      $.evolve({ overlay: ComposerOverlay.Menu({ id: message.menu }) }),

    // Only a menu: a dialog or the discard question stays.
    RequestedCloseMenu: ($) =>
      openMenu($.model) === null ? $.model : $.evolve({ overlay: null }),

    PickedAttachSource: ($, message) =>
      message.id === "device"
        ? $.evolve({ overlay: null }).run(
            HtmlFiles.pick(
              ({ files }) =>
                ComposerMessage.ChoseFiles({ files, intent: "attachment" }),
              { multiple: true }
            )
          )
        : $.evolve({
            overlay: ComposerOverlay.Dialog({ kind: "source", id: message.id }),
          }),

    RequestedToolbarImage: ($) =>
      $.run(
        HtmlFiles.pick(
          ({ files }) =>
            ComposerMessage.ChoseFiles({ files, intent: "inline" }),
          {
            multiple: true,
            accept: ["image/png", "image/jpeg", "image/gif", "image/webp"],
          }
        )
      ),

    ChoseFiles: ($, message) =>
      addFiles($, $.model, [[message.files, message.intent]], null),

    ChangedDragging: ($, message) => {
      const { model } = $;

      return model.dragging === message.over
        ? $.model
        : $.evolve({ dragging: message.over && !sending(model) });
    },

    DroppedFiles: ($, message) => addDropped($, message.files, null),

    // Out of the text, as an undo step; a file the text doesn't hold goes for good.
    ClickedRemoveFile: ($, { id }) =>
      sending($.model)
        ? $.send(ToastProvider, toast("files", BUSY))
        : $.run(
            RemoveComposerAsset.make({ id }).pipe(
              Command.map((done) =>
                ComposerMessage.RemovedFromText({ id, removed: done })
              )
            )
          ),

    RemovedFromText: ($, { id, removed: inText }) =>
      // The cross that had focus goes with its file: the text takes it.
      (inText
        ? $.evolve({})
        : changedFiles($, $.model, removed($.model.files, id)).run(
            Command.interrupt(UploadComposerFile, { id })
          )
      ).run(FocusComposerText.make({}).pipe(Command.asNoop)),

    // The failed upload is discarded first.
    ClickedRetryFile: ($, { id }) => {
      const { model } = $;
      const file = model.files.held.find((held) => held.id === id);

      if (sending(model)) return $.send(ToastProvider, toast("files", BUSY));

      if (file?.status !== "error") return $.model;

      return changedFiles($, model, retried(model.files, id)).run(
        upload(model, id, file.uploadId)
      );
    },

    ClickedRemoveForwarded: ($, { id }) =>
      sending($.model)
        ? $.model
        : changedFiles($, $.model, removedForwarded($.model.files, id)).run(
            FocusComposerText.make({}).pipe(Command.asNoop)
          ),

    RequestedToolbarInsert: ($, message) =>
      $.evolve({
        overlay: ComposerOverlay.Dialog({ kind: "insert", id: message.id }),
      }),

    RequestedCloseDialog: ($) =>
      $.model.overlay?._tag === "Dialog"
        ? $.evolve({ overlay: null })
        : $.model,

    PickedSourceFiles: ($, message) =>
      addFiles(
        $,
        { ...$.model, overlay: null },
        [[message.files, "attachment"]],
        null
      ),

    PickedInsert: ($, message) =>
      $.evolve({ overlay: null }).run(
        InsertComposerContent.make({ content: message.content }).pipe(
          Command.map((error) => ComposerMessage.FinishedInsert({ error }))
        )
      ),

    FinishedInsert: ($, message) =>
      message.error
        ? $.send(ToastProvider, toast("insert", message.error))
        : $.run(
            FocusComposerText.make({ afterMillis: 60 }).pipe(Command.asNoop)
          ),

    ClickedInsertSignature: ($) => {
      const { model, props } = $;

      const mailbox =
        props.mailboxes.find((m) => m.id === model.mailboxId) ?? props.mailbox;

      const html = signatureBlockHtml(mailbox, props.userName);

      return html ? $.run(InsertComposerSignature.make({ html })) : $.model;
    },

    PassedNavigation: ($) => $.evolve({ passing: false }),

    // The block holds only while leaving would lose something.
    TriedLeaving: ($, message) => {
      const { model, props } = $;
      const { attempt } = message;

      // Back over a reply's discard question closes only the question.
      if (
        askingDiscard(model) &&
        props.presentation === "reply" &&
        attempt._tag === "Go"
      ) {
        return cancelDiscard($);
      }

      // The window lives in the mail screen: moving around mail keeps it.
      // Back and Forward don't say where they go: within mail the window
      // stays, and one that loses its URL asks for it back (`LostComposeUrl`).
      if (
        props.presentation === "window" &&
        (attempt._tag === "Go" || keepsWindow(attempt, props))
      ) {
        return $.evolve({ passing: true }).run(
          RetryNavigation.make({ attempt }).pipe(
            Command.map((outcome) =>
              outcome === "blocked"
                ? ComposerMessage.PassedNavigation()
                : Component.noop
            )
          )
        );
      }

      if (uploading(model) || uploadFailed(model)) {
        return $.send(
          ToastProvider,
          toast(
            "leave",
            uploading(model)
              ? "Wait for attachments to finish uploading before closing"
              : "Retry or remove failed attachments before closing"
          )
        );
      }

      const leave = AfterSave.Leave({ attempt });

      // Edits no save covers: it goes once they are saved.
      return saving(model)
        ? $.set(waitForSave(model, leave))
        : startSave($, model, leave);
    },

    // Back can't be blocked within the page: what can't close yet asks for its URL back.
    LostComposeUrl: ($) => {
      const { model } = $;

      // A send in flight goes on without the composer (session.ts).
      if (sending(model)) return closeNow($, model, false);

      // Back over the discard question closes only the question.
      if (askingDiscard(model)) {
        return $.evolve({ overlay: null }).emit(ComposerEvents.HeldOpen());
      }

      const waits = uploading(model) || uploadFailed(model);
      const held = isReady(model) && (waits || unsaved(model));

      // Closing after a save finishes going back; a wait just keeps it open.
      return held
        ? clickedClose($, model, !waits).emit(ComposerEvents.HeldOpen())
        : clickedClose($, model);
    },

    DiscardedFromList: ($) => {
      const { model } = $;

      // Stopped first, so closing doesn't save what it held, nor the outbox
      // what it noted; its uploads go with it.
      const files = { ...model.files, retain: false };

      return $.set({ ...model, stopped: true, files })
        .send(
          MailOutbox,
          OutboxRequest.NotedDraft({
            ...draftWrite($.props, model),
            body: null,
            edits: model.edits,
          })
        )
        .run(
          showFiles(model.mailboxId, files).pipe(
            Command.as(ComposerMessage.StoppedDraft())
          )
        );
    },

    ChangedSavedVersion: ($) => {
      const { model, props } = $;

      return (props.savedVersion ?? 0) > model.version &&
        isReady(model) &&
        !unsaved(model) &&
        !saving(model) &&
        !sending(model)
        ? $.emit(ComposerEvents.RequestedReload())
        : $.model;
    },

    StoppedDraft: ($) => {
      const { model } = $;

      return closeNow($, model, true);
    },

    PressedEscape: ($) => {
      const { model, props } = $;

      return model.overlay === null &&
        props.presentation === "window" &&
        !props.minimized
        ? clickedClose($, model)
        : $.model;
    },
  },
  view: composerView,
  subscriptions: ({ model, props }) => [
    // Once, as it mounts: the draft loads when the outbox has no write of it pending.
    model.status._tag === "Waiting" &&
      Subscription.make("outbox", props.id, () =>
        Stream.make(ComposerMessage.CheckedOutbox())
      ),
    isReady(model) &&
      Subscription.make(
        "shown-files",
        Stream.map(shownFiles, (ids) =>
          ComposerMessage.ChangedShownFiles({ ids })
        )
      ),
    isReady(model) &&
      Subscription.make(
        "dropped-on-text",
        Stream.map(droppedOnText, ({ files, position }) =>
          ComposerMessage.DroppedOnText({ files, position })
        )
      ),
    // The parent's facts, acted on whenever they hold: a remount acts again.
    props.urlGone === true &&
      Subscription.make(
        "url-gone",
        Stream.make(ComposerMessage.LostComposeUrl())
      ),
    props.discarded === true &&
      Subscription.make(
        "discarded",
        Stream.make(ComposerMessage.DiscardedFromList())
      ),
    isReady(model) &&
      (props.makeWay ?? 0) > 0 &&
      Subscription.make("make-way", props.makeWay ?? 0, () =>
        Stream.make(ComposerMessage.AskedToMakeWay())
      ),
    isReady(model) &&
      props.modeAsk !== undefined &&
      modeAskSubscription(props.modeAsk),
    isReady(model) &&
      props.savedVersion !== undefined &&
      Subscription.make("saved-version", props.savedVersion, () =>
        Stream.make(ComposerMessage.ChangedSavedVersion())
      ),
    // A send that may have gone retries as it was, without a draft (`sendAttempt`).
    unsaved(model) &&
      model.phase._tag === "Editing" &&
      model.sendAttempt === null &&
      Subscription.make(
        "save-when-hidden",
        Stream.map(pageHidden, () => ComposerMessage.HidPage())
      ),
    unsaved(model) &&
      model.phase._tag === "Editing" &&
      Subscription.make("autosave", model.edits, () =>
        Stream.fromEffect(
          Effect.as(
            Effect.sleep("2 seconds"),
            ComposerMessage.ElapsedAutosaveDelay()
          )
        )
      ),
    isReady(model) &&
      Subscription.make(
        "plan",
        [
          planSubject(model.files),
          model.subject.length,
          // The text counts toward what can be attached.
          model.bodyText,
          recipientsOf(props, model).cc.length,
        ],
        () =>
          Stream.fromEffect(
            Effect.as(
              Effect.sleep("750 millis"),
              ComposerMessage.ElapsedPlanDelay()
            )
          )
      ),
    // A move let through holds the block off until it lands.
    model.passing &&
      Subscription.make(
        "passing",
        Stream.unwrap(
          Effect.gen(function* () {
            const router = yield* Router.Router;

            // `changes` starts with where it is now.
            return router.changes.pipe(
              Stream.drop(1),
              Stream.take(1),
              Stream.as(ComposerMessage.PassedNavigation())
            );
          })
        )
      ),
    // Leaving would lose edits no save covers, or files that can't be kept
    // yet: navigation waits (`TriedLeaving`). A send in flight goes on without it.
    !model.passing &&
      isReady(model) &&
      !model.stopped &&
      !sending(model) &&
      (unsaved(model) ||
        uploading(model) ||
        uploadFailed(model) ||
        (askingDiscard(model) && props.presentation === "reply")) &&
      Router.blocked(`composer-${props.id}`, (attempt) =>
        ComposerMessage.TriedLeaving({ attempt })
      ),
  ],
});

export const Composer = ComposerNoDeps.pipe(
  Component.provide(composerLayer, { local: true }),
  Component.provide(SuggestRecipients.layer)
);

/** Each ask that a reply switch action is acted on once. */
const modeAskSubscription = ({
  mode,
  asks,
}: NonNullable<ComposerProps["modeAsk"]>) =>
  Subscription.make("mode-ask", asks, () =>
    Stream.make(ComposerMessage.PickedReplyMode({ mode }))
  );
