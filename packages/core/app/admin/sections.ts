import type { SessionUser } from "@open-workspace/core/shared/api";
import type { IconNode } from "lucide";
import {
  Bot,
  DatabaseBackup,
  KeyRound,
  Palette,
  UserRound,
  UsersRound,
  Webhook,
} from "lucide";

import { clientModules } from "../modules/registry.ts";

export type CoreSection = {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  /** Who else may open it; without one, administrators only. */
  readonly permission?: string;
};

/** Core's sections, under the workspace's name; each module's follow under its app's name. */
export const coreSections: readonly CoreSection[] = [
  { id: "branding", label: "Branding", icon: Palette },
  {
    id: "people",
    label: "People",
    icon: UserRound,
    permission: "manage_people",
  },
  { id: "teams", label: "Teams", icon: UsersRound, permission: "manage_teams" },
  {
    id: "sso-applications",
    label: "Single sign-on apps",
    icon: KeyRound,
    permission: "manage_apps",
  },
  {
    id: "webhooks",
    label: "Webhooks",
    icon: Webhook,
    permission: "manage_webhooks",
  },
  { id: "connected-apps", label: "Connected apps", icon: Bot },
  { id: "backups", label: "Backups", icon: DatabaseBackup },
];

/** Whether this person may open a section that asks for `permission`. */
export const mayOpen = (user: SessionUser, permission: string | undefined) =>
  user.role === "admin" ||
  (permission !== undefined && user.permissions.includes(permission));

/** Whether Administration has anything for this person (a permission alone may open no section, such as "Import mail"). */
export const managesWorkspace = (user: SessionUser) =>
  [
    ...coreSections,
    ...clientModules.flatMap((module) => module.admin ?? []),
  ].some((section) => mayOpen(user, section.permission));
