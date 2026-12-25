/**
 * Mail's sections under Settings and Administration, its panels on a
 * person's and a team's page, and its block on Settings → Notifications.
 * Every screen is its own lazy chunk.
 */
import type { ClientModule } from "@open-workspace/core/ui";
import { lazyFallback, preloadedLazy } from "@open-workspace/core/ui";
import {
  Archive,
  FileChartColumn,
  ListFilter,
  MonitorSmartphone,
  PenLine,
  Plane,
  ShieldBan,
  Sparkles,
} from "lucide";

import { MANAGE_BLOCKED_SENDERS } from "../../shared/permissions.ts";

const SignatureSettings = preloadedLazy("SignatureSettings", () =>
  import("./signature-settings.ts").then((m) => m.SignatureSettings)
);

const AutoReplySettings = preloadedLazy("AutoReplySettings", () =>
  import("./auto-reply-settings.ts").then((m) => m.AutoReplySettings)
);

const MailboxOrganize = preloadedLazy("MailboxOrganize", () =>
  import("./mailbox-organize.ts").then((m) => m.MailboxOrganize)
);

/** The mailbox a sorting section shows: the URL's `?mailbox=`. */
const mailboxOf = (search: string) =>
  new URLSearchParams(search).get("mailbox");

const MailAppsSettings = preloadedLazy("MailAppsSettings", () =>
  import("./mail-apps-settings.ts").then((m) => m.MailAppsSettings)
);

const MailNotifications = preloadedLazy("MailNotifications", () =>
  import("./mail-notifications.ts").then((m) => m.MailNotifications)
);

const BlockedSenders = preloadedLazy("BlockedSenders", () =>
  import("../admin/blocked-senders.ts").then((m) => m.BlockedSenders)
);

const MailArchive = preloadedLazy("MailArchive", () =>
  import("../admin/mail-archive.ts").then((m) => m.MailArchive)
);

const DeliveryReports = preloadedLazy("DeliveryReports", () =>
  import("../admin/delivery-reports.ts").then((m) => m.DeliveryReports)
);

const AddressPanel = preloadedLazy("AddressPanel", () =>
  import("../admin/address-panel.ts").then((m) => m.AddressPanel)
);

export const mailSlots = {
  settings: [
    {
      id: "signature",
      label: "Signature",
      description: "Added to messages you send from your own mailboxes.",
      icon: PenLine,
      view: (h, context) =>
        SignatureSettings(h, {
          key: "signature",
          props: { dialog: context.dialog },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "auto-reply",
      label: "Auto-reply",
      description: "Answer incoming mail automatically while you're away.",
      icon: Plane,
      view: (h, context) =>
        AutoReplySettings(h, {
          key: "auto-reply",
          props: { dialog: context.dialog },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "rules",
      label: "Sorting rules",
      description: "Choose the folder for new mail.",
      icon: ListFilter,
      view: (h, context) =>
        MailboxOrganize(h, {
          key: "rules",
          props: { section: "rules", mailbox: mailboxOf(context.search) },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "ai-sorting",
      label: "AI sorting",
      description: "Sort new mail into folders when no rule decides.",
      icon: Sparkles,
      view: (h, context) =>
        MailboxOrganize(h, {
          key: "ai-sorting",
          props: { section: "ai-sorting", mailbox: mailboxOf(context.search) },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "blocked",
      label: "Blocked senders",
      description: "Senders whose mail goes to Spam.",
      icon: ShieldBan,
      view: (h, context) =>
        MailboxOrganize(h, {
          key: "blocked",
          props: { section: "blocked", mailbox: mailboxOf(context.search) },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "mail-apps",
      label: "Mail apps",
      description: "Connect a JMAP mail app with your account.",
      icon: MonitorSmartphone,
      view: (h, { origin }) =>
        MailAppsSettings(h, {
          key: "mail-apps",
          props: { origin },
          fallback: lazyFallback(h),
        }),
    },
  ],
  admin: [
    {
      id: "blocked-senders",
      label: "Blocked senders",
      icon: ShieldBan,
      permission: MANAGE_BLOCKED_SENDERS,
      title: "Blocked senders",
      description:
        "Addresses and domains blocked for every mailbox in the workspace.",
      view: (h, context) =>
        BlockedSenders(h, {
          key: "blocked-senders",
          props: { dialog: context.dialog },
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "mail-archive",
      label: "Mail archive",
      icon: Archive,
      // Administrators only, like Backups.
      title: "Mail archive",
      description:
        "A write-once copy of every message the workspace receives and sends.",
      view: (h) =>
        MailArchive(h, {
          key: "mail-archive",
          props: {},
          fallback: lazyFallback(h),
        }),
    },
    {
      id: "delivery-reports",
      label: "Delivery reports",
      icon: FileChartColumn,
      // Administrators only, like the mail archive.
      title: "Delivery reports",
      description:
        "What other mail servers report about your domains: mail delivered to you over TLS, and mail sent as you.",
      view: (h) =>
        DeliveryReports(h, {
          key: "delivery-reports",
          props: {},
          fallback: lazyFallback(h),
        }),
    },
  ],
  // Addresses, with their signatures, auto-replies and forwards.
  person: [
    {
      id: "mailboxes",
      view: (h, context) =>
        AddressPanel(h, {
          key: `addresses-${context.personId}`,
          props: {
            owner: "person",
            ownerId: context.personId,
            dialog: context.dialog,
            viewer: context.user,
          },
          fallback: lazyFallback(h),
        }),
    },
  ],
  team: [
    {
      id: "addresses",
      view: (h, context) =>
        AddressPanel(h, {
          key: `addresses-${context.teamId}`,
          props: {
            owner: "team",
            ownerId: context.teamId,
            dialog: context.dialog,
            viewer: context.user,
          },
          fallback: lazyFallback(h),
        }),
    },
  ],
  notifications: [
    {
      id: "mailboxes",
      view: (h) =>
        MailNotifications(h, {
          key: "mail-notifications",
          props: {},
          fallback: lazyFallback(h),
        }),
    },
  ],
  personErasure:
    "Their mailboxes with all their mail, their drafts and signature are deleted.",
} satisfies Partial<ClientModule>;
