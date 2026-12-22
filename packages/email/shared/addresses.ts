/** How the mail module's addresses deliver, for the Worker and the browser app. */

/**
 * Where an address's mail goes: its own mailbox (inbox), every team member's
 * own mailbox (list, team addresses only), another mailbox (alias), or
 * outside addresses (forward).
 */
export const mailboxDeliveries = ["inbox", "list", "alias", "forward"] as const;

/** Outside addresses one `forward` address may send each message on to. */
export const MAX_FORWARD_DESTINATIONS = 5;

export type MailboxDelivery = (typeof mailboxDeliveries)[number];

/** What an alias may deliver into: an address that takes mail itself. */
const ALIAS_TARGET_DELIVERIES = ["inbox", "list"] as const;

/** Whether an alias may deliver into an address delivering this way. */
export function isAliasTarget(delivery: MailboxDelivery) {
  return ALIAS_TARGET_DELIVERIES.some((target) => target === delivery);
}

export const listPostingPolicies = ["anyone", "workspace", "members"] as const;

export type ListPostingPolicy = (typeof listPostingPolicies)[number];

export const listPostingCopy: Record<
  ListPostingPolicy,
  { label: string; description: string }
> = {
  anyone: {
    label: "Anyone",
    description: "Any sender, including people outside the workspace.",
  },
  workspace: {
    label: "Workspace",
    description: "Only verified mail from the workspace's own addresses.",
  },
  members: {
    label: "Members",
    description: "Only verified mail from people on the team.",
  },
};

/**
 * The colours a team address's face can take, as in the mail app's
 * mailbox switcher; `app/mail/format.ts` has each one's tints.
 */
export const mailboxColors = [
  "peach",
  "sun",
  "mint",
  "sky",
  "lilac",
  "slate",
] as const;

export type MailboxColor = (typeof mailboxColors)[number];

/**
 * One emoji from emoji properties, for browsers without the `v` flag
 * (Safari before 17, older Chrome): a flag, a keycap, a tag flag, a skin
 * tone and a ZWJ sequence each count as one, as in RGI_Emoji.
 */
export const oneEmojiByProperties =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|(?!\p{Regional_Indicator}|\p{Emoji_Modifier})(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\p{Emoji_Modifier}?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;

/**
 * One emoji as Unicode recommends it. Made when first needed, so an engine
 * without the `v` flag doesn't fail to load the app; it gets the
 * properties' version instead.
 */
let oneEmoji: RegExp | undefined;

function rgiEmoji() {
  try {
    // oxlint-disable-next-line eslint/prefer-regex-literals -- TypeScript takes the `v` flag in a literal only from ES2024, and a literal would throw where it isn't known
    oneEmoji ??= new RegExp(String.raw`^\p{RGI_Emoji}$`, "v");
  } catch {
    oneEmoji = oneEmojiByProperties;
  }

  return oneEmoji;
}

/**
 * Whether `value` can be a team address's icon: exactly one emoji. A
 * variation selector the emoji doesn't need (☕️, as keyboards type it) is
 * allowed.
 */
export function isMailboxIcon(value: string, pattern = rgiEmoji()) {
  return (
    value.length <= 32 &&
    (pattern.test(value) || pattern.test(value.replaceAll("\uFE0F", "")))
  );
}
