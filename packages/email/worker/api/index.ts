import type { MountedApi } from "@open-workspace/core/module";
import { Layer } from "effect";

import { MailApi } from "../../shared/api/mail-api";
import { mailAccessCompanion } from "../mail/access";
import { ComposeHandlers } from "./handlers/compose";
import { ConversationsHandlers } from "./handlers/conversations";
import { MailAdminHandlers } from "./handlers/mail-admin";
import { MailSettingsHandlers } from "./handlers/mail-settings";
import { MailboxesHandlers } from "./handlers/mailboxes";
import { OrganizeHandlers } from "./handlers/organize";
import { SafetyHandlers } from "./handlers/safety";

/** Mail's HttpApi and handlers, for `WorkspaceModule.httpApi`. */
export const mailHttpApi: MountedApi = {
  // SAFETY: MountedApi takes any HttpApi, whose group map doesn't fit the
  // type; core serves MailApi only with these handlers.
  api: MailApi as never,
  // The mailbox list, or the access to the mailbox the path names, rides in the session lookup.
  companion: mailAccessCompanion,
  handlers: Layer.mergeAll(
    MailboxesHandlers,
    ConversationsHandlers,
    ComposeHandlers,
    SafetyHandlers,
    OrganizeHandlers,
    MailAdminHandlers,
    MailSettingsHandlers
  ),
};
