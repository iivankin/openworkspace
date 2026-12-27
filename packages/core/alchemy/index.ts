/* oxlint-disable oxc/no-barrel-file -- the package's public Alchemy entry point */
/*
 * `@open-workspace/core/alchemy`: what a deployment's alchemy.run.ts and a
 * module's infrastructure use. Only what is named here is public; the rest
 * of alchemy/ can change in any release.
 */
export { OpenWorkspace, providers, MAX_CRON_TRIGGERS } from "./workspace.ts";

export type {
  CoreEnv,
  ModuleEnv,
  OpenWorkspaceOutputs,
  OpenWorkspaceProps,
  WorkspaceModuleInfra,
  WorkspaceQueueConsumer,
} from "./workspace.ts";

export type { WorkspaceModuleClient } from "./client.ts";

export type { Json, WorkspaceServerEntry } from "./entry.ts";

export type { WorkspaceConfig } from "../worker/config/schema.ts";

export { OidcClient, SamlApp } from "./sso.ts";

export type {
  OidcClientProps,
  ProvisioningProps,
  SamlAppProps,
  WorkspaceEndpoints,
} from "./sso.ts";

export { Team } from "./teams.ts";

export type { TeamProps } from "./teams.ts";

export { Webhook } from "./webhooks.ts";

export type { WebhookProps } from "./webhooks.ts";

export { CnameRecord } from "./cname-record.ts";

export type { CnameRecordProps } from "./cname-record.ts";

export { EmailRouting, EmailSending } from "./email-domain.ts";

export { TagRecord } from "./tag-records.ts";

export type { TagRecordProps } from "./tag-records.ts";
