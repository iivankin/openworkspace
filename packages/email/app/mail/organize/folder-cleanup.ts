/** The line above Trash and Spam: how long mail stays, and "Empty". */
import { ConfirmDialog } from "@open-workspace/core/ui";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { EmptyFolder, OrganizeLayer } from "../organize-api.ts";

function plural(count: number) {
  return `${count} ${count === 1 ? "conversation" : "conversations"}`;
}

export const FolderCleanupMessage = UiSchema.TaggedEnum({
  ClickedEmpty: {},
  RequestedCancelEmpty: {},
  ClickedConfirmEmpty: {},
  SucceededEmpty: {
    deleted: Schema.Number,
    failure: Schema.NullOr(Schema.String),
  },
  FailedEmpty: { message: Schema.String },
});

export const FolderCleanupEvents = UiSchema.TaggedEnum({
  /** Emptying started: a conversation open from the folder closes now, before it is gone. */
  StartedEmptying: {},
  /** The folder is emptied (or emptying failed): what to tell the person. */
  Emptied: { text: Schema.String, tone: Schema.Literals(["ok", "error"]) },
});

/**
 * The line above Trash and Spam: how long mail stays there and, with send
 * access, "Empty". Stays mounted while the folder is open, so emptying
 * finishes even once the list shows nothing.
 */
export const FolderCleanupNoDeps = Html.component({
  name: "FolderCleanup",
  props: Schema.Struct({
    mailboxId: Schema.String,
    folder: Schema.Literals(["trash", "spam"]),
    folderName: Schema.String,
    conversationCount: Schema.Number,
    retentionDays: Schema.NullOr(Schema.Number),
    canEmpty: Schema.Boolean,
  }),
  model: Schema.Struct({
    confirming: Schema.Boolean,
    emptying: Schema.Boolean,
  }),
  message: FolderCleanupMessage,
  events: FolderCleanupEvents,
  restore: (model) => ({ ...model, confirming: false, emptying: false }),
}).make({
  init: () => ({ confirming: false, emptying: false }),
  update: {
    ClickedEmpty: ($) => $.evolve({ confirming: true }),
    RequestedCancelEmpty: ($) => $.evolve({ confirming: false }),
    ClickedConfirmEmpty: ($) =>
      $.model.emptying
        ? $.model
        : $.evolve({ confirming: false, emptying: true })
            .emit(FolderCleanupEvents.StartedEmptying())
            .run(
              EmptyFolder.make({
                mailboxId: $.props.mailboxId,
                folder: $.props.folder,
              }).pipe(
                Command.match({
                  onSuccess: ({ deleted, failure }) =>
                    FolderCleanupMessage.SucceededEmpty({ deleted, failure }),
                  onFailure: (error) =>
                    FolderCleanupMessage.FailedEmpty({
                      message: error.message,
                    }),
                })
              )
            ),
    SucceededEmpty: ($, { deleted, failure }) =>
      $.evolve({ emptying: false }).emit(
        failure === null
          ? FolderCleanupEvents.Emptied({
              text: `${plural(deleted)} deleted permanently`,
              tone: "ok",
            })
          : FolderCleanupEvents.Emptied({
              text: `${plural(deleted)} deleted permanently; the rest couldn't be. ${failure}`,
              tone: "error",
            })
      ),
    FailedEmpty: ($, { message }) =>
      $.evolve({ emptying: false }).emit(
        FolderCleanupEvents.Emptied({ text: message, tone: "error" })
      ),
  },
  view: (h, model) => {
    const { folderName, retentionDays, canEmpty, conversationCount } = h.props;

    const shown =
      (conversationCount > 0 || model.emptying) &&
      (retentionDays !== null || canEmpty);

    return h.div.class("mx-cleanup-host").children(
      shown &&
        h.p.class("mx-cleanup").children(
          retentionDays !== null &&
            h.span(
              `Conversations are deleted after ${retentionDays} ${retentionDays === 1 ? "day" : "days"} in ${folderName}.`
            ),
          canEmpty &&
            h.button
              .class("mx-safety-link")
              .attr("type", "button")
              .disabled(model.emptying)
              .on("click", FolderCleanupMessage.ClickedEmpty())
              .children(
                model.emptying
                  ? `Emptying ${folderName}…`
                  : `Empty ${folderName}`
              )
        ),
      ConfirmDialog(h, {
        key: "empty-folder",
        open: model.confirming,
        title: `Empty ${folderName}?`,
        detail:
          conversationCount === 1
            ? `The conversation in ${folderName} and its attachments will be deleted for everyone. This cannot be undone.`
            : `All ${plural(conversationCount)} in ${folderName} and their attachments will be deleted for everyone. This cannot be undone.`,
        confirm: `Empty ${folderName}`,
        danger: true,
        onConfirm: FolderCleanupMessage.ClickedConfirmEmpty(),
        onCancel: FolderCleanupMessage.RequestedCancelEmpty(),
      })
    );
  },
});

export const FolderCleanup = FolderCleanupNoDeps.pipe(
  Component.provide(OrganizeLayer)
);
