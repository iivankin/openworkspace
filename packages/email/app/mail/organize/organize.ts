/**
 * A mailbox's folders, in the "Folders" dialog: custom folders and the one
 * folder order. Rules, blocked senders and AI sorting are under Settings.
 */
import { Icon } from "@open-workspace/core/ui";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FolderCog } from "lucide";

import { MailDialog } from "../dialog.ts";
import { OrganizeLayer } from "../organize-api.ts";
import { FoldersTabNoDeps } from "./folders-tab.ts";

/** What `?organize=` may open: the folders. */
export const OrganizeTab = Schema.Literals(["folders"]);

export type OrganizeTab = typeof OrganizeTab.Type;

export const OrganizeMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  RequestedClose: {},
  DeletedFolder: { folderId: Schema.String },
});

export const OrganizeEvents = UiSchema.TaggedEnum({
  /** The dialog opens on `tab`, or closes (null): the URL's `?organize=`. */
  RequestedTab: { tab: Schema.NullOr(OrganizeTab), replace: Schema.Boolean },
  DeletedFolder: { folderId: Schema.String },
});

const FoldersTab = FoldersTabNoDeps.pipe(Component.provide(OrganizeLayer));

/**
 * "Manage folders": its button at the end of the folder pills, and the
 * dialog it opens. Open is the URL's (`?organize=folders`), so Back closes it.
 */
export const OrganizeNoDeps = Html.component({
  name: "Organize",
  props: Schema.Struct({
    mailboxId: Schema.String,
    canOrganize: Schema.Boolean,
    /** The open tab, or null while the dialog is closed. */
    tab: Schema.NullOr(OrganizeTab),
  }),
  model: Schema.Struct({}),
  message: OrganizeMessage,
  events: OrganizeEvents,
}).make({
  init: () => ({}),
  update: {
    ClickedOpen: ($) =>
      $.emit(OrganizeEvents.RequestedTab({ tab: "folders", replace: false })),
    RequestedClose: ($) =>
      $.emit(OrganizeEvents.RequestedTab({ tab: null, replace: false })),
    DeletedFolder: ($, { folderId }) =>
      $.emit(OrganizeEvents.DeletedFolder({ folderId })),
  },
  view: (h) => {
    const { mailboxId, canOrganize, tab: open } = h.props;

    return h.span.class("mx-organize").children(
      h.button
        .class("mx-icon-btn")
        .attrs({
          type: "button",
          "aria-label": "Manage folders",
          title: "Manage folders",
        })
        .on("click", OrganizeMessage.ClickedOpen())
        .children(Icon(h, FolderCog)),
      open !== null &&
        MailDialog(h, {
          key: "organize",
          open: true,
          wide: true,
          title: "Folders",
          detail:
            "Folders are shared with everyone who can access this mailbox.",
          onClose: OrganizeMessage.RequestedClose(),
          body: FoldersTab(h, {
            key: `folders-${mailboxId}`,
            props: { mailboxId, canOrganize },
            onEmit: {
              DeletedFolder: ({ folderId }) =>
                OrganizeMessage.DeletedFolder({ folderId }),
            },
            fallback: () => h.span.attr("hidden", ""),
          }),
        })
    );
  },
});

export const Organize = OrganizeNoDeps.pipe(Component.provide(OrganizeLayer));
