import { apiError, createDb, oauthScope } from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { apiFailure } from "@open-workspace/core/shared/api";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";

import type { AutoReplyInput } from "../../shared/api/groups/mail-settings";
import { MAIL_READ_SCOPE } from "../../shared/permissions";
import { mailboxAddressSql } from "../db/mailboxes";
import { mailboxes } from "../db/schema";
import { mailboxStub } from "../mailbox";
import type { AutoReplyMessage, AutoReplySettings } from "../mailbox/schema";
import {
  autoReplyContentError,
  autoReplyImagePrefix,
  autoReplyStatus,
} from "./auto-reply";
import { mayConfigureAddress } from "./capabilities";
import { deleteRichImages, storeRichImages } from "./rich-content";
import { UploadValidationError } from "./uploads";

/**
 * Who may see and change an address's auto-reply: its owner for their own
 * mailbox (Settings), people who manage people for anyone's (People), and
 * people who manage teams for a team inbox (Teams). Only addresses with a
 * mailbox of their own have one: mail to an alias is answered by its
 * target's, and a mailing list's goes straight to its members.
 */
async function autoReplyAccess(c: Context<AppEnv>, mailboxId: string) {
  const [mailbox] = await createDb(c.env.DB)
    .select({ ownerUserId: mailboxes.ownerUserId })
    .from(mailboxes)
    .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.delivery, "inbox")))
    .limit(1);

  if (!mailbox) return "not found";

  return (await mayConfigureAddress(c, mailbox)) ? "allowed" : "forbidden";
}

function refusal(access: "not found" | "forbidden") {
  return access === "not found"
    ? apiFailure("NOT_FOUND", "Mailbox not found")
    : apiFailure("FORBIDDEN", "You can't change this mailbox's auto-reply");
}

function messageView({ text: _text, ...message }: AutoReplyMessage) {
  return message;
}

function autoReplyView(mailboxId: string, settings: AutoReplySettings | null) {
  return {
    ok: true as const,
    /** Saved images are shown from `/auto-reply/images/:contentId` of this mailbox. */
    ownerId: mailboxId,
    status: autoReplyStatus(settings, new Date()),
    settings: settings && {
      enabled: settings.enabled,
      startsAt: settings.startsAt,
      endsAt: settings.endsAt,
      replyIntervalDays: settings.replyIntervalDays,
      inside: messageView(settings.inside),
      outside: {
        ...messageView(settings.outside),
        audience: settings.outside.audience,
      },
      updatedAt: settings.updatedAt,
    },
  };
}

/** Settings → Auto-reply: the signed-in person's own mailboxes. */
export async function ownAutoReplyMailboxes(c: Context<AppEnv>) {
  const rows = await createDb(c.env.DB)
    .select({
      id: mailboxes.id,
      address: mailboxAddressSql,
      displayName: mailboxes.displayName,
    })
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.ownerUserId, c.get("user").id),
        eq(mailboxes.delivery, "inbox")
      )
    )
    .orderBy(desc(mailboxes.isPrimary), mailboxes.displayName);

  return { ok: true as const, mailboxes: rows };
}

/** A mailbox's auto-reply, for whoever may change it. */
export async function readAutoReply(c: Context<AppEnv>, mailboxId: string) {
  const access = await autoReplyAccess(c, mailboxId);

  if (access !== "allowed") return refusal(access);

  return autoReplyView(
    mailboxId,
    await mailboxStub(c.env, mailboxId).getAutoReply()
  );
}

/**
 * Saves a mailbox's auto-reply. Messages are rich content (rich-content.ts)
 * whose images live under the mailbox's own objects, so they go when it does.
 */
export async function saveAutoReply(
  c: Context<AppEnv>,
  mailboxId: string,
  input: AutoReplyInput
) {
  const access = await autoReplyAccess(c, mailboxId);

  if (access !== "allowed") return refusal(access);

  const stub = mailboxStub(c.env, mailboxId);
  const previous = await stub.getAutoReply();

  const contentError = autoReplyContentError(
    input.enabled ?? previous?.enabled ?? false,
    input
  );

  if (contentError) return apiFailure("BAD_REQUEST", contentError);
  const prefix = autoReplyImagePrefix(mailboxId);

  // One folder for both messages, so an image can move between them.
  const previousImages = previous
    ? [...previous.inside.images, ...previous.outside.images]
    : [];

  let images;

  try {
    images = await Promise.all(
      [input.inside, input.outside].map((content) =>
        storeRichImages({
          env: c.env,
          userId: c.get("user").id,
          prefix,
          previous: previousImages,
          content,
        })
      )
    );
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return apiFailure("BAD_REQUEST", error.message);
    }

    throw error;
  }

  const [insideImages = [], outsideImages = []] = images;

  const message = (
    content: AutoReplyInput["inside"],
    stored: typeof insideImages
  ) => ({
    enabled: content.enabled,
    // An empty subject is "Auto: <original subject>".
    subject: content.subject || null,
    html: content.html,
    text: content.text,
    images: stored,
  });

  const date = (value: string | null) => (value ? new Date(value) : null);

  const saved = await stub.setAutoReply(
    {
      enabled: input.enabled,
      startsAt: date(input.startsAt),
      endsAt: date(input.endsAt),
      replyIntervalDays: input.replyIntervalDays,
      inside: message(input.inside, insideImages),
      outside: {
        ...message(input.outside, outsideImages),
        audience: input.outside.audience,
      },
    },
    c.get("user").id
  );

  if ("error" in saved) return apiFailure("BAD_REQUEST", saved.error);

  await deleteRichImages(
    c.env.MAIL_STORAGE,
    prefix,
    new Set([...insideImages, ...outsideImages].map((image) => image.contentId))
  );

  return autoReplyView(mailboxId, saved);
}

/** The banner in Mail turns it off without sending the messages back. */
export async function turnOffAutoReply(c: Context<AppEnv>, mailboxId: string) {
  const access = await autoReplyAccess(c, mailboxId);

  if (access !== "allowed") return refusal(access);

  return autoReplyView(
    mailboxId,
    await mailboxStub(c.env, mailboxId).turnOffAutoReply(c.get("user").id)
  );
}

/**
 * Auto-reply images (the JSON endpoints are on the HttpApi, api/handlers).
 * Mounted under /mail.
 */
export const autoReplyRoutes = new Hono<AppEnv>().get(
  "/mailboxes/:id/auto-reply/images/:contentId",
  oauthScope(MAIL_READ_SCOPE),
  async (c) => {
    const { id: mailboxId, contentId } = c.req.param();
    const access = await autoReplyAccess(c, mailboxId);

    const object =
      access === "allowed"
        ? await c.env.MAIL_STORAGE.get(
            `${autoReplyImagePrefix(mailboxId)}${contentId}`
          )
        : null;

    if (!object) return apiError(c, 404, "NOT_FOUND", "Image not found");

    return new Response(object.body, {
      headers: {
        "content-type":
          object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }
);
