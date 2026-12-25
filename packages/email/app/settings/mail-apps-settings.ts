import {
  AppRoute,
  Banner,
  Chip,
  CopyButton,
  Facts,
  Group,
  Icon,
  FailedLoad,
  LoadingRows,
  PageHeader,
  Row,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { Inbox, Unplug, UsersRound } from "lucide";

import { mailOauthScopes } from "../../shared/permissions.ts";
import { kept, ListMailboxes, MailClient, MailVersions } from "../mail/api.ts";

import "../styles/mail-settings.css";

const MailAppsMailboxesFailed = FailedLoad(
  "mail/MailAppsMailboxesFailed",
  ListMailboxes
);

/** What each mail scope is called where a person chooses it. */
const scopeNames = new Map([
  ["mail.read", "Read"],
  ["mail.send", "Send"],
  ["mail.organize", "Organize"],
]);

/**
 * Settings → Mail apps: how to connect a mail app over JMAP (RFC 8620/8621).
 * Apps sign in with OAuth in the browser; the apps a person approved are
 * listed, with a way to disconnect them, under Settings → Connected apps.
 */
export const MailAppsSettingsNoDeps = Html.component({
  name: "MailAppsSettings",
  /** The page's origin, which the JMAP session URL and the host are written from. */
  props: Schema.Struct({ origin: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { mailboxes: { query: ListMailboxes, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const sessionUrl = new URL("/.well-known/jmap", h.props.origin).toString();
    const { host } = new URL(h.props.origin);

    return h.div.class("settings-section mail-settings").children(
      PageHeader(
        h,
        "Connect a mail app",
        "Your mail in an app that speaks JMAP."
      ),
      h.section.class("card3").children(
        Facts(h, [
          {
            label: "JMAP session URL",
            value: sessionUrl,
            mono: true,
            trail: CopyButton(h, {
              key: "session-url",
              props: { text: sessionUrl, label: "Copy session URL" },
            }),
          },
        ]),
        h.p
          .class("card-note")
          .children(
            "Paste it where the app asks for a JMAP server or session URL. Some apps find it from this site's address, ",
            h.b(host),
            ", alone."
          )
      ),
      h.h2.class("subhead").children("Signing in"),
      h.p
        .class("sub-lede")
        .children(
          "There is no password to give the app. It opens this site in your browser, you sign in with your passkey, and you choose what it may do:"
        ),
      h.ul
        .class("scope-cards")
        .attr("aria-label", "What an app may be given")
        .children(
          mailOauthScopes.scopes.map((scope) =>
            h.li
              .key(scope.id)
              .children(
                h.b(scopeNames.get(scope.id) ?? scope.id),
                h.small(`${scope.label}.`)
              )
          )
        ),
      h.p
        .class("hint")
        .children(
          "The app gets only what you approve, and never more than you can do yourself in Mail."
        ),
      h.h2.class("subhead").children("Your mailboxes in the app"),
      h.p
        .class("sub-lede")
        .children("Every mailbox you can open shows up as its own account."),
      AsyncResult.match(kept(h.queries.mailboxes), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          MailAppsMailboxesFailed(h, {
            key: "failed",
            props: { what: "your mailboxes" },
          }),
        onSuccess: ({ value: mailboxes }) =>
          Group(h)
            .attrs({ role: "list", "aria-label": "Accounts a mail app sees" })
            .children(
              mailboxes.map((mailbox) =>
                Row(h, {
                  key: mailbox.id,
                  lead: h.span
                    .class("ic2")
                    .children(
                      Icon(h, mailbox.kind === "shared" ? UsersRound : Inbox)
                    ),
                  title: mailbox.address,
                  detail: mailbox.displayName,
                  trail: h.span
                    .class("row-trail")
                    .children(
                      mailbox.kind === "shared" && Chip(h, "Shared", "blue"),
                      !mailbox.canSend && Chip(h, "Read only")
                    ),
                }).attr("role", "listitem")
              )
            ),
      }),
      h.div.class("mail-apps-warning").children(
        Banner(h, {
          title: "Apple Mail, Outlook and Gmail can't connect",
          detail:
            "They use IMAP and SMTP with a password, which this workspace doesn't offer. Few apps speak JMAP yet: look for one that asks for a JMAP session URL and signs in through your browser. Everywhere else, use Mail here; it installs as an app on phones and computers.",
        })
      ),
      h.p.class("note").children(
        Icon(h, Unplug),
        h.span(
          "Every app you approve, mail apps and AI agents alike, is listed under ",
          h.a
            .class("inline-link")
            .attr(
              "href",
              AppRoute.Settings.href({ params: { section: "connected-apps" } })
            )
            .children("Connected apps"),
          " with what it may do. Disconnect one there and it loses access at once."
        )
      )
    );
  },
});

export const MailAppsSettings = MailAppsSettingsNoDeps.pipe(
  Component.provide(
    ListMailboxes.layer.pipe(
      Layer.provide([MailClient.layer, MailVersions.layer])
    )
  )
);
