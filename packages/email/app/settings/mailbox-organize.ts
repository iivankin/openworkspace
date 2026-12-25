/**
 * Settings → Sorting rules, AI sorting and Blocked senders: how a mailbox
 * sorts its mail. The person picks the mailbox (the URL's `?mailbox=`) when
 * they can reach more than their own.
 */
import {
  EmptyState,
  FailedLoad,
  LoadingRows,
  PageHeader,
} from "@open-workspace/core/ui";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { Inbox } from "lucide";

import type { Mailbox } from "../../shared/api/mail-schemas.ts";
import { kept, ListMailboxes } from "../mail/api.ts";
import { mailboxLabel } from "../mail/format.ts";
import { OrganizeLayer } from "../mail/organize-api.ts";
import { AiTabNoDeps } from "../mail/organize/ai-tab.ts";
import { BlockedTabNoDeps } from "../mail/organize/blocked-tab.ts";
import { RulesTabNoDeps } from "../mail/rules.ts";

const OrganizeMailboxesFailed = FailedLoad(
  "mail/OrganizeMailboxesFailed",
  ListMailboxes
);

export const MailboxOrganizeSection = Schema.Literals([
  "rules",
  "ai-sorting",
  "blocked",
]);

export type MailboxOrganizeSection = typeof MailboxOrganizeSection.Type;

const pages = {
  rules: {
    title: "Sorting rules",
    lede: "Rules choose the folder for new mail.",
  },
  "ai-sorting": {
    title: "AI sorting",
    lede: "AI sorts new mail into folders when no rule decides.",
  },
  blocked: {
    title: "Blocked senders",
    lede: "Mail from these senders goes straight to Spam.",
  },
} as const;

const RulesTab = RulesTabNoDeps.pipe(Component.provide(OrganizeLayer));
const AiTab = AiTabNoDeps.pipe(Component.provide(OrganizeLayer));
const BlockedTab = BlockedTabNoDeps.pipe(Component.provide(OrganizeLayer));

/** Your own mailbox first, then the shared ones by name. */
const ordered = (mailboxes: readonly Mailbox[]) =>
  [...mailboxes].sort(
    (a, b) =>
      Number(b.kind === "personal") - Number(a.kind === "personal") ||
      a.displayName.localeCompare(b.displayName)
  );

export const MailboxOrganizeNoDeps = Html.component({
  name: "MailboxOrganize",
  props: Schema.Struct({
    section: MailboxOrganizeSection,
    /** The URL's `?mailbox=`, or null for your own. */
    mailbox: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { mailboxes: { query: ListMailboxes, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const { section } = h.props;
    const page = pages[section];

    return h.div.class("settings-section mail-settings").children(
      PageHeader(h, page.title, page.lede),
      AsyncResult.match(kept(h.queries.mailboxes), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          OrganizeMailboxesFailed(h, {
            key: "failed",
            props: { what: "your mailboxes" },
          }),
        onSuccess: ({ value }) => {
          const mailboxes = ordered(value);

          const open =
            mailboxes.find((mailbox) => mailbox.id === h.props.mailbox) ??
            mailboxes[0];

          if (open === undefined) {
            return EmptyState(h, {
              icon: Inbox,
              title: "You have no mailbox",
              detail: "Sorting applies to the mailboxes you can open in Mail.",
            });
          }

          const props = { mailboxId: open.id, canOrganize: open.canOrganize };

          return h.div.class("mx-org-settings").children(
            mailboxes.length > 1 &&
              h.nav
                .class("segm mx-segm mx-org-boxes")
                .attr("aria-label", "Mailbox")
                .children(
                  mailboxes.map((mailbox) =>
                    h.a
                      .key(mailbox.id)
                      .attrs({
                        href: `/settings/${section}?mailbox=${encodeURIComponent(mailbox.id)}`,
                        title: mailbox.address,
                        "aria-current":
                          mailbox.id === open.id ? "page" : undefined,
                      })
                      .children(
                        mailboxLabel(mailbox, mailboxes, "Your mailbox")
                      )
                  )
                ),
            open.kind === "shared" &&
              h.p
                .class("mx-org-shared")
                .children(`Shared with everyone who can open ${open.address}.`),
            section === "rules"
              ? RulesTab(h, {
                  key: `rules-${open.id}`,
                  props: { mailboxId: open.id },
                  fallback: () => LoadingRows(h, 2),
                })
              : section === "ai-sorting"
                ? AiTab(h, {
                    key: `ai-${open.id}`,
                    props,
                    fallback: () => LoadingRows(h, 2),
                  })
                : BlockedTab(h, {
                    key: `blocked-${open.id}`,
                    props,
                    fallback: () => LoadingRows(h, 2),
                  })
          );
        },
      })
    );
  },
});

export const MailboxOrganize = MailboxOrganizeNoDeps.pipe(
  Component.provide(OrganizeLayer)
);
