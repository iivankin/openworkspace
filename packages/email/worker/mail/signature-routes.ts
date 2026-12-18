import {
  apiError,
  can,
  createDb,
  oauthScope,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { apiFailure } from "@open-workspace/core/shared/api";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";

import type { SignatureInput } from "../../shared/api/groups/mail-settings";
import { MAIL_READ_SCOPE } from "../../shared/permissions";
import { mailboxes, signatures } from "../db/schema";
import { accessibleMailbox } from "./access";
import {
  deleteRichImages,
  isEmptyRichContent,
  storeRichImages,
} from "./rich-content";
import {
  loadSignature,
  ownerColumn,
  ownerId,
  signatureImagePrefix,
} from "./signatures";
import type { Signature, SignatureOwner } from "./signatures";
import { UploadValidationError } from "./uploads";

export function signatureView(
  owner: SignatureOwner,
  signature: Signature | null
) {
  return {
    ok: true as const,
    signature: signature && {
      ownerId: ownerId(owner),
      html: signature.html,
      images: signature.images,
      useOnNew: signature.useOnNew,
      useOnReply: signature.useOnReply,
    },
  };
}

/**
 * Saves the HTML as given (the editor's own output; recipients sanitize mail
 * on display), with its images stored under the owner's signature prefix
 * (rich-content.ts). Images no longer in the signature are deleted.
 */
async function saveSignature(
  c: Context<AppEnv>,
  owner: SignatureOwner,
  input: SignatureInput
) {
  const prefix = signatureImagePrefix(ownerId(owner));
  const db = createDb(c.env.DB);

  if (isEmptyRichContent(input)) {
    await db.delete(signatures).where(ownerColumn(owner));
    await deleteRichImages(c.env.MAIL_STORAGE, prefix);

    return null;
  }

  const images = await storeRichImages({
    env: c.env,
    userId: c.get("user").id,
    prefix,
    previous: (await loadSignature(c.env, owner))?.images ?? [],
    content: input,
  });

  const signature = {
    html: input.html,
    text: input.text,
    images,
    useOnNew: input.useOnNew,
    useOnReply: input.useOnReply,
  };

  const values = { ...signature, updatedAt: new Date() };

  await db
    .insert(signatures)
    .values({ ...owner, ...values })
    .onConflictDoUpdate({
      target: "userId" in owner ? signatures.userId : signatures.mailboxId,
      set: values,
    });

  await deleteRichImages(
    c.env.MAIL_STORAGE,
    prefix,
    new Set(images.map((image) => image.contentId))
  );

  return signature;
}

/** Saves the signature and answers with it, or BAD_REQUEST for an image that can't be used. */
export async function saveSignatureView(
  c: Context<AppEnv>,
  owner: SignatureOwner,
  input: SignatureInput
) {
  try {
    return signatureView(owner, await saveSignature(c, owner, input));
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return apiFailure("BAD_REQUEST", error.message);
    }

    throw error;
  }
}

/** The team address's signature owner, or NOT_FOUND when it isn't a team address. */
export async function teamSignatureOwner(env: Env, mailboxId: string) {
  return (await isTeamAddress(env, mailboxId))
    ? { mailboxId }
    : apiFailure("NOT_FOUND", "Team address not found");
}

async function isTeamAddress(env: Env, mailboxId: string) {
  const [row] = await createDb(env.DB)
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(and(eq(mailboxes.id, mailboxId), isNull(mailboxes.ownerUserId)))
    .limit(1);

  return Boolean(row);
}

/**
 * Signature images (the JSON endpoints are on the HttpApi, api/handlers):
 * the person's own, a mailbox's they can read, and team addresses' for
 * people who manage teams. Mounted under /mail.
 */
export const signatureRoutes = new Hono<AppEnv>().get(
  "/signature-images/:ownerId/:contentId",
  oauthScope(MAIL_READ_SCOPE),
  async (c) => {
    const { ownerId: owner, contentId } = c.req.param();

    // The person's own, a mailbox they can read (a team's), or any team
    // address's for people who edit them.
    const allowed =
      owner === c.get("user").id ||
      Boolean(await accessibleMailbox(c, owner, "read")) ||
      (can(c, "manage_teams") && (await isTeamAddress(c.env, owner)));

    const object = allowed
      ? await c.env.MAIL_STORAGE.get(
          `${signatureImagePrefix(owner)}${contentId}`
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
