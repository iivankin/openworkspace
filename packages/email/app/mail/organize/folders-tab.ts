/** Folders & AI sorting → Folders: custom folders and the one folder order. */
import {
  ConfirmDialog,
  Icon,
  LoadFailed,
  RefetchQuery,
} from "@open-workspace/core/ui";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ArrowDown,
  ArrowUp,
  Archive,
  Check,
  Folder,
  Inbox,
  NotebookPen,
  Pencil,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from "lucide";

import type { MailFolder } from "../../../shared/api/mail-schemas.ts";
import {
  DRAFTS_FOLDER_ID,
  moveFolderInOrder,
} from "../../../shared/folder-order.ts";
import { failureText } from "../../settings/queries.ts";
import { GetFolders } from "../api.ts";
import { orderedFolders } from "../format.ts";
import {
  CreateFolder,
  DeleteFolder,
  RenameFolder,
  ReorderFolders,
} from "../organize-api.ts";
import { InlineNotice, Notice } from "./notice.ts";

/** A folder's icon: its system folder's own, a plain folder for the rest. */
function folderGlyph(folder: Pick<MailFolder, "kind" | "systemType">) {
  if (folder.kind === "custom") return Folder;

  switch (folder.systemType) {
    case "inbox": {
      return Inbox;
    }

    case "sent": {
      return Send;
    }

    case "drafts": {
      return NotebookPen;
    }

    case "archive": {
      return Archive;
    }

    case "spam": {
      return ShieldAlert;
    }

    case "trash": {
      return Trash2;
    }

    default: {
      return Folder;
    }
  }
}

/* Folders ------------------------------------------------------------ */

const RetryFolders = RefetchQuery("mail/RetryFolders", GetFolders);

export const FoldersTabMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  UpdatedNewName: { value: Schema.String },
  SubmittedNewFolder: {},
  SucceededCreateFolder: {},
  ClickedRename: { folderId: Schema.String, name: Schema.String },
  UpdatedRename: { value: Schema.String },
  SubmittedRename: {},
  ClickedCancelRename: {},
  SucceededRenameFolder: {},
  ClickedMoveFolder: {
    folderId: Schema.String,
    direction: Schema.Literals([-1, 1]),
  },
  ClickedDeleteFolder: { folderId: Schema.String, name: Schema.String },
  RequestedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDeleteFolder: { folderId: Schema.String },
  FailedFolderChange: { message: Schema.String },
});

export const FoldersTabEvents = UiSchema.TaggedEnum({
  DeletedFolder: { folderId: Schema.String },
});

/** Each folder's Rename button, which takes focus back when its form closes. */
const RenameButton = Html.ref("RenameFolderButton", "button");

export const FoldersTabNoDeps = Html.component({
  name: "FoldersTab",
  props: Schema.Struct({
    mailboxId: Schema.String,
    canOrganize: Schema.Boolean,
  }),
  model: Schema.Struct({
    newName: Schema.String,
    renaming: Schema.NullOr(
      Schema.Struct({ folderId: Schema.String, name: Schema.String })
    ),
    deleting: Schema.NullOr(
      Schema.Struct({ folderId: Schema.String, name: Schema.String })
    ),
    busy: Schema.Boolean,
    notice: Notice,
  }),
  message: FoldersTabMessage,
  events: FoldersTabEvents,
  queries: {
    folders: {
      query: GetFolders,
      args: ({ props }) => ({ mailboxId: props.mailboxId }),
    },
  },
  restore: (model) => ({ ...model, busy: false, deleting: null }),
}).make({
  init: () => ({
    newName: "",
    renaming: null,
    deleting: null,
    busy: false,
    notice: null,
  }),
  update: {
    ClickedRetry: ($) => $.run(RetryFolders.make()),
    UpdatedNewName: ($, { value }) => $.evolve({ newName: value }),
    SubmittedNewFolder: ($) => {
      const name = $.model.newName.trim();

      if (!name || $.model.busy) return $.model;

      return $.evolve({ busy: true, notice: null }).run(
        CreateFolder.make({
          params: { id: $.props.mailboxId },
          payload: { name },
        }).pipe(
          Command.match({
            onSuccess: () => FoldersTabMessage.SucceededCreateFolder(),
            onFailure: (error) =>
              FoldersTabMessage.FailedFolderChange({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededCreateFolder: ($) =>
      $.evolve({
        busy: false,
        newName: "",
        notice: { text: "Folder created", tone: "ok" },
      }),
    ClickedRename: ($, { folderId, name }) =>
      $.evolve({ renaming: { folderId, name }, notice: null }),
    UpdatedRename: ($, { value }) =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: { ...$.model.renaming, name: value } }),
    SubmittedRename: ($) => {
      const { renaming } = $.model;

      if (renaming === null || !renaming.name.trim() || $.model.busy) {
        return $.model;
      }

      return $.evolve({ busy: true, notice: null }).run(
        RenameFolder.make({
          params: { id: $.props.mailboxId, folderId: renaming.folderId },
          payload: { name: renaming.name.trim() },
        }).pipe(
          Command.match({
            onSuccess: () => FoldersTabMessage.SucceededRenameFolder(),
            onFailure: (error) =>
              FoldersTabMessage.FailedFolderChange({
                message: failureText(error),
              }),
          })
        )
      );
    },
    ClickedCancelRename: ($) =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: null }).run(
            HtmlCommand.focus(
              RenameButton.at($.model.renaming.folderId),
              () => Component.noop
            )
          ),
    SucceededRenameFolder: ($) =>
      $.evolve({
        busy: false,
        renaming: null,
        notice: { text: "Folder renamed", tone: "ok" },
      }),
    ClickedMoveFolder: ($, { folderId, direction }) => {
      // The list shown: the last one, also kept by a refresh that failed.
      const known = Option.getOrNull(AsyncResult.value($.queries.folders));

      if (known === null) return $.model;

      const folderIds = moveFolderInOrder(known.folders, folderId, direction);

      if (!folderIds) return $.model;

      return $.evolve({ notice: null }).run(
        ReorderFolders.make({
          params: { id: $.props.mailboxId },
          payload: { folderIds },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              FoldersTabMessage.FailedFolderChange({
                message: failureText(error),
              }),
          })
        )
      );
    },
    ClickedDeleteFolder: ($, { folderId, name }) =>
      $.evolve({ deleting: { folderId, name }, notice: null }),
    RequestedCancelDelete: ($) =>
      $.model.busy ? $.model : $.evolve({ deleting: null }),
    ClickedConfirmDelete: ($) => {
      const { deleting } = $.model;

      if (deleting === null || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        DeleteFolder.make({
          params: { id: $.props.mailboxId, folderId: deleting.folderId },
        }).pipe(
          Command.match({
            onSuccess: () =>
              FoldersTabMessage.SucceededDeleteFolder({
                folderId: deleting.folderId,
              }),
            onFailure: (error) =>
              FoldersTabMessage.FailedFolderChange({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededDeleteFolder: ($, { folderId }) =>
      $.evolve({
        busy: false,
        deleting: null,
        notice: {
          text: "Folder deleted; its conversations moved to Inbox",
          tone: "ok",
        },
      }).emit(FoldersTabEvents.DeletedFolder({ folderId })),
    FailedFolderChange: ($, { message }) =>
      $.evolve({
        busy: false,
        deleting: null,
        notice: { text: message, tone: "error" },
      }),
  },
  view: (h, model) => {
    const { canOrganize } = h.props;
    const { folders } = h.queries;

    // Every folder but Inbox, which stays first, and Drafts, which follows Sent.
    // The last list, also kept by a refresh that failed.
    const known = Option.getOrNull(AsyncResult.value(folders));

    const orderable = known
      ? orderedFolders(known.folders).filter(
          (folder) => folder.id !== "inbox" && folder.id !== DRAFTS_FOLDER_ID
        )
      : [];

    const hasCustom = orderable.some((folder) => folder.kind === "custom");

    return h.div.class("mx-tab-body").children(
      !canOrganize &&
        h.p
          .class("help")
          .children(
            "Only people who manage teams change a shared inbox's folders."
          ),
      canOrganize &&
        h.form
          .class("mx-org-add")
          .attr("novalidate", "")
          .on("submit", FoldersTabMessage.SubmittedNewFolder())
          .children(
            h.input
              .class("input")
              .attrs({
                type: "text",
                maxlength: "80",
                placeholder: "New folder name",
                "aria-label": "New folder name",
              })
              .value(model.newName)
              .on("input", ({ value }) =>
                FoldersTabMessage.UpdatedNewName({ value })
              ),
            h.button
              .class("btn btn-primary btn-sm")
              .attr("type", "submit")
              .disabled(!model.newName.trim() || model.busy)
              .children(Icon(h, Plus), "Add")
          ),
      InlineNotice(h, model.notice),
      AsyncResult.isInitial(folders)
        ? h.div.class("mx-skel")
        : known === null
          ? LoadFailed(
              h,
              "folders",
              undefined,
              FoldersTabMessage.ClickedRetry()
            )
          : h.ol
              .class("mx-org-list")
              .attr("aria-label", "Folders")
              .children(
                orderable.map((folder, index) =>
                  model.renaming?.folderId === folder.id
                    ? h.li
                        .key(folder.id)
                        .class("mx-org-row")
                        .children(
                          h.form
                            .class("mx-org-rename")
                            .attr("novalidate", "")
                            .on("submit", FoldersTabMessage.SubmittedRename())
                            // Escape gives up the new name, not the dialog.
                            .on(
                              "keydown",
                              ({ key }) =>
                                key === "Escape"
                                  ? FoldersTabMessage.ClickedCancelRename()
                                  : undefined,
                              { preventDefault: true }
                            )
                            .children(
                              h.input
                                .class("input")
                                .attrs({
                                  type: "text",
                                  maxlength: "80",
                                  "aria-label": `Rename ${folder.name}`,
                                  autofocus: "",
                                })
                                .value(model.renaming.name)
                                .on("input", ({ value }) =>
                                  FoldersTabMessage.UpdatedRename({ value })
                                ),
                              h.button
                                .class("mx-icon-btn")
                                .attrs({
                                  type: "submit",
                                  "aria-label": "Save name",
                                  title: "Save name",
                                })
                                .disabled(
                                  !model.renaming.name.trim() || model.busy
                                )
                                .children(Icon(h, Check)),
                              h.button
                                .class("mx-icon-btn")
                                .attrs({
                                  type: "button",
                                  "aria-label": "Cancel rename",
                                  title: "Cancel rename",
                                })
                                .on(
                                  "click",
                                  FoldersTabMessage.ClickedCancelRename()
                                )
                                .children(Icon(h, X))
                            )
                        )
                    : h.li
                        .key(folder.id)
                        .class("mx-org-row")
                        .children(
                          h.span
                            .class("mx-org-glyph")
                            .children(Icon(h, folderGlyph(folder))),
                          h.b.class("grow").children(folder.name),
                          canOrganize &&
                            h.span.class("mx-org-tools").children(
                              folder.kind === "custom"
                                ? [
                                    h.button
                                      .key("rename")
                                      .ref(RenameButton.at(folder.id))
                                      .class("mx-icon-btn")
                                      .attrs({
                                        type: "button",
                                        "aria-label": `Rename ${folder.name}`,
                                        title: "Rename",
                                      })
                                      .disabled(model.busy)
                                      .on(
                                        "click",
                                        FoldersTabMessage.ClickedRename({
                                          folderId: folder.id,
                                          name: folder.name,
                                        })
                                      )
                                      .children(Icon(h, Pencil)),
                                    h.button
                                      .key("delete")
                                      .class("mx-icon-btn danger")
                                      .attrs({
                                        type: "button",
                                        "aria-label": `Delete ${folder.name}`,
                                        title: "Delete",
                                      })
                                      .disabled(model.busy)
                                      .on(
                                        "click",
                                        FoldersTabMessage.ClickedDeleteFolder({
                                          folderId: folder.id,
                                          name: folder.name,
                                        })
                                      )
                                      .children(Icon(h, Trash2)),
                                  ]
                                : // System folders keep their names; the blank keeps the arrows in one column, at the end.
                                  h.span
                                    .key("blank")
                                    .class("mx-org-blank")
                                    .attr("aria-hidden", "true"),
                              h.button
                                .class("mx-icon-btn")
                                .attrs({
                                  type: "button",
                                  "aria-label": `Move ${folder.name} up`,
                                  title: "Move up",
                                })
                                .disabled(index === 0)
                                .on(
                                  "click",
                                  FoldersTabMessage.ClickedMoveFolder({
                                    folderId: folder.id,
                                    direction: -1,
                                  })
                                )
                                .children(Icon(h, ArrowUp)),
                              h.button
                                .class("mx-icon-btn")
                                .attrs({
                                  type: "button",
                                  "aria-label": `Move ${folder.name} down`,
                                  title: "Move down",
                                })
                                .disabled(index === orderable.length - 1)
                                .on(
                                  "click",
                                  FoldersTabMessage.ClickedMoveFolder({
                                    folderId: folder.id,
                                    direction: 1,
                                  })
                                )
                                .children(Icon(h, ArrowDown))
                            )
                        )
                )
              ),
      h.p
        .class("help")
        .children(
          "Inbox always comes first. Sent, Archive, Spam and Trash can move but keep their names.",
          hasCustom || known === null
            ? ""
            : " Create a folder to organize Inbox conversations and give AI another destination."
        ),
      ConfirmDialog(h, {
        key: "delete-folder",
        open: model.deleting !== null,
        title: `Delete ${model.deleting?.name ?? "folder"}?`,
        detail:
          "The folder will disappear for everyone. Its conversations will return to Inbox.",
        confirm: model.busy ? "Deleting…" : "Delete folder",
        danger: true,
        busy: model.busy,
        onConfirm: FoldersTabMessage.ClickedConfirmDelete(),
        onCancel: FoldersTabMessage.RequestedCancelDelete(),
      })
    );
  },
});

/* Blocked senders ---------------------------------------------------- */
