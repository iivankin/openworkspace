import { dateLocale } from "@open-workspace/core/ui/date-locale";

import type { MailboxColor } from "../../shared/addresses.ts";
import type { Mailbox, MailFolder } from "../../shared/api/mail-schemas.ts";
import { DRAFTS_FOLDER_ID, sortFolders } from "../../shared/folder-order.ts";

const systemFolderLabels = new Map([
  ["inbox", "Inbox"],
  ["sent", "Sent"],
  ["drafts", "Drafts"],
  ["archive", "Archive"],
  ["spam", "Spam"],
  ["trash", "Trash"],
]);

export function folderName(
  folder: string,
  folders: readonly MailFolder[] | undefined
) {
  return (
    folders?.find((item) => item.id === folder)?.name ??
    systemFolderLabels.get(folder) ??
    folder
  );
}

/** The count a folder shows: unread in Inbox and custom folders, every draft in Drafts. */
export function folderCount(folder: MailFolder) {
  if (folder.systemType === DRAFTS_FOLDER_ID) return folder.totalCount;

  return folder.kind === "custom" || folder.systemType === "inbox"
    ? folder.unreadCount
    : 0;
}

export function folderCountLabel(folder: MailFolder, count: number) {
  if (folder.systemType === DRAFTS_FOLDER_ID) {
    return `${count} ${count === 1 ? "draft" : "drafts"}`;
  }

  return `${count} unread`;
}

export const orderedFolders = (folders: readonly MailFolder[]) =>
  sortFolders(folders);

/** What an empty folder is for, so it reads as a place rather than a dead end. */
export function emptyFolderHint(systemType: string | null | undefined) {
  switch (systemType) {
    case "sent": {
      return "Messages you send from this mailbox appear here.";
    }

    case "archive": {
      return "Archive conversations to clear them from the Inbox without deleting them.";
    }

    case "spam": {
      return "Mail that looks like spam lands here instead of the Inbox.";
    }

    case "trash": {
      return "Deleted conversations wait here until you delete them permanently.";
    }

    case "drafts": {
      return "Messages you start writing are saved here until you send them.";
    }

    default: {
      return "New conversations will appear here as soon as they arrive.";
    }
  }
}

/** Two letters for a face: not of a name's "(Company)", nor of a label's "+2". */
export function initials(name: string) {
  const letters = name
    .replaceAll(/\([^)]*\)|[<>"]/gu, " ")
    .split(/\s+/u)
    .flatMap((word) => /^[\p{L}\p{N}]/u.exec(word) ?? []);

  const first = letters[0] ?? /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?";
  const last = letters.length > 1 ? letters.at(-1) : "";

  return `${first}${last}`.toUpperCase();
}

/** Soft tints for faces, chosen by a stable hash so a person keeps their colour. */
const tints = [
  ["#e3ecfb", "#2b4bb8"],
  ["#fbe6da", "#9a4a1f"],
  ["#e2f3e8", "#2c6e45"],
  ["#f6e3f3", "#8a3a7d"],
  ["#fdf0cf", "#7a5a12"],
  ["#e5eef0", "#2d5f6b"],
  ["#ece6fb", "#5a3ab0"],
] as const;

export function tintOf(key: string) {
  let hash = 0;

  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  // The index is in range: a remainder of the list's length.
  const [background, color] = tints[Math.abs(hash) % tints.length] ?? tints[0];

  return { background, color };
}

/** A shared mailbox's accent: its own colour, so the screen recolours when it is picked. */
const accents = [
  "#355cd4",
  "#c2562b",
  "#2c8a5a",
  "#9b3c8c",
  "#b48712",
  "#2d7a8c",
  "#6a48c8",
];

export function accentOf(mailbox: Mailbox | undefined) {
  if (!mailbox || mailbox.kind === "personal") return "#355cd4";

  if (mailbox.color !== null) return mailboxPalette[mailbox.color].accent;
  let hash = 0;

  for (const char of mailbox.id) hash = (hash * 31 + char.charCodeAt(0)) | 0;

  // The index is in range: a remainder of the list's length.
  return accents[Math.abs(hash) % accents.length] ?? "#355cd4";
}

/** Each colour an administrator can give a team address: its face's tints and the screen's accent. */
export const mailboxPalette: Record<
  MailboxColor,
  {
    readonly label: string;
    readonly background: string;
    readonly color: string;
    readonly accent: string;
  }
> = {
  peach: {
    label: "Peach",
    background: "#fde4d0",
    color: "#9a4a1f",
    accent: "#c2562b",
  },
  sun: {
    label: "Sun",
    background: "#fff0c4",
    color: "#7a5a12",
    accent: "#b48712",
  },
  mint: {
    label: "Mint",
    background: "#d9f0e0",
    color: "#2c6e45",
    accent: "#2c8a5a",
  },
  sky: {
    label: "Sky",
    background: "#dce6ff",
    color: "#2b4bb8",
    accent: "#355cd4",
  },
  lilac: {
    label: "Lilac",
    background: "#f2e0f7",
    color: "#8a3a7d",
    accent: "#9b3c8c",
  },
  slate: {
    label: "Slate",
    background: "#e9ebef",
    color: "#3d4555",
    accent: "#5d6577",
  },
};

/**
 * A shared mailbox's face: its emoji, or its initials, on its colour (or
 * one its id picks). A personal mailbox's face is its owner's.
 */
export function faceOf(mailbox: {
  readonly id: string;
  readonly displayName: string;
  readonly icon: string | null;
  readonly color: MailboxColor | null;
}) {
  const tint =
    mailbox.color === null ? tintOf(mailbox.id) : mailboxPalette[mailbox.color];

  return {
    text: mailbox.icon ?? initials(mailbox.displayName),
    emoji: mailbox.icon !== null,
    background: tint.background,
    color: tint.color,
  };
}

/** What a mailbox is called among `all`: `own` for one's own, or its address when there are several. */
export function mailboxLabel(
  mailbox: Mailbox,
  all: readonly Mailbox[],
  own: string
) {
  if (mailbox.kind === "shared") return mailbox.displayName || mailbox.address;

  return all.filter((item) => item.kind === "personal").length > 1
    ? mailbox.address
    : own;
}

const timeFormat = new Intl.DateTimeFormat(dateLocale, {
  hour: "numeric",
  minute: "2-digit",
});

const dayFormat = new Intl.DateTimeFormat(dateLocale, {
  weekday: "long",
  month: "long",
  day: "numeric",
});

const weekdayFormat = new Intl.DateTimeFormat(dateLocale, { weekday: "long" });

const shortFormat = new Intl.DateTimeFormat(dateLocale, {
  month: "short",
  day: "numeric",
});

const yearFormat = new Intl.DateTimeFormat(dateLocale, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const fullFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "full",
  timeStyle: "short",
});

function startOfDay(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  ).getTime();
}

/** The diary day a row belongs under: Today, Yesterday, Last 7 days, then months. */
export function dayGroup(iso: string, now: Date) {
  const date = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

  if (days <= 0) {
    return { key: "today", label: "Today", detail: dayFormat.format(date) };
  }

  if (days === 1) {
    return {
      key: "yesterday",
      label: "Yesterday",
      detail: weekdayFormat.format(date),
    };
  }

  if (days < 7) return { key: "week", label: "Last 7 days", detail: "" };

  const monthFormat: Intl.DateTimeFormatOptions = { month: "long" };

  if (date.getFullYear() !== now.getFullYear()) monthFormat.year = "numeric";

  const month = new Intl.DateTimeFormat(dateLocale, monthFormat).format(date);

  return {
    key: `m-${date.getFullYear()}-${date.getMonth()}`,
    label: month,
    detail: "",
  };
}

/** A row's time: the hour today, the date before. */
export function listTime(iso: string, now: Date) {
  const date = new Date(iso);

  if (startOfDay(date) === startOfDay(now)) return timeFormat.format(date);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

  if (days < 7) {
    return days === 1
      ? timeFormat.format(date)
      : weekdayFormat.format(date).slice(0, 3);
  }

  return date.getFullYear() === now.getFullYear()
    ? shortFormat.format(date)
    : yearFormat.format(date);
}

export function messageTime(iso: string, now: Date) {
  const date = new Date(iso);

  if (startOfDay(date) === startOfDay(now)) {
    return `Today, ${timeFormat.format(date)}`;
  }

  return `${date.getFullYear() === now.getFullYear() ? shortFormat.format(date) : yearFormat.format(date)}, ${timeFormat.format(date)}`;
}

export const fullDate = (iso: string) => fullFormat.format(new Date(iso));

/** What a file is by its extension, for its badge: "PDF", or "FILE" without one. */
export const fileKind = (filename: string) =>
  /.\.([a-z0-9]{1,8})$/iu.exec(filename)?.[1]?.slice(0, 4).toUpperCase() ??
  "FILE";

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function listFormat(items: readonly string[]) {
  return new Intl.ListFormat("en", {
    style: "long",
    type: "conjunction",
  }).format(items);
}
