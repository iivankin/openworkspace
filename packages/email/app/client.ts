import type { ClientModule, ScreenContext } from "@open-workspace/core/ui";
import type { Html } from "effect/ui/html";
import { Mail, PenLine } from "lucide";

import "./styles/mail.css";

import { emailWebhookEvents } from "../shared/webhooks.ts";
import { MailVersions } from "./mail/api.ts";
import { MailBadge, MailRealtime } from "./mail/background.ts";
import { MailOutbox, mailOutboxLayer } from "./mail/composer/outbox.ts";
import { mailFinderSource } from "./mail/finder-source.ts";
import { MailHomePanel } from "./mail/home-panel.ts";
import { MailScreen } from "./mail/mail-screen.ts";
import { locationOf, parseMailRoute } from "./mail/routes.ts";
import { mailSlots } from "./settings/slots.ts";

const screen = <M>(h: Html.H<M>, context: ScreenContext) =>
  // Kept mounted across the screen's pages, so its writes and Undo survive moving between them.
  MailScreen(h, {
    key: "mail",
    props: {
      path: context.path,
      search: context.search,
      now: context.now,
      userId: context.user.id,
      userName: context.user.name,
    },
    fallback: () =>
      h.div
        .class("page empty")
        .children(
          h.h1("Mail"),
          h.p("Mail couldn't be shown. Reload the page.")
        ),
  });

/** Mail's part of the browser app: the mail screen, its rail badge, the realtime sockets and the outbox. */
const mail: ClientModule = {
  name: "email",
  app: {
    label: "Mail",
    icon: Mail,
    path: "/mail",
    badge: (h) => MailBadge(h, { fallback: () => h.span.attr("hidden", "") }),
  },
  routes: [{ prefix: "/mail", view: screen }],
  // On Home: the newest unread conversations, across the person's mailboxes.
  homePanels: [
    {
      id: "unread",
      view: <M>(h: Html.H<M>) =>
        MailHomePanel(h, {
          fallback: () => h.span.attr("hidden", ""),
        }),
    },
  ],
  // The finder's Mail scope: the open folder's matches, and its list filtered by the text.
  finderSources: [mailFinderSource],
  // The query keys mail's screens read (routes.ts): changes to them are navigations.
  search: [
    "q",
    "match",
    "quote",
    "unread",
    "sheet",
    "original",
    "preview",
    "panel",
    "organize",
    "safety",
    "compose",
    // Settings → Sorting rules, AI sorting and Blocked senders: the mailbox shown.
    "mailbox",
  ],
  // A notification opens its conversation with the composer (and search)
  // that is open, while the mailbox stays.
  openNotification: (href, current) => {
    const target = new URL(href, "http://app.invalid");
    const here = locationOf(parseMailRoute(current.path, current.search));

    const there = locationOf(
      parseMailRoute(target.pathname, target.search.slice(1))
    );

    if (there.mailboxId === null || there.mailboxId !== here.mailboxId) {
      return href;
    }

    const params = new URLSearchParams(target.search);

    if (here.search.compose) params.set("compose", here.search.compose);

    if (here.search.q) params.set("q", here.search.q);
    const query = params.toString();

    return `${target.pathname}${query ? `?${query}` : ""}${target.hash}`;
  },
  ...mailSlots,
  webhookEvents: emailWebhookEvents,
  // The share sheet's "New message": a composer with what was shared (subject, text, files).
  shareTargets: [
    {
      id: "email.compose",
      label: "New message",
      icon: PenLine,
      accepts: { text: true, files: true },
      // The share's fresh id names the draft the composer saves.
      href: (_shared, { id }) => `/mail?compose=share-drf_${id}`,
    },
  ],
  background: (h, context) =>
    MailRealtime(h, {
      props: { path: context.path, search: context.search },
      fallback: () => h.span.attr("hidden", ""),
      onEmit: { CountedUnread: ({ count }) => context.onUnread(count) },
    }),
  // Saves and sends that outlive their composer.
  providers: [MailOutbox],
  // The outbox's writes, and what the app's query cache holds of each
  // mailbox, for the realtime sockets.
  layers: [mailOutboxLayer, MailVersions.layer],
};

declare module "@open-workspace/core/ui" {
  interface HostedProviders {
    MailOutbox: typeof MailOutbox;
  }
}

export default mail;
