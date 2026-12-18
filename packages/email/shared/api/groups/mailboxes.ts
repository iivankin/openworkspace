import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { MAIL_ORGANIZE_SCOPE, MAIL_READ_SCOPE } from "../../permissions.ts";
import { ConversationPlace, Mailbox, MailFolder } from "../mail-schemas.ts";

const ok = { ok: Schema.Literal(true) };

/**
 * Mailboxes, folders (create, rename, reorder, empty), recipient suggestions,
 * notification preferences. The realtime WebSocket stays on Hono.
 */
export class MailboxesGroup extends HttpApiGroup.make("mailboxes")
  .add(
    HttpApiEndpoint.get("list", "/api/mail/mailboxes", {
      success: Schema.Struct({ ...ok, mailboxes: Schema.Array(Mailbox) }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.get("folders", "/api/mail/mailboxes/:id/folders", {
      params: { id: Schema.String },
      success: Schema.Struct({
        ...ok,
        version: Schema.Number,
        folders: Schema.Array(MailFolder),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.post(
      "emptyFolder",
      "/api/mail/mailboxes/:id/folders/:folder/empty",
      {
        params: {
          id: Schema.String,
          folder: Schema.Literals(["trash", "spam"]),
        },
        success: Schema.Struct({
          ...ok,
          deleted: Schema.Number,
          remaining: Schema.Number,
          places: Schema.Array(ConversationPlace),
        }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] })
  )
  .middleware(Authenticated) {}
