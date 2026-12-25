import {
  EmptyState,
  keepLoaded,
  FailedLoad,
  LoadingRows,
  PageHeader,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { Plane } from "lucide";

import { MailClient } from "../mail/api.ts";
import { AutoReplyCard } from "./auto-reply-card.ts";
import { GetAutoReplyMailboxes } from "./queries.ts";

const AutoReplyMailboxesFailed = FailedLoad(
  "mail/AutoReplyMailboxesFailed",
  GetAutoReplyMailboxes
);

/** Settings → Auto-reply: the person's own mailboxes, not team inboxes. */
export const AutoReplySettingsNoDeps = Html.component({
  name: "AutoReplySettings",
  /** The page's open dialog (`?dialog=`). */
  props: Schema.Struct({ dialog: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { mailboxes: { query: GetAutoReplyMailboxes, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div.class("settings-section mail-settings").children(
      PageHeader(
        h,
        "Auto-reply",
        "Answer incoming mail automatically while you're away. Mailing lists, bounces, other auto-responders, Spam and Trash are never answered."
      ),
      AsyncResult.match(keepLoaded(h.queries.mailboxes), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          AutoReplyMailboxesFailed(h, {
            key: "failed",
            props: { what: "your mailboxes" },
          }),
        onSuccess: ({ value }) =>
          value.mailboxes.length === 0
            ? EmptyState(h, {
                icon: Plane,
                title: "You have no mailbox of your own",
                detail:
                  "Auto-replies answer from your own mailboxes. Shared inboxes get theirs under Administration → Teams.",
              })
            : h.div.class("mail-cards").children(
                value.mailboxes.map((mailbox) =>
                  AutoReplyCard(h, {
                    key: mailbox.id,
                    props: {
                      mailboxId: mailbox.id,
                      address: mailbox.address,
                      title: mailbox.address,
                      dialog: h.props.dialog,
                    },
                  })
                )
              ),
      })
    ),
});

export const AutoReplySettings = AutoReplySettingsNoDeps.pipe(
  Component.provide(
    GetAutoReplyMailboxes.layer.pipe(Layer.provide(MailClient.layer))
  )
);
