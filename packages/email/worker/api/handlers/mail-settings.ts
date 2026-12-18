import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { MailApi } from "../../../shared/api/mail-api";
import {
  ownAutoReplyMailboxes,
  readAutoReply,
  saveAutoReply,
  turnOffAutoReply,
} from "../../mail/auto-reply-routes";
import {
  notificationPreferences,
  setNotificationPreference,
} from "../../mail/push-notifications";
import { saveSignatureView, signatureView } from "../../mail/signature-routes";
import { loadSignature } from "../../mail/signatures";
import { MailGuardLive } from "../mail-guard";
import { operation } from "../operation";

const Handlers = HttpApiBuilder.group(MailApi, "mailSettings", (handlers) =>
  handlers
    .handle("signature", () =>
      operation(async (c) => {
        const owner = { userId: c.get("user").id };

        return signatureView(owner, await loadSignature(c.env, owner));
      })
    )
    .handle("saveSignature", ({ payload }) =>
      operation((c) =>
        saveSignatureView(c, { userId: c.get("user").id }, payload)
      )
    )
    .handle("autoReplyMailboxes", () => operation(ownAutoReplyMailboxes))
    .handle("autoReply", ({ params }) =>
      operation((c) => readAutoReply(c, params.id))
    )
    .handle("saveAutoReply", ({ params, payload }) =>
      operation((c) => saveAutoReply(c, params.id, payload))
    )
    .handle("turnOffAutoReply", ({ params }) =>
      operation((c) => turnOffAutoReply(c, params.id))
    )
    // MailGuard checked the session (requireSessionAuth) and set the user.
    .handle("notificationPreferences", () =>
      operation((c) => notificationPreferences(c.env, c.get("user").id))
    )
    .handle("setNotificationPreference", ({ params, payload }) =>
      operation((c) =>
        setNotificationPreference(
          c.env,
          c.get("user").id,
          params.mailboxId,
          payload.enabled
        )
      )
    )
);

export const MailSettingsHandlers = Handlers.pipe(Layer.provide(MailGuardLive));
