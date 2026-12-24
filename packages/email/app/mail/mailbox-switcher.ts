import { Icon } from "@open-workspace/core/ui";
import { Effect, Layer, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Html as HtmlTypes } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { Check, ChevronsUpDown, X } from "lucide";

import { GetFolders, ListMailboxes, MailDataLayer } from "./api.ts";
import {
  accentOf,
  faceOf,
  folderCount,
  folderCountLabel,
  initials,
  mailboxLabel,
  orderedFolders,
} from "./format.ts";
import { NavigateMail, resolve, switchFolder } from "./location.ts";
import type { Resolved } from "./location.ts";
import { PrefetchMailboxes } from "./prefetch.ts";
import { keptSearch, mailHref, mailPlace } from "./routes.ts";

const MailboxSwitcherMessage = UiSchema.TaggedEnum({
  HoveredMailbox: { mailboxId: Schema.String },
  ClickedMailboxSheet: {},
  ClosedMailboxSheet: {},
  PickedMailbox: { mailboxId: Schema.String },
});

type H = HtmlTypes.H<typeof MailboxSwitcherMessage.Type>;

/**
 * The mailboxes strip: a face per mailbox the person can open, a link to
 * it, and on the phone a sheet (`?sheet=mailboxes`) to switch between them.
 * A mailbox about to be picked loads its list first.
 */
const MailboxSwitcherNoDeps = Html.component({
  name: "MailboxSwitcher",
  props: Schema.Struct({ path: Schema.String, search: Schema.String }),
  model: Schema.Null,
  message: MailboxSwitcherMessage,
  queries: {
    mailboxes: { query: ListMailboxes, args: () => ({}) },
    folders: {
      query: GetFolders,
      args: ($) => {
        const r = resolve($.props, $.queries.mailboxes, null);

        return r.mailboxId === null ? undefined : { mailboxId: r.mailboxId };
      },
    },
  },
}).make({
  init: () => null,
  update: {
    // A mailbox about to be picked loads its list, unfiltered as a switch opens it.
    HoveredMailbox: ($, { mailboxId }) =>
      $.run(
        PrefetchMailboxes.make({
          mailboxIds: [mailboxId],
          folder: switchFolder(
            resolve($.props, $.queries.mailboxes, $.queries.folders).folder
          ),
        })
      ),
    ClickedMailboxSheet: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);
      const { mailbox } = r;

      if (!mailbox || !r.mailboxes) return $.model;

      return $.run(
        NavigateMail.make({
          to: mailPlace(mailbox.id, r.folder, r.conversationId, {
            ...r.location.search,
            sheet: "mailboxes",
          }),
          replace: false,
        }),
        // While the sheet is open the others load, so a pick swaps the screen at once.
        PrefetchMailboxes.make({
          mailboxIds: r.mailboxes
            .filter((item) => item.id !== mailbox.id)
            .map((item) => item.id),
          folder: switchFolder(r.folder),
        })
      );
    },
    // Closing is a step of its own: Back opens the sheet again.
    ClosedMailboxSheet: ($) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      return r.mailbox
        ? $.run(
            NavigateMail.make({
              to: mailPlace(r.mailbox.id, r.folder, r.conversationId, {
                ...r.location.search,
                sheet: undefined,
              }),
              replace: false,
            })
          )
        : $.model;
    },
    PickedMailbox: ($, { mailboxId }) => {
      const r = resolve($.props, $.queries.mailboxes, $.queries.folders);

      // Replaces the sheet's history entry, so Back returns to the mailbox before.
      return $.run(
        NavigateMail.make({
          to:
            mailboxId === r.mailbox?.id
              ? mailPlace(mailboxId, r.folder, r.conversationId, {
                  ...r.location.search,
                  sheet: undefined,
                })
              : mailPlace(mailboxId, switchFolder(r.folder), null),
          replace: true,
        })
      );
    },
  },
  view: (h) => {
    const r = resolve(h.props, h.queries.mailboxes, h.queries.folders);

    return h.div
      .style({ display: "contents" })
      .children(
        Faces(h, r),
        r.mailbox && r.mailboxes && r.location.search.sheet === "mailboxes"
          ? MailboxSheet(h, r)
          : null
      );
  },
});

function Faces(h: H, r: Resolved) {
  if (!r.mailboxes) {
    return h.nav
      .class("mx-faces")
      .attrs({ "aria-label": "Mailboxes", "aria-busy": "true" });
  }

  return h.nav
    .class("mx-faces")
    .attr("aria-label", "Mailboxes")
    .children(
      r.mailboxes.map((mailbox) => {
        const face = faceOf(mailbox);
        const current = mailbox.id === r.mailbox?.id;

        return h.a
          .key(mailbox.id)
          .class("mx-face-link", current && "on")
          .attrs({
            href: mailHref(mailbox.id, switchFolder(r.folder), null),
            "aria-current": current ? "page" : undefined,
            "aria-label": `${mailbox.displayName}${mailbox.unreadCount ? `, ${mailbox.unreadCount} unread` : ""}`,
            title: mailbox.address,
          })
          .style({ "--face": accentOf(mailbox) })
          .on("pointerenter", () =>
            current
              ? undefined
              : MailboxSwitcherMessage.HoveredMailbox({ mailboxId: mailbox.id })
          )
          .children(
            h.span
              .class(
                "mx-face-sq",
                mailbox.kind === "personal" && "me-face",
                mailbox.kind === "shared" && face.emoji && "emoji"
              )
              .style(
                mailbox.kind === "personal"
                  ? {}
                  : { background: face.background, color: face.color }
              )
              .children(
                mailbox.kind === "personal"
                  ? initials(mailbox.displayName)
                  : face.text,
                mailbox.unreadCount > 0 &&
                  h.span.class("mx-bd").children(String(mailbox.unreadCount))
              ),
            h.small(mailboxLabel(mailbox))
          );
      }),
      r.mailboxes.length > 1 &&
        h.button
          .class("mx-faces-more")
          .attrs({
            type: "button",
            "aria-haspopup": "dialog",
            "aria-label": "Switch mailbox",
            title: "Switch mailbox",
          })
          .on("click", MailboxSwitcherMessage.ClickedMailboxSheet())
          .children(Icon(h, ChevronsUpDown))
    );
}

/**
 * The phone's mailbox switcher (`?sheet=mailboxes`): every mailbox the
 * person can open, the current one checked. Picking one keeps the folder
 * when that mailbox has it, otherwise opens its Inbox.
 */
function MailboxSheet(h: H, r: Resolved) {
  const mailboxes = r.mailboxes ?? [];

  return Dialog(h, {
    key: "mailbox-sheet",
    props: { open: true },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: ({ reason }) =>
        reason === "focus-out"
          ? undefined
          : MailboxSwitcherMessage.ClosedMailboxSheet(),
      Settled: () => undefined,
    },
    view: (dialog) =>
      h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("mx-sheet-viewport")).children(
            dialog.popup(h.div.class("mx-sheet")).children(
              h.span.class("mx-sheet-grip").attr("aria-hidden", "true"),
              h.header.class("mx-sheet-head").children(
                h.div.children(
                  dialog.title(h.h2).children("Mailboxes"),
                  dialog
                    .description(h.p)
                    .children("Switch to another mailbox you can open")
                ),
                dialog
                  .close(
                    h.button.class("mx-sheet-x").attrs({
                      type: "button",
                      "aria-label": "Close mailboxes",
                    })
                  )
                  .children(Icon(h, X))
              ),
              h.ul.class("mx-sheet-list").children(
                mailboxes.map((mailbox) => {
                  const current = mailbox.id === r.mailbox?.id;
                  const face = faceOf(mailbox);

                  return h.li.key(mailbox.id).children(
                    h.button
                      .class("mx-sheet-item", current && "on")
                      .attrs({
                        type: "button",
                        "aria-current": current ? "true" : undefined,
                      })
                      .on(
                        "click",
                        MailboxSwitcherMessage.PickedMailbox({
                          mailboxId: mailbox.id,
                        })
                      )
                      .children(
                        h.span
                          .class(
                            "mx-face-sq",
                            mailbox.kind === "personal" && "me-face",
                            mailbox.kind === "shared" && face.emoji && "emoji"
                          )
                          .style(
                            mailbox.kind === "personal"
                              ? {}
                              : {
                                  background: face.background,
                                  color: face.color,
                                }
                          )
                          .attr("aria-hidden", "true")
                          .children(
                            mailbox.kind === "personal"
                              ? initials(mailbox.displayName)
                              : face.text
                          ),
                        h.span
                          .class("mx-sheet-name")
                          .children(
                            h.b(mailbox.displayName),
                            h.small(mailbox.address)
                          ),
                        mailbox.unreadCount > 0 &&
                          h.span
                            .class("mx-sheet-count")
                            .attr("aria-label", `${mailbox.unreadCount} unread`)
                            .children(String(mailbox.unreadCount)),
                        current &&
                          h.span
                            .class("mx-sheet-check")
                            .children(Icon(h, Check))
                      )
                  );
                })
              )
            )
          )
        )
      ),
  });
}

/** The strip scrolls sideways on a phone: the open folder is brought into it. */
const ShowOpenFolder = Mount.make(
  "mail/ShowOpenFolder",
  { args: {} },
  (pill: HTMLElement) =>
    Effect.sync(() => {
      const strip = pill.parentElement;

      if (strip === null) return;
      const box = strip.getBoundingClientRect();
      const at = pill.getBoundingClientRect();
      strip.scrollLeft += at.left - box.left - (box.width - at.width) / 2;
    }).pipe(Effect.as(Component.noop))
);

/** The folders of the open mailbox, as links: the current one marked. */
export function FolderPills<M>(h: HtmlTypes.H<M>, r: Resolved) {
  const { mailbox } = r;

  if (!mailbox || !r.folders) {
    return h.nav.class("mx-pills").attr("aria-label", "Folders");
  }

  return h.nav
    .class("mx-pills")
    .attr("aria-label", "Folders")
    .children(
      orderedFolders(r.folders).map((folder) => {
        const count = folderCount(folder);
        const current = folder.id === r.folder;

        const pill = h.a
          .key(folder.id)
          .class("mx-pill", current && "on")
          .attrs({
            href: mailHref(
              mailbox.id,
              folder.id,
              null,
              keptSearch(r.location.search)
            ),
            "aria-current": current ? "page" : undefined,
            "aria-label": count
              ? `${folder.name}, ${folderCountLabel(folder, count)}`
              : folder.name,
          })
          .children(
            folder.name,
            count > 0 && h.span.class("mx-pill-n").children(String(count))
          );

        return current ? pill.onMount(ShowOpenFolder({})) : pill;
      })
    );
}

export const MailboxSwitcher = MailboxSwitcherNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(NavigateMail.layer, PrefetchMailboxes.layer).pipe(
      Layer.provideMerge(MailDataLayer)
    )
  )
);
