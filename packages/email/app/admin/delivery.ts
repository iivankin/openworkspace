/**
 * How addresses deliver, in words and icons, and the address form's rules:
 * pure helpers for the address panels and their editor.
 */
import { isValidExternalEmailAddress } from "@open-workspace/core/shared";
import type { IconNode } from "lucide";
import { Forward, Inbox, Mail, Send, Shuffle } from "lucide";

import {
  isMailboxIcon,
  listPostingCopy,
  MAX_FORWARD_DESTINATIONS,
} from "../../shared/addresses.ts";
import type {
  ListPostingPolicy,
  MailboxColor,
  MailboxDelivery,
} from "../../shared/addresses.ts";

/** What the helpers read of an address (GET /api/admin/mailboxes). */
export type AddressLike = {
  readonly id: string;
  readonly address: string;
  readonly displayName: string;
  readonly domain: string;
  readonly delivery: MailboxDelivery;
  readonly listPosting: ListPostingPolicy;
  readonly aliasOf: string | null;
  readonly forwardTo: readonly string[] | null;
  readonly catchAll: boolean;
  readonly icon: string | null;
  readonly color: MailboxColor | null;
};

/** The typed forward destinations, one per comma, space or line, each once. */
export function forwardDestinations(text: string) {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/u)
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
}

/** Why the server would refuse the destinations as typed. */
function forwardToError(text: string) {
  const destinations = forwardDestinations(text);

  if (destinations.length === 0) return "Add an address to forward to";

  if (destinations.length > MAX_FORWARD_DESTINATIONS) {
    return `Use at most ${MAX_FORWARD_DESTINATIONS} addresses`;
  }

  return destinations.every(isValidExternalEmailAddress)
    ? null
    : "Enter full addresses like name@example.com, separated by commas";
}

/** Short words for an address's delivery, as address lists show it. */
export function deliveryLabel(
  mailbox: AddressLike,
  mailboxes: readonly AddressLike[]
) {
  switch (mailbox.delivery) {
    case "list": {
      return `Mailing list, ${listPostingCopy[mailbox.listPosting].label.toLowerCase()} can write`;
    }

    case "alias": {
      const target = mailboxes.find((other) => other.id === mailbox.aliasOf);

      return `Alias of ${target?.address ?? "another address"}`;
    }

    case "forward": {
      return `Forwards to ${(mailbox.forwardTo ?? []).join(", ")}`;
    }

    default: {
      return mailbox.catchAll
        ? `${mailbox.displayName}, catch-all for @${mailbox.domain}`
        : mailbox.displayName;
    }
  }
}

export const deliveryBadge: Record<MailboxDelivery, string> = {
  inbox: "Inbox",
  list: "Mailing list",
  alias: "Alias",
  forward: "Forward",
};

export const deliveryIcon: Record<MailboxDelivery, IconNode> = {
  inbox: Inbox,
  list: Send,
  alias: Shuffle,
  forward: Forward,
};

type DeliveryChoice = {
  readonly value: MailboxDelivery;
  readonly label: string;
  readonly description: string;
  readonly icon: IconNode;
};

/** The deliveries a team's or a person's address may choose, in order. */
export const deliveryChoices: Record<
  "team" | "person",
  readonly DeliveryChoice[]
> = {
  team: [
    {
      value: "inbox",
      label: "Shared inbox",
      description: "One inbox the team opens together.",
      icon: Inbox,
    },
    {
      value: "list",
      label: "Mailing list",
      description: "Each member gets a copy in their own mailbox.",
      icon: Send,
    },
    {
      value: "alias",
      label: "Alias",
      description: "Delivers into another of the team's addresses.",
      icon: Shuffle,
    },
    {
      value: "forward",
      label: "Forward",
      description: "Sends mail on to outside addresses.",
      icon: Forward,
    },
  ],
  person: [
    {
      value: "inbox",
      label: "Own mailbox",
      description: "A mailbox of its own.",
      icon: Mail,
    },
    {
      value: "alias",
      label: "Alias",
      description: "Delivers into another of their mailboxes.",
      icon: Shuffle,
    },
    {
      value: "forward",
      label: "Forward",
      description: "Sends mail on to outside addresses.",
      icon: Forward,
    },
  ],
};

/** What the address editor holds; `forwardTo` as typed. */
export type AddressForm = {
  readonly displayName: string;
  readonly delivery: MailboxDelivery;
  readonly listPosting: ListPostingPolicy;
  readonly aliasOf: string | null;
  readonly forwardTo: string;
  readonly catchAll: boolean;
  /** A team inbox's emoji as typed or picked; "" for none. */
  readonly icon: string;
  readonly color: MailboxColor | null;
};

export function addressForm(displayName: string, mailbox: AddressLike | null) {
  return {
    displayName: mailbox?.displayName ?? displayName,
    delivery: mailbox?.delivery ?? "inbox",
    listPosting: mailbox?.listPosting ?? "workspace",
    aliasOf: mailbox?.aliasOf ?? null,
    forwardTo: mailbox?.forwardTo?.join(", ") ?? "",
    catchAll: mailbox?.catchAll ?? false,
    icon: mailbox?.icon ?? "",
    color: mailbox?.color ?? null,
  };
}

/** The form's mistakes, by field, in the words the old form used. */
export function addressFormErrors(form: AddressForm) {
  const name = form.displayName.trim();

  return {
    displayName:
      name.length < 2
        ? "Use at least 2 characters"
        : name.length > 80
          ? "Use at most 80 characters"
          : null,
    aliasOf:
      form.delivery === "alias" && !form.aliasOf
        ? "Choose the address it delivers into"
        : null,
    forwardTo:
      form.delivery === "forward" ? forwardToError(form.forwardTo) : null,
    // Only a team inbox shows its icon: delivering elsewhere, it's hidden and not saved.
    icon:
      form.delivery === "inbox" &&
      form.icon.trim() !== "" &&
      !isMailboxIcon(form.icon.trim())
        ? "Use one emoji"
        : null,
  };
}

/** What the admin API stores of a team inbox's face: its emoji (null for none) and colour. */
export function faceInput(form: AddressForm) {
  return {
    icon: form.icon.trim() === "" ? null : form.icon.trim(),
    color: form.color,
  };
}

/** What the admin API stores of the delivery: only the fields it uses. */
export function deliveryInput(form: AddressForm) {
  return {
    delivery: form.delivery,
    aliasOf: form.delivery === "alias" ? form.aliasOf : null,
    forwardTo:
      form.delivery === "forward" ? forwardDestinations(form.forwardTo) : null,
    catchAll: form.delivery === "inbox" && form.catchAll,
  };
}

/** What "Delete address" says goes with it. */
export function deleteAddressCopy(
  mailbox: AddressLike,
  aliases: readonly AddressLike[],
  ownerName: string | null
) {
  const keepsMail = mailbox.delivery === "inbox";

  return [
    "The address stops receiving mail.",
    keepsMail
      ? ownerName === null
        ? "All of its mail is deleted."
        : `All of its mail is deleted for ${ownerName}.`
      : null,
    aliases.length > 0
      ? `Its aliases are deleted too: ${aliases.map((alias) => alias.address).join(", ")}.`
      : null,
    keepsMail || aliases.length > 0 ? "This cannot be undone." : null,
  ]
    .filter((part) => part !== null)
    .join(" ");
}
