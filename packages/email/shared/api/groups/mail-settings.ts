import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Effect, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { autoReplyAudiences } from "../../mail.ts";
import {
  MAIL_ORGANIZE_SCOPE,
  MAIL_READ_SCOPE,
  MAIL_SEND_SCOPE,
} from "../../permissions.ts";
import { MailGuard } from "../mail-guard.ts";
import {
  maxItems,
  maxLength,
  minLength,
  rule,
  ruleAt,
  TrimmedString,
} from "../rules.ts";

const ok = { ok: Schema.Literal(true) };
const Done = Schema.Struct(ok);

/* Rich content (signatures, auto-replies) ---------------------------------- */

/** An image of saved rich content, sent inline under its content id. */
export const RichImage = Schema.Struct({
  contentId: Schema.String,
  filename: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
});

export type RichImage = typeof RichImage.Type;

const ContentId = TrimmedString.check(
  minLength(1),
  maxLength(255),
  rule(
    (value: string) => /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/u.test(value),
    "Content ID is invalid"
  )
);

const UploadId = TrimmedString.check(
  minLength(1),
  maxLength(80),
  rule(
    (value: string) => /^upl_[a-f0-9]{32}$/u.test(value),
    "Attachment upload id is invalid"
  )
);

/** Saved rich content from the composer's editor. */
const richContentFields = {
  /** Stored as given; no text and no image deletes the content. */
  html: Schema.String.check(maxLength(20_000)),
  text: Schema.String.check(maxLength(10_000)),
  /**
   * Its `cid:` images: a new composer upload (`uploadId`), or one it already
   * had, kept under its content id. Defaults to none.
   */
  images: Schema.Array(
    Schema.Struct({
      contentId: ContentId,
      uploadId: Schema.optionalKey(UploadId),
    })
  )
    .check(maxItems(10))
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The mailbox new images were uploaded through (uploads are per mailbox). */
  uploadMailboxId: Schema.optionalKey(
    Schema.String.check(minLength(1), maxLength(80))
  ),
};

/* Signatures ---------------------------------------------------------------- */

/** A signature to save; empty text and no image deletes it. */
export const SignatureInput = Schema.Struct({
  ...richContentFields,
  /** Defaults to true. */
  useOnNew: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true))
  ),
  /** Defaults to true. */
  useOnReply: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true))
  ),
});

export type SignatureInput = typeof SignatureInput.Type;

/** A saved signature as the API shows it. */
export const SavedSignature = Schema.Struct({
  /** Its images are served from `/api/mail/signature-images/:ownerId/:contentId`. */
  ownerId: Schema.String,
  html: Schema.String,
  images: Schema.Array(RichImage),
  useOnNew: Schema.Boolean,
  useOnReply: Schema.Boolean,
});

export type SavedSignature = typeof SavedSignature.Type;

/** A signature, or null when none is saved (or saving emptied it). */
export const SignatureView = Schema.Struct({
  ...ok,
  signature: Schema.NullOr(SavedSignature),
});

export type SignatureView = typeof SignatureView.Type;

/* Auto-replies --------------------------------------------------------------- */

export const AutoReplyAudience = Schema.Literals(autoReplyAudiences);

/** One of the signed-in person's own mailboxes that can have an auto-reply. */
export const AutoReplyMailbox = Schema.Struct({
  id: Schema.String,
  address: Schema.String,
  displayName: Schema.String,
});

export type AutoReplyMailbox = typeof AutoReplyMailbox.Type;

/** One of an auto-reply's two messages as saved; kept when switched off. */
export const AutoReplyMessage = Schema.Struct({
  enabled: Schema.Boolean,
  /** Null for "Auto: <original subject>". */
  subject: Schema.NullOr(Schema.String),
  html: Schema.String,
  images: Schema.Array(RichImage),
});

export type AutoReplyMessage = typeof AutoReplyMessage.Type;

export const AutoReplySettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** ISO strings. */
  startsAt: Schema.NullOr(Schema.String),
  endsAt: Schema.NullOr(Schema.String),
  replyIntervalDays: Schema.Number,
  /** For senders in the workspace's mail domains. */
  inside: AutoReplyMessage,
  /** For everyone else, or only people the mailbox has written to. */
  outside: Schema.Struct({
    ...AutoReplyMessage.fields,
    audience: AutoReplyAudience,
  }),
  /** ISO string. */
  updatedAt: Schema.String,
});

export type AutoReplySettings = typeof AutoReplySettings.Type;

/** A mailbox's auto-reply: whether it answers now, and what it says. */
export const AutoReplyState = Schema.Struct({
  /** Saved images are shown from `/api/mail/mailboxes/:id/auto-reply/images/:contentId` of this mailbox. */
  ownerId: Schema.String,
  status: Schema.Literals(["off", "scheduled", "ended", "active"]),
  settings: Schema.NullOr(AutoReplySettings),
});

export type AutoReplyState = typeof AutoReplyState.Type;

/** zod's `z.iso.datetime({ offset: true })`. */
const ISO_DATETIME =
  /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$/u;

/** An ISO date and time with its offset, or null; defaults to null. */
const Timestamp = Schema.NullOr(
  Schema.String.check(
    rule((value: string) => ISO_DATETIME.test(value), "Invalid ISO datetime")
  )
).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)));

const autoReplyMessageFields = {
  enabled: Schema.Boolean,
  /** Empty or null for "Auto: <original subject>". Defaults to null. */
  subject: Schema.NullOr(TrimmedString.check(maxLength(998))).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null))
  ),
  ...richContentFields,
};

/** A mailbox's auto-reply to save. */
export const AutoReplyInput = Schema.Struct({
  /** Left out, it stays as saved (off for a new one). */
  enabled: Schema.optionalKey(Schema.Boolean),
  startsAt: Timestamp,
  endsAt: Timestamp,
  /** Days before the same sender is answered again. Defaults to 4. */
  replyIntervalDays: Schema.Number.check(
    rule(Number.isInteger, "Invalid input: expected int, received number"),
    rule((value: number) => value >= 1, "Too small: expected number to be >=1"),
    rule((value: number) => value <= 30, "Too big: expected number to be <=30")
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
  /** For senders in the workspace's mail domains. */
  inside: Schema.Struct(autoReplyMessageFields),
  /** For everyone else, or only people the mailbox has written to. */
  outside: Schema.Struct({
    ...autoReplyMessageFields,
    /** Defaults to "everyone". */
    audience: AutoReplyAudience.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("everyone" as const))
    ),
  }),
}).check(
  ruleAt(
    "endsAt",
    (value: {
      readonly startsAt: string | null;
      readonly endsAt: string | null;
    }) =>
      !value.startsAt ||
      !value.endsAt ||
      new Date(value.endsAt) > new Date(value.startsAt),
    "The end must be after the start"
  )
);

export type AutoReplyInput = typeof AutoReplyInput.Type;

/* Notifications ---------------------------------------------------------------- */

/** Whether a mailbox the signed-in person can open may notify them of new mail. */
export const NotificationPreference = Schema.Struct({
  mailboxId: Schema.String,
  displayName: Schema.String,
  address: Schema.String,
  /** On unless they turned it off. */
  enabled: Schema.Boolean,
});

export type NotificationPreference = typeof NotificationPreference.Type;

const autoReplyPath = "/api/mail/mailboxes/:id/auto-reply";
const idParams = { id: Schema.String };

/**
 * The signed-in person's settings: their signature, auto-replies (their own
 * mailboxes', or ones they manage under People and Teams), and which
 * mailboxes may notify them.
 */
export class MailSettingsGroup extends HttpApiGroup.make("mailSettings")
  .add(
    HttpApiEndpoint.get("signature", "/api/mail/signature", {
      success: SignatureView,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    // It rides on every message sent, so an app sets it only if it may send.
    HttpApiEndpoint.put("saveSignature", "/api/mail/signature", {
      payload: SignatureInput,
      success: SignatureView,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE, MAIL_SEND_SCOPE] }),

    HttpApiEndpoint.get("autoReplyMailboxes", "/api/mail/auto-replies", {
      success: Schema.Struct({
        ...ok,
        mailboxes: Schema.Array(AutoReplyMailbox),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.get("autoReply", autoReplyPath, {
      params: idParams,
      success: Schema.Struct({ ...ok, ...AutoReplyState.fields }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    // Its text goes out as the mailbox, so an app sets it only if it may send.
    HttpApiEndpoint.put("saveAutoReply", autoReplyPath, {
      params: idParams,
      payload: AutoReplyInput,
      success: Schema.Struct({ ...ok, ...AutoReplyState.fields }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE, MAIL_SEND_SCOPE] }),
    // The banner in Mail turns it off without sending the messages back.
    HttpApiEndpoint.patch("turnOffAutoReply", autoReplyPath, {
      params: idParams,
      payload: Schema.Struct({ enabled: Schema.Literal(false) }),
      success: Schema.Struct({ ...ok, ...AutoReplyState.fields }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] })
  )
  .middleware(MailGuard)
  .middleware(Authenticated)
  // Browser sessions only (a session cookie, never an OAuth token): 401
  // "Sign in is required" otherwise. MailGuard checks the session.
  .add(
    HttpApiEndpoint.get(
      "notificationPreferences",
      "/api/notifications/preferences",
      {
        success: Schema.Struct({
          ...ok,
          preferences: Schema.Array(NotificationPreference),
        }),
        error: ApiFailure,
      }
    ).middleware(MailGuard),
    HttpApiEndpoint.put(
      "setNotificationPreference",
      "/api/notifications/preferences/:mailboxId",
      {
        params: { mailboxId: Schema.String },
        payload: Schema.Struct({ enabled: Schema.Boolean }),
        success: Done,
        error: ApiFailure,
      }
    ).middleware(MailGuard)
  ) {}
