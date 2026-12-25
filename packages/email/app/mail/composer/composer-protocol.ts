/**
 * The composer's save, send and discard protocol, as steps of its `update`.
 * The Model holds the draft's save state (the version the server holds, a
 * write whose answer was lost, what the last save wrote); each write is sent
 * to the `MailOutbox` with it, and the outbox's answer, read from its shared
 * value, brings the server's version back.
 */
import { addToast } from "@open-workspace/core/ui";
import { Command } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";

import {
  AfterSave,
  afterSave,
  ComposerEvents,
  ComposerMessage,
  ComposerPhase,
  discarding,
  draftFields,
  fieldsBlank,
  isReady,
  saving,
  sending,
  unsaved,
  uploadFailed,
  uploading,
} from "./composer-model.ts";
import type { $, ComposerModel, ComposerProps } from "./composer-model.ts";
import type { DraftBody } from "./draft-body.ts";
import {
  ChangeComposerMailbox,
  NoteComposerDraft,
  ReadComposerDraft,
} from "./drafts.ts";
import {
  changedMessage,
  changedProjection,
  documentFiles,
  draftAttachments,
} from "./files.ts";
import type { ComposerFiles, FileIntent } from "./files.ts";
import { RetryNavigation } from "./leave.ts";
import { OutboxRequest } from "./outbox-schemas.ts";
import { MailOutbox } from "./outbox.ts";
import { showFiles } from "./uploads.ts";

/** A toast about this composer; one per `id`, so a newer one replaces it. */
export const toast = (
  id: string,
  title: string,
  type: "success" | "error" | "warning" = "error",
  description?: string | null
) => addToast(id, title, type, description ?? undefined);

/* ------------------------------------------------------------------ */
/* The save and send protocol                                          */
/* ------------------------------------------------------------------ */

/** Reads the draft as a save would write it now (the editor's last edit included). */
export const readDraft = (props: ComposerProps, model: ComposerModel) =>
  ReadComposerDraft.make({
    fields: draftFields(props, model),
    fieldsBlank: fieldsBlank(props, model),
    openingText: model.openingText,
    attachments: draftAttachments(model.files),
  });

/** What every write of this draft names: where it is, and what the server holds as far as it knows. */
export const draftWrite = (props: ComposerProps, model: ComposerModel) => ({
  draftId: props.id,
  mailboxId: model.mailboxId,
  expectedVersion: model.version,
  replay: model.unconfirmed,
});

/** Which of two waits for the save in flight goes on: a send or discard over a switch of mailbox, over closing or leaving. */
function weight(then: AfterSave | null) {
  if (then === null) return 0;

  return then._tag === "Send" || then._tag === "Discard"
    ? 3
    : then._tag === "SwitchMailbox"
      ? 2
      : 1;
}

/** `then` waits for the save in flight, unless something weightier already does. */
export const waitForSave = (model: ComposerModel, then: AfterSave) => {
  const already = afterSave(model);

  return {
    ...model,
    phase: ComposerPhase.Saving({
      waiting: weight(already) > weight(then) ? already : then,
    }),
  };
};

/** Starts a save: the draft is read, then handed to the outbox unless nothing changed. */
export const startSave = (
  $: $,
  model: ComposerModel,
  then: AfterSave | null = null,
  keepalive = false
) =>
  $.set({ ...model, phase: ComposerPhase.Saving({ waiting: then }) }).run(
    readDraft($.props, model).pipe(
      Command.map((read) =>
        ComposerMessage.ReadDraft({ read, edits: model.edits, keepalive })
      )
    )
  );

/** Starts a send: reads the draft, which the outbox holds while the files are checked. */
export const startSend = ($: $, model: ComposerModel) =>
  $.set({
    ...model,
    phase: ComposerPhase.Sending(),
    overlay: null,
    sendError: null,
  }).run(
    readDraft($.props, model).pipe(
      Command.map((read) => ComposerMessage.ReadSendDraft({ read }))
    )
  );

export const startDiscard = ($: $, model: ComposerModel) =>
  $.set({ ...model, phase: ComposerPhase.Discarding(), overlay: null }).send(
    MailOutbox,
    OutboxRequest.RequestedDiscard({
      ...draftWrite($.props, model),
      stopped: model.stopped,
    })
  );

/** Files are uploaded per mailbox, so a message holding files keeps its mailbox. */
export const startMailboxChange = (
  $: $,
  model: ComposerModel,
  mailboxId: string
) =>
  documentFiles(model.files).length || model.files.forwarded.length
    ? $.set(model).send(
        ToastProvider,
        toast(
          "from",
          "Remove the files first: they were uploaded to the other mailbox"
        )
      )
    : $.set(model).run(
        ChangeComposerMailbox.make({
          from: model.mailboxId,
          draftId: $.props.id,
          version: model.version,
        }).pipe(Command.as(ComposerMessage.ChangedMailbox({ mailboxId })))
      );

/** A save answered (or wasn't needed): what waited for it goes on. */
export function afterSaved($: $, model: ComposerModel) {
  const then = afterSave(model);

  // Edits made while it saved get their own save before it closes or leaves.
  if (
    model.edits !== model.savedEdits &&
    (then?._tag === "Close" || then?._tag === "Leave")
  ) {
    return startSave($, model, then);
  }

  const next = { ...model, phase: ComposerPhase.Editing() };

  if (then === null) return $.set(next);

  return AfterSave.match(then, {
    Send: () => startSend($, next),
    Discard: () => startDiscard($, next),
    SwitchMailbox: ({ mailboxId }) => startMailboxChange($, next, mailboxId),
    Close: ({ back }) => closeNow($, next, false, back),
    Leave: ({ attempt }) =>
      $.set(next).run(RetryNavigation.make({ attempt }).pipe(Command.asNoop)),
  });
}

/** Nothing to write: the edits counted so far are covered. */
export const skippedSave = ($: $, edits: number) =>
  afterSaved($, {
    ...$.model,
    savedEdits: Math.max($.model.savedEdits, edits),
  });

/** A save failed: closing or leaving waits no more; a send, discard or switch goes on. */
export function failedSave(
  $: $,
  model: ComposerModel,
  failure: {
    readonly message: string;
    readonly stopped: boolean;
    readonly unconfirmed: DraftBody | null;
    readonly lastSavedKey: string;
  }
) {
  const then = afterSave(model);

  const next = {
    ...model,
    phase: ComposerPhase.Saving({
      waiting: then?._tag === "Close" || then?._tag === "Leave" ? null : then,
    }),
    saveError: failure.message,
    stopped: model.stopped || failure.stopped,
    unconfirmed: failure.unconfirmed,
    lastSavedKey: failure.lastSavedKey,
  };

  const step = afterSaved($, next);

  // The footer says it; a window minimized to its chip has none.
  return $.props.minimized
    ? step.send(ToastProvider, toast("draft", failure.message))
    : step;
}

/**
 * An edit: counted, and the outbox told what it would save, in case the
 * composer goes before the block the edit asks for holds. `show`: the
 * files are shown first (`ShowComposerFiles`), so the draft read has them.
 */
export function editedTo($: $, next: ComposerModel, show?: Show) {
  const step = show
    ? $.set(next).run(
        showFiles(next.mailboxId, next.files, show.insert, show.position)
      )
    : $.set(next);

  const write = draftWrite($.props, next);

  return !isReady(next) || next.stopped || sending(next) || discarding(next)
    ? step
    : step.run(
        NoteComposerDraft.make({
          fields: draftFields($.props, next),
          fieldsBlank: fieldsBlank($.props, next),
          openingText: next.openingText,
          attachments: draftAttachments(next.files),
          expectedVersion: write.expectedVersion,
          replay: write.replay,
          lastSavedKey: next.lastSavedKey,
        }).pipe(
          Command.map((body) =>
            ComposerMessage.ReadNotedDraft({
              ...write,
              body,
              edits: next.edits,
            })
          )
        )
      );
}

export const edited = ($: $, patch: Partial<ComposerModel>) =>
  editedTo($, {
    ...$.model,
    ...patch,
    edits: $.model.edits + 1,
    saveError: null,
    sendError: null,
  });

type Show = {
  readonly insert: readonly {
    readonly id: string;
    readonly intent: FileIntent;
  }[];
  readonly position: number | null;
};

/**
 * The files changed: the editor and the uploads owner are shown them (new
 * ones go into the text), and a change to the message's files is an edit.
 */
export function changedFiles(
  $: $,
  model: ComposerModel,
  files: ComposerFiles,
  insert: readonly { readonly id: string; readonly intent: FileIntent }[] = [],
  position: number | null = null
) {
  const edit = isReady(model) && changedMessage(model.files, files);
  const next = { ...model, files, edits: model.edits + (edit ? 1 : 0) };

  const show =
    insert.length || changedProjection(model.files, files)
      ? { insert, position }
      : undefined;

  if (edit) return editedTo($, next, show);

  return show
    ? $.set(next).run(showFiles(model.mailboxId, files, insert, position))
    : $.set(next);
}

/**
 * Closes: its uploads are dropped as it goes, but for those it keeps
 * (`keptUploads`). `back`: Back asked for it, so it finishes going back.
 */
export const closeNow = (
  $: $,
  model: ComposerModel,
  ended: boolean,
  back = false
) =>
  // Its block goes with it, so the navigation closing it asks for (Back) isn't stopped.
  $.set({ ...model, phase: ComposerPhase.Editing() }).emit(
    ComposerEvents.Closed({ ended, back })
  );

/** The discard question is answered with a no; the reply asked to make way stays. */
export function cancelDiscard($: $) {
  const { overlay } = $.model;
  const closed = $.evolve({ overlay: null });

  return overlay?._tag === "ConfirmDiscard" && overlay.replacing
    ? closed.emit(ComposerEvents.KeptDraft())
    : closed;
}

/** Close: once the draft is saved; not while it sends, discards or has files uploading or failed. */
export function clickedClose($: $, model: ComposerModel, back = false) {
  if (model.status._tag === "Failed") return closeNow($, model, false);

  if (sending(model) || discarding(model)) {
    return $.set(model).send(
      ToastProvider,
      toast(
        "close",
        sending(model)
          ? "Wait for the message to finish sending"
          : "Wait for the draft to be discarded"
      )
    );
  }

  if (uploading(model)) {
    return $.set(model).send(
      ToastProvider,
      toast("close", "Wait for attachments to finish uploading before closing")
    );
  }

  if (uploadFailed(model)) {
    return $.set(model).send(
      ToastProvider,
      toast("close", "Retry or remove failed attachments before closing")
    );
  }

  if (!unsaved(model)) return closeNow($, model, false, back);

  const close = AfterSave.Close({ back });

  return saving(model)
    ? $.set(waitForSave(model, close))
    : startSave($, model, close);
}
