/**
 * The composer's save, send and discard protocol, as Stories of its
 * `update`: one write at a time, each naming the version the last answer
 * brought back, a write whose answer was lost written again first, and what
 * waits for a save (a send, a discard, a switch of mailbox, closing) going
 * on with the version that save wrote. `Story.explore` checks that a send
 * asked for is never dropped without a word, in any order of clicks and
 * results. The Plays and e2e tests cover what the person sees.
 */
import "@open-workspace/core/testing/play/app";
import { expect, it } from "bun:test";

import { Component } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Story } from "effect/ui/testing";

import {
  afterSave,
  ComposerEvents,
  ComposerMessage,
  ComposerPhase,
  sending,
} from "../../app/mail/composer/composer-model.ts";
import type { ComposerModel } from "../../app/mail/composer/composer-model.ts";
import { toast } from "../../app/mail/composer/composer-protocol.ts";
import { ComposerNoDeps } from "../../app/mail/composer/composer.ts";
import type { DraftBody } from "../../app/mail/composer/draft-body.ts";
import {
  ChangeComposerMailbox,
  NoteComposerDraft,
  ReadComposerDraft,
} from "../../app/mail/composer/drafts.ts";
import { emptyFiles } from "../../app/mail/composer/files.ts";
import {
  PrepareComposer,
  PrepareOutcome,
} from "../../app/mail/composer/opening.ts";
import {
  OutboxAnswer,
  OutboxRequest,
} from "../../app/mail/composer/outbox-schemas.ts";
import { MailOutbox } from "../../app/mail/composer/outbox.ts";
import { SettleComposerSend } from "../../app/mail/composer/send.ts";
import { PlanOutcome } from "../../app/mail/composer/session.ts";
import type { Mailbox } from "../../shared/api/mail-schemas.ts";

const mailbox = (id: string) =>
  ({
    id,
    address: `${id}@example.com`,
    displayName: id,
    canSend: true,
    unreadCount: 0,
    version: 1,
    kind: "personal",
    canOrganize: true,
    signature: null,
    icon: null,
    color: null,
  }) satisfies Mailbox;

const props = {
  id: "draft-1",
  presentation: "window" as const,
  mailbox: mailbox("m1"),
  mailboxes: [mailbox("m1"), mailbox("m2")],
  opening: { _tag: "New" as const, shared: false, reopened: false },
  userName: "Sam",
  minimized: false,
};

const body = (subject: string) =>
  ({
    kind: "compose",
    sourceEmailId: null,
    forwardedAttachmentIds: null,
    conversationId: null,
    replyMode: null,
    to: ["kim@example.com"],
    cc: [],
    bcc: [],
    replyTo: null,
    subject,
    expectedVersion: 0,
    bodyText: "Hello",
    bodyHtml: null,
    editorHtml: "<p>Hello</p>",
    attachments: [],
    storedImages: [],
  }) satisfies DraftBody;

const read = (subject: string) => ({
  body: body(subject),
  key: subject,
  blank: false,
  limit: null,
});

/** The draft as it opened: a new message to kim@example.com, nothing saved. */
const opened = (model: ComposerModel) =>
  ({
    ...model,
    status: { _tag: "Ready" },
    to: {
      recipients: [{ address: "kim@example.com", name: null }],
      input: "",
    },
    files: emptyFiles,
  }) satisfies ComposerModel;

/** Edits that no save covers yet. */
const edited = (model: ComposerModel) =>
  ({
    ...opened(model),
    subject: "Plans",
    edits: 1,
  }) satisfies ComposerModel;

const story = () => Story.start(ComposerNoDeps, props);

/** The outbox's last answer for the draft (`seq` counts its answers). */
const answer = (seq: number, value: OutboxAnswer) => ({
  pending: {},
  answers: { [props.id]: { seq, answer: value } },
});

/** Autosave: the draft is read, and the outbox asked to write it. */
function save(
  s: ReturnType<typeof story>,
  subject: string,
  write: { readonly expectedVersion: number; readonly replay: DraftBody | null }
) {
  return s
    .send(ComposerMessage.ElapsedAutosaveDelay())
    .resolve(ReadComposerDraft, read(subject))
    .sent(
      MailOutbox,
      OutboxRequest.RequestedSaveDraft({
        draftId: props.id,
        mailboxId: "m1",
        ...write,
        body: body(subject),
        edits: s.model.edits,
        keepalive: false,
      })
    );
}

it("opens a new message without waiting for the outbox", () => {
  const s = story();

  expect(s.model.status._tag).toBe("Opening");
  s.expectExact(PrepareComposer);
});

it("names, in each write, the version the last answer brought back", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  expect(s.model.phase._tag).toBe("Saving");

  s.shared(
    MailOutbox,
    answer(1, OutboxAnswer.SavedDraft({ edits: 1, version: 4 }))
  );
  expect(s.model.phase._tag).toBe("Editing");
  expect(s.model.version).toBe(4);
  expect(s.model.savedEdits).toBe(1);

  s.send(ComposerMessage.UpdatedSubject({ value: "Plans 2" }))
    .emitted(ComposerEvents.ChangedSubject({ subject: "Plans 2" }))
    .resolve(NoteComposerDraft, null)
    .sent(
      MailOutbox,
      OutboxRequest.NotedDraft({
        draftId: props.id,
        mailboxId: "m1",
        expectedVersion: 4,
        replay: null,
        body: null,
        edits: 2,
      })
    );
  save(s, "Plans 2", { expectedVersion: 4, replay: null });
});

it("writes a save whose answer was lost again first, until one lands", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  s.shared(
    MailOutbox,
    answer(
      1,
      OutboxAnswer.FailedSaveDraft({
        message: "Could not save the draft",
        stopped: false,
        unconfirmed: body("Plans"),
      })
    )
  ).sent(ToastProvider, toast("draft", "Could not save the draft"));
  expect(s.model.unconfirmed).toEqual(body("Plans"));
  // Nothing new to write, but the lost write is written again.
  expect(s.model.lastSavedKey).toBe("");

  save(s, "Plans", { expectedVersion: 0, replay: body("Plans") });
  s.shared(
    MailOutbox,
    answer(2, OutboxAnswer.SavedDraft({ edits: 1, version: 2 }))
  );
  expect(s.model.unconfirmed).toBeNull();
  expect(s.model.version).toBe(2);
});

it("sends once the save in flight answers, naming the version it wrote", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  s.send(ComposerMessage.ClickedSend()).expectNone();
  expect(afterSave(s.model)?._tag).toBe("Send");
  expect(sending(s.model)).toBe(true);

  // Closing now would lose the message: it says so and stays.
  s.send(ComposerMessage.ClickedClose()).sent(
    ToastProvider,
    toast("close", "Wait for the message to finish sending")
  );
  expect(s.current.emitted).toEqual([]);

  s.shared(
    MailOutbox,
    answer(1, OutboxAnswer.SavedDraft({ edits: 1, version: 7 }))
  )
    .expectExact(ReadComposerDraft)
    .resolve(ReadComposerDraft, read("Plans"))
    .sent(
      MailOutbox,
      OutboxRequest.HeldSendDraft({
        draftId: props.id,
        mailboxId: "m1",
        expectedVersion: 7,
        replay: null,
        body: body("Plans"),
      })
    )
    .expectExact(SettleComposerSend);
  expect(s.model.phase._tag).toBe("Sending");
});

it("discards, after the save in flight, the version that save wrote", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  s.send(ComposerMessage.ClickedDiscard()).send(
    ComposerMessage.ConfirmedDiscard()
  );
  expect(afterSave(s.model)?._tag).toBe("Discard");
  expect(s.model.overlay).toBeNull();

  s.shared(
    MailOutbox,
    answer(1, OutboxAnswer.SavedDraft({ edits: 1, version: 5 }))
  ).sent(
    MailOutbox,
    OutboxRequest.RequestedDiscard({
      draftId: props.id,
      mailboxId: "m1",
      expectedVersion: 5,
      replay: null,
      stopped: false,
    })
  );
  expect(s.model.phase._tag).toBe("Discarding");

  // A send can't start while it discards.
  s.send(ComposerMessage.ClickedSend());
  expect(s.model.phase._tag).toBe("Discarding");

  s.shared(MailOutbox, answer(2, OutboxAnswer.DiscardedDraft())).emitted(
    ComposerEvents.Closed({ ended: true })
  );
  expect(s.model.stopped).toBe(true);
});

it("moves to another mailbox once the save in flight answers, deleting what it wrote", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  s.send(ComposerMessage.PickedFrom({ mailboxId: "m2" })).expectNone();

  s.shared(
    MailOutbox,
    answer(1, OutboxAnswer.SavedDraft({ edits: 1, version: 3 }))
  )
    .expectExact(ChangeComposerMailbox)
    .check(({ pending }) =>
      expect(pending[0]?.command.args).toEqual({
        from: "m1",
        draftId: props.id,
        version: 3,
      })
    )
    .resolve(ChangeComposerMailbox, Component.noop);
  // The next save writes a new draft in the new mailbox.
  expect(s.model.mailboxId).toBe("m2");
  expect(s.model.version).toBe(0);
});

it("a failed save drops the close that waited for it, so nothing is lost", () => {
  const s = story().given(edited);

  save(s, "Plans", { expectedVersion: 0, replay: null });
  s.send(ComposerMessage.ClickedClose());
  expect(afterSave(s.model)?._tag).toBe("Close");

  s.shared(
    MailOutbox,
    answer(
      1,
      OutboxAnswer.FailedSaveDraft({
        message: "Could not save the draft",
        stopped: false,
        unconfirmed: null,
      })
    )
  ).sent(ToastProvider, toast("draft", "Could not save the draft"));
  expect(s.current.emitted).toEqual([]);
  expect(s.model.phase).toEqual(ComposerPhase.Editing());
  expect(s.model.saveError).toBe("Could not save the draft");
});

it("never drops a send it was asked for without a word, in any order", () => {
  const settled = (outcome: "send" | "refuse") =>
    outcome === "send"
      ? {
          _tag: "SettledSend" as const,
          body: {
            bodyText: "Hello",
            storedImages: [],
            attachments: [],
            forwardedAttachmentIds: [],
          },
          attempt: { id: "request-1", key: "k" },
          plan: PlanOutcome.KeptPlan(),
          claimed: [],
        }
      : {
          _tag: "RefusedSend" as const,
          message: "Add text or a file to the message before sending",
          plan: PlanOutcome.KeptPlan(),
        };

  // A reopened draft: the outbox never answers here, so a send asked for
  // is either still going or refused (`RefusedSend`).
  const explored = Story.explore(ComposerNoDeps, props, {
    messages: [
      ComposerMessage.UpdatedSubject({ value: "Plans 2" }),
      ComposerMessage.ElapsedAutosaveDelay(),
      ComposerMessage.ClickedSend(),
      ComposerMessage.ClickedClose(),
      ComposerMessage.ConfirmedDiscard(),
      ComposerMessage.PickedFrom({ mailboxId: "m2" }),
    ],
    commands: [
      [
        PrepareComposer,
        {
          success: [
            PrepareOutcome.Prepared({
              prepared: {
                mailboxId: "m1",
                to: ["kim@example.com"],
                cc: [],
                bcc: [],
                replyTo: "",
                subject: "Plans",
                replyMode: null,
                openingText: "",
                reopened: true,
                forward: null,
                fromAddress: null,
                version: 1,
                files: emptyFiles,
                notice: null,
              },
            }),
          ],
        },
      ],
      [ReadComposerDraft, { success: [read("Plans")] }],
      [NoteComposerDraft, { success: [null] }],
      [SettleComposerSend, { success: [settled("send"), settled("refuse")] }],
    ],
    transition: ({ before, after, message }) =>
      !sending(before) || sending(after) || message._tag === "RefusedSend",
    depth: 6,
    states: 50_000,
  });

  expect(explored.states).toBeGreaterThan(0);
});
