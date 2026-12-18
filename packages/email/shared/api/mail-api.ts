/**
 * Mail's JSON API as an Effect HttpApi. The Worker implements it (worker/api),
 * the browser app derives its queries and Commands from it. Wire format as
 * before: `{ ok: true, ... }` and core's `ApiFailure`.
 */
import { HttpApi } from "effect/http-api";

import { ComposeGroup } from "./groups/compose.ts";
import { ConversationsGroup } from "./groups/conversations.ts";
import { MailAdminGroup } from "./groups/mail-admin.ts";
import { MailSettingsGroup } from "./groups/mail-settings.ts";
import { MailboxesGroup } from "./groups/mailboxes.ts";
import { OrganizeGroup } from "./groups/organize.ts";
import { SafetyGroup } from "./groups/safety.ts";

export class MailApi extends HttpApi.make("mail")
  .add(MailboxesGroup)
  .add(ConversationsGroup)
  .add(ComposeGroup)
  .add(SafetyGroup)
  .add(OrganizeGroup)
  .add(MailAdminGroup)
  .add(MailSettingsGroup) {}
