/**
 * The composer's state and what follows from it: its Model, messages and
 * events, and the facts the handlers and the view derive from props and
 * Model (recipients, the draft's fields, whether anything is unsaved).
 */
import { Schema } from "effect";
import type { Component } from "effect/ui";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Mailbox as MailboxSchema } from "../../../shared/api/mail-schemas.ts";
import { locationOf, parseMailRoute } from "../routes.ts";
import { DraftBody } from "./draft-body.ts";
import type { DraftFields } from "./draft-body.ts";
import { DraftRead } from "./drafts.ts";
import {
  ComposerFile,
  ComposerFiles,
  hasFailed,
  isUploading,
} from "./files.ts";
import { Opening, Prepared, ReplyMode, SourceMessage } from "./opening.ts";
import { SendBody, SentResult } from "./outbox-schemas.ts";
import type { SendTarget } from "./outbox-schemas.ts";
import { MailOutbox } from "./outbox.ts";
import { RecipientValue } from "./recipient-field.ts";
import {
  draftRecipientAddresses,
  recipientField,
  replyCc,
  validateComposerRecipients,
} from "./recipients.ts";
import type { RecipientFieldValue } from "./recipients.ts";
import { SendAttempt } from "./send.ts";
import { PlanOutcome } from "./session.ts";
import { UploadEvent } from "./uploads.ts";

/** Where focus goes as the window minimizes, and back as it is restored. */
export const ChipTitle = Html.ref("ComposerChipTitle", "button");
export const MinimizeButton = Html.ref("ComposerMinimize", "button");

/** The reply box, which scrolls into view when it is asked for. */
export const ReplySection = Html.ref("ComposerReply", "section");

/** The Reply-to field, which takes focus as its button opens it. */
export const ReplyToInput = Html.ref("ComposerReplyTo", "input");

const Recipient = Schema.Struct({
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
});

/** How far it has opened. */
export const ComposerStatus = UiSchema.TaggedEnum({
  /** For the outbox to finish writing the draft, before it loads. */
  Waiting: {},
  Opening: {},
  Ready: {},
  Failed: { message: Schema.String },
});

export type ComposerStatus = typeof ComposerStatus.Type;

/** What waits for the save in flight to answer. */
export const AfterSave = UiSchema.TaggedEnum({
  Send: {},
  Discard: {},
  SwitchMailbox: { mailboxId: Schema.String },
  /** `back`: Back took its URL away (`HeldOpen`), so it finishes going back. */
  Close: { back: Schema.Boolean },
  /** A navigation, let through once the draft is saved. */
  Leave: { attempt: Router.Attempt },
});

export type AfterSave = typeof AfterSave.Type;

/** What its draft is doing: one write at a time. */
export const ComposerPhase = UiSchema.TaggedEnum({
  Editing: {},
  /** A save is with the outbox (or reading the draft for it). */
  Saving: { waiting: Schema.NullOr(AfterSave) },
  /** The files are checked, then the outbox sends it. */
  Sending: {},
  Discarding: {},
});

export type ComposerPhase = typeof ComposerPhase.Type;

/** What is open over it: one at a time. */
export const ComposerOverlay = UiSchema.TaggedEnum({
  Menu: { id: Schema.String },
  /** Another module's file source, or its insert. */
  Dialog: {
    kind: Schema.Literals(["source", "insert"]),
    id: Schema.String,
  },
  /** `replacing`: a reply to another message asks for its place. */
  ConfirmDiscard: { replacing: Schema.Boolean },
});

export type ComposerOverlay = typeof ComposerOverlay.Type;

export const ComposerModel = Schema.Struct({
  status: ComposerStatus,
  /** The last outbox answer it read (`DraftAnswer.seq`). */
  answered: Schema.Number,
  mailboxId: Schema.String,
  to: RecipientValue,
  cc: RecipientValue,
  bcc: RecipientValue,
  /** A reply's Cc changes by hand, kept across Reply / Reply all. */
  ccEdits: Schema.Record(Schema.String, Schema.NullOr(Recipient)),
  ccTyped: Schema.String,
  replyTo: Schema.String,
  showCc: Schema.Boolean,
  showBcc: Schema.Boolean,
  showReplyTo: Schema.Boolean,
  /** Cc or Bcc just opened with its button: the field takes focus. */
  openedField: Schema.NullOr(Schema.Literals(["cc", "bcc"])),
  subject: Schema.String,
  replyMode: Schema.NullOr(ReplyMode),
  bodyText: Schema.String,
  openingText: Schema.String,
  reopened: Schema.Boolean,
  forward: Schema.NullOr(SourceMessage),
  fromAddress: Schema.NullOr(Schema.String),
  files: ComposerFiles,
  phase: ComposerPhase,
  /** Counts changes; the draft is saved when `savedEdits` catches up. */
  edits: Schema.Number,
  savedEdits: Schema.Number,
  saveError: Schema.NullOr(Schema.String),
  /** Why the last send failed or was refused, until an edit or the next send. */
  sendError: Schema.NullOr(Schema.String),
  /** Another window changed the draft, or it went: nothing saves it here any more. */
  stopped: Schema.Boolean,
  /** The draft's version on the server as far as it knows: what the next write expects. */
  version: Schema.Number,
  /** A write whose answer was lost (it may have happened): written again first. */
  unconfirmed: Schema.NullOr(DraftBody),
  /** What the last save wrote: an unchanged draft isn't written again. */
  lastSavedKey: Schema.String,
  /** The last send's request id, reused when the same message goes again. */
  sendAttempt: Schema.NullOr(SendAttempt),
  overlay: Schema.NullOr(ComposerOverlay),
  /** The block is lifted until a move within mail, which the window survives, lands. */
  passing: Schema.Boolean,
  /** Files are dragged over it. */
  dragging: Schema.Boolean,
});

export type ComposerModel = typeof ComposerModel.Type;

export const ComposerProps = Schema.Struct({
  /** The draft id it saves under. */
  id: Schema.String,
  presentation: Schema.Literals(["window", "reply"]),
  mailbox: MailboxSchema,
  /** Mailboxes the person may send from (the From choice). */
  mailboxes: Schema.Array(MailboxSchema),
  opening: Opening,
  userName: Schema.String,
  minimized: Schema.Boolean,
  /**
   * Facts its parent holds, which it acts on whenever they hold (a
   * Subscription keyed on them), so a remount acts on them again:
   * `urlGone`: Back took its URL away, so it should close; `discarded`: its
   * draft was discarded from the Drafts list; `savedVersion`: the saved
   * draft's version as the conversation's page last read it; `makeWay`:
   * how many times a reply to another message asked for this reply's place
   * (a conversation keeps one reply draft), each ask acted on once;
   * `modeAsk`: a reply asked to switch to action `mode` (the `asks`-th ask).
   */
  urlGone: Schema.optional(Schema.Boolean),
  discarded: Schema.optional(Schema.Boolean),
  savedVersion: Schema.optional(Schema.Number),
  makeWay: Schema.optional(Schema.Number),
  modeAsk: Schema.optional(
    Schema.Struct({ mode: ReplyMode, asks: Schema.Number })
  ),
});

export type ComposerProps = typeof ComposerProps.Type;

export const ComposerMessage = UiSchema.TaggedEnum({
  OpenedComposer: { prepared: Prepared },
  FailedOpenComposer: { message: Schema.String },
  /** Opened again, it had nothing saved: nothing to show. */
  FoundNothingSaved: {},
  /** Chosen files, kept for upload: they go into the text and upload. */
  TookFiles: {
    files: Schema.Array(ComposerFile),
    position: Schema.NullOr(Schema.Number),
  },
  ReportedUpload: { event: UploadEvent },
  /** The files the text holds changed (added, removed, undone). */
  ChangedShownFiles: { ids: Schema.Array(Schema.String) },
  /** Files pasted or dropped on the text, at `position` (null: the selection). */
  DroppedOnText: {
    files: Schema.Array(Schema.instanceOf(File)),
    position: Schema.NullOr(Schema.Number),
  },
  /** Remove took the file out of the text (an undo step), or found it wasn't there. */
  RemovedFromText: { id: Schema.String, removed: Schema.Boolean },
  PlannedDelivery: { plan: PlanOutcome },
  ChangedBody: { text: Schema.String },
  /** The text changed; `ChangedBody` reports it a moment later. */
  StartedBodyEdit: {},
  ChangedTo: { value: RecipientValue },
  ChangedCc: { value: RecipientValue },
  ChangedBcc: { value: RecipientValue },
  UpdatedSubject: { value: Schema.String },
  /** Enter in the subject. */
  FinishedSubject: {},
  UpdatedReplyTo: { value: Schema.String },
  ClickedShowCc: {},
  ClickedShowBcc: {},
  ClickedShowReplyTo: {},
  PickedFrom: { mailboxId: Schema.String },
  ChangedMailbox: { mailboxId: Schema.String },
  PickedReplyMode: { mode: Schema.String },
  ElapsedAutosaveDelay: {},
  /** The page went out of sight or is closing: save now, in a request that outlives it. */
  HidPage: {},
  ElapsedPlanDelay: {},
  /** The draft as a save would write it. */
  /** `keepalive`: the page may close before the save is answered. */
  ReadDraft: {
    read: DraftRead,
    edits: Schema.Number,
    keepalive: Schema.Boolean,
  },
  ClickedSend: {},
  /** The draft as it was when Send was clicked, held by the outbox meanwhile. */
  ReadSendDraft: { read: DraftRead },
  SettledSend: {
    body: SendBody,
    attempt: SendAttempt,
    plan: PlanOutcome,
    claimed: Schema.Array(Schema.String),
  },
  RefusedSend: { message: Schema.String, plan: PlanOutcome },
  /** Mounted: whether the outbox is still writing the draft. */
  CheckedOutbox: {},
  /** The outbox's shared value changed: an answer, or the draft's writes done. */
  ChangedOutbox: {},
  /** What the outbox should save if the composer went now (`body` null: nothing). */
  ReadNotedDraft: {
    draftId: Schema.String,
    mailboxId: Schema.String,
    expectedVersion: Schema.Number,
    replay: Schema.NullOr(DraftBody),
    body: Schema.NullOr(DraftBody),
    edits: Schema.Number,
  },
  ClickedClose: {},
  ClickedMinimize: {},
  ClickedRestore: {},
  ClickedDiscard: {},
  ReadDiscardText: { text: Schema.String, replacing: Schema.Boolean },
  /** A reply to another message of the conversation asks for this reply's place. */
  AskedToMakeWay: {},
  RequestedCancelDiscard: {},
  ConfirmedDiscard: {},
  RequestedOpenMenu: { menu: Schema.String },
  RequestedCloseMenu: {},
  PickedAttachSource: { id: Schema.String },
  ChoseFiles: {
    files: Schema.Array(Schema.instanceOf(File)),
    intent: Schema.Literals(["attachment", "inline"]),
  },
  DroppedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ChangedDragging: { over: Schema.Boolean },
  ClickedRemoveFile: { id: Schema.String },
  ClickedRetryFile: { id: Schema.String },
  ClickedRemoveForwarded: { id: Schema.String },
  RequestedToolbarImage: {},
  RequestedToolbarInsert: { id: Schema.String },
  RequestedCloseDialog: {},
  PickedSourceFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  PickedInsert: {
    content: Schema.Union([
      Schema.Struct({ text: Schema.String }),
      Schema.Struct({
        link: Schema.Struct({ url: Schema.String, text: Schema.String }),
      }),
    ]),
  },
  FinishedInsert: { error: Schema.NullOr(Schema.String) },
  ClickedInsertSignature: {},
  TriedLeaving: { attempt: Router.Attempt },
  PassedNavigation: {},
  PressedEscape: {},
  DiscardedFromList: {},
  StoppedDraft: {},
  ChangedSavedVersion: {},
  /** Back took its `?compose=` away (`urlGone`). */
  LostComposeUrl: {},
});

export type ComposerMsg = typeof ComposerMessage.Type;

export const isReplyMode = Schema.is(ReplyMode);

export const ComposerEvents = UiSchema.TaggedEnum({
  /**
   * Closed; `ended`: its draft is gone (sent or discarded), not just put
   * away. `back`: Back asked for it (`HeldOpen`), so it should finish going back.
   */
  Closed: { ended: Schema.Boolean, back: Schema.optional(Schema.Boolean) },
  /** Back took its URL away, but it can't close yet: the URL should come back. */
  HeldOpen: {},
  /** Another window saved the draft since it opened, and nothing here is unsaved: it should open again. */
  RequestedReload: {},
  /** Sent, with the HTML that went out. */
  Sent: { result: SentResult },
  RequestedMinimize: {},
  RequestedRestore: {},
  /** Its subject, for the dock's chip. */
  ChangedSubject: { subject: Schema.String },
  /** Asked to make way (`makeWay`), it stays: the person kept the draft, or it is sending. */
  KeptDraft: {},
});

export const emptyValue: RecipientFieldValue = { recipients: [], input: "" };

export const ComposerDef = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
  reads: {
    outbox: {
      provider: MailOutbox,
      onChange: () => ComposerMessage.ChangedOutbox(),
      // While it is mounted, its draft is open: the outbox saves what it
      // noted once no composer reports the draft any more.
      report: (_model: ComposerModel, props: ComposerProps) => props.id,
    },
  },
  // Back on the page: the draft loads again, and the editor waits for it.
  restore: (model) => ({
    ...model,
    status:
      model.status._tag === "Ready" || model.status._tag === "Opening"
        ? ComposerStatus.Waiting()
        : model.status,
    phase: ComposerPhase.Editing(),
    overlay: model.overlay?._tag === "Menu" ? null : model.overlay,
    passing: false,
  }),
});

/** The `$` the composer's handlers get, for the helpers that build their steps. */
export type $ = Component.Update<
  ComposerModel,
  ComposerMsg,
  typeof ComposerEvents.Type,
  ComposerProps,
  Record<never, never>,
  ComposerMsg,
  { readonly outbox: typeof MailOutbox }
>;

/* ------------------------------------------------------------------ */
/* Derived facts                                                       */
/* ------------------------------------------------------------------ */

/** A reply composer's opening: presentation "reply" always opens a Reply. */
export function openedReply(props: ComposerProps) {
  const reply = replyOpening(props);

  if (!reply) throw new Error("A reply composer opened without a reply");

  return reply;
}

export const replyOpening = (props: ComposerProps) =>
  props.opening._tag === "Reply" ? props.opening : null;

/** The reply plan's action for the mode, else its default. */
export function replyAction(props: ComposerProps, mode: ReplyMode | null) {
  const reply = replyOpening(props);

  if (!reply) return null;
  const { actions } = reply.plan;

  return (
    actions.find((a) => a.mode === (mode ?? reply.mode)) ??
    actions.find((a) => a.mode === reply.plan.defaultMode) ??
    actions[0] ??
    null
  );
}

export const kindOf = (props: ComposerProps, model: ComposerModel) =>
  props.presentation === "reply"
    ? "reply"
    : model.forward
      ? "forward"
      : "compose";

/** The reply's Cc as shown: the mode's own, with the person's changes. */
export function ccValue(props: ComposerProps, model: ComposerModel) {
  if (props.presentation !== "reply") return model.cc;
  const action = replyAction(props, model.replyMode);

  return {
    recipients: replyCc(action?.cc ?? [], model.ccEdits),
    input: model.ccTyped,
  };
}

export function toValue(props: ComposerProps, model: ComposerModel) {
  if (props.presentation !== "reply") return model.to;

  return recipientField(replyAction(props, model.replyMode)?.to ?? []);
}

export function recipientsOf(props: ComposerProps, model: ComposerModel) {
  return validateComposerRecipients({
    to: toValue(props, model),
    cc: ccValue(props, model),
    bcc: model.bcc,
    replyTo: model.replyTo,
  });
}

export function draftFields(props: ComposerProps, model: ComposerModel) {
  const kind = kindOf(props, model);
  const reply = replyOpening(props);
  const action = replyAction(props, model.replyMode);

  return {
    kind,
    sourceEmailId: reply?.source.id ?? model.forward?.id ?? null,
    forwardedAttachmentIds: model.forward
      ? model.files.forwarded.map((f) => f.id)
      : null,
    conversationId:
      reply?.source.conversationId ?? model.forward?.conversationId ?? null,
    replyMode: reply ? (action?.mode ?? reply.mode) : null,
    to: reply ? (action?.to ?? []) : draftRecipientAddresses(model.to),
    cc: draftRecipientAddresses(ccValue(props, model)),
    bcc: draftRecipientAddresses(model.bcc),
    replyTo: model.replyTo.trim() || null,
    subject: reply ? reply.source.subject : model.subject,
  } satisfies DraftFields;
}

/** The fields hold nothing beyond how it opened. */
export function fieldsBlank(props: ComposerProps, model: ComposerModel) {
  if (props.presentation === "reply") {
    const reply = openedReply(props);

    return (
      (model.replyMode ?? reply.mode) === reply.mode &&
      Object.keys(model.ccEdits).length === 0 &&
      !model.ccTyped.trim() &&
      model.bcc.recipients.length === 0 &&
      !model.bcc.input.trim()
    );
  }

  return (
    model.to.recipients.length +
      model.cc.recipients.length +
      model.bcc.recipients.length ===
      0 &&
    !model.to.input.trim() &&
    !model.cc.input.trim() &&
    !model.bcc.input.trim() &&
    (Boolean(model.forward) || !model.subject.trim()) &&
    // A forward that left out some of the message's files has changed.
    (model.forward === null ||
      model.files.forwarded.length === (model.forward.attachmentCount ?? 0))
  );
}

/**
 * A move to another page of the same mailbox that keeps this window open
 * (`?compose=` names it): the dock and the window stay. Anything else closes
 * it, so it waits for the draft as leaving does.
 */
export function keepsWindow(attempt: Router.Attempt, props: ComposerProps) {
  if (attempt._tag !== "Navigate") return false;
  const url = new URL(attempt.href, "http://local");
  const route = parseMailRoute(url.pathname, url.search.slice(1));

  if (route._tag === "Elsewhere") return false;
  const { mailboxId, search } = locationOf(route);
  const compose = search.compose ?? "";

  return (
    mailboxId === props.mailbox.id &&
    compose.slice(compose.indexOf("-") + 1) === props.id
  );
}

export const isReady = (model: ComposerModel) => model.status._tag === "Ready";

/** A save is in flight. */
export const saving = (model: ComposerModel) => model.phase._tag === "Saving";

/** What waits for the save in flight. */
export const afterSave = (model: ComposerModel) =>
  model.phase._tag === "Saving" ? model.phase.waiting : null;

/** Sending, or about to once the save in flight is done. */
export const sending = (model: ComposerModel) =>
  model.phase._tag === "Sending" || afterSave(model)?._tag === "Send";

export const discarding = (model: ComposerModel) =>
  model.phase._tag === "Discarding";

/** The menu open over it, if any. */
export const openMenu = (model: ComposerModel) =>
  model.overlay?._tag === "Menu" ? model.overlay.id : null;

/** The discard question is open over it. */
export const askingDiscard = (model: ComposerModel) =>
  model.overlay?._tag === "ConfirmDiscard";

export const unsaved = (model: ComposerModel) =>
  isReady(model) && !model.stopped && model.edits !== model.savedEdits;

export const uploading = (model: ComposerModel) => isUploading(model.files);

export const uploadFailed = (model: ComposerModel) => hasFailed(model.files);

/** Who and what the message goes to, as its fields say now. */
export function sendTarget(props: ComposerProps, model: ComposerModel) {
  const recipients = recipientsOf(props, model);
  const fields = draftFields(props, model);

  return {
    kind: fields.kind,
    sourceEmailId: fields.sourceEmailId,
    mode: fields.replyMode,
    to: recipients.to,
    cc: recipients.cc,
    bcc: recipients.bcc,
    replyTo: recipients.replyTo ?? null,
    subject: model.subject,
  } satisfies SendTarget;
}
