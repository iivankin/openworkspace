import { and, asc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";

import { avatarImage } from "../../shared/avatar";
import { avatarObjectKey } from "../auth/avatar";
import { createDb } from "../db/client";
import { users } from "../db/schema";
import {
  deleteStoredImage,
  newImageKey,
  sniffImageType,
  storeImage,
} from "../lib/stored-image";
import type { BackupSnapshot, ModuleBackup } from "../modules";
import { backupObject } from "./objects";
import { resolveBackedUpPeople } from "./people";

/**
 * Core's own lines of a snapshot, beside core.json: people's profile
 * photos, a line and an object each (`backups/<id>/core/photos/`).
 */
export const CORE_PART = "core";

const FOLDER = "photos";

/** Photos a batch reads and stores, about 3 subrequests each. */
const BATCH_PHOTOS = 80;

const photoLine = z.object({
  id: z.string().min(1).max(100),
  address: z.string().min(3).max(320),
  object: z.string(),
});

async function exportPhotos(env: Env, snapshot: BackupSnapshot) {
  const rows = await createDb(env.DB)
    .select({ id: users.id, address: users.email, avatarId: users.avatarId })
    .from(users)
    .where(
      and(
        isNotNull(users.avatarId),
        snapshot.cursor ? gt(users.id, snapshot.cursor) : undefined
      )
    )
    .orderBy(asc(users.id))
    .limit(BATCH_PHOTOS);

  const lines: z.infer<typeof photoLine>[] = [];

  for (const { id, address, avatarId } of rows) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one photo in memory at a time
    const image = await env.MEDIA.get(avatarObjectKey(id, avatarId ?? ""));

    // oxlint-disable-next-line eslint/no-await-in-loop -- see above
    const bytes = image && new Uint8Array(await image.arrayBuffer());
    const type = bytes && sniffImageType(bytes, avatarImage.types);

    if (!type) {
      snapshot.error(`${address}: profile photo is missing`);
      continue;
    }

    lines.push({
      id,
      address,
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      object: await snapshot.putObject(await backupObject(bytes), {
        extension: type.slice("image/".length),
        contentType: type,
      }),
    });
  }

  snapshot.writeLines(FOLDER, lines);

  return rows.length === BATCH_PHOTOS ? (rows.at(-1)?.id ?? null) : null;
}

export const photosBackup: ModuleBackup = {
  export: exportPhotos,
  restoreScopes: () => ["admin.people"],
  /** Gives a person their photo back, unless they have one. */
  async restore({ env }, { line, object }) {
    const parsed = photoLine.safeParse(line);

    if (!parsed.success || !object || object.size > avatarImage.maxBytes) {
      return { status: "skipped", reason: "not a profile photo" };
    }

    const db = createDb(env.DB);
    const person = parsed.data;
    const userId = (await resolveBackedUpPeople(db, [person])).get(person);

    if (!userId) {
      return { status: "skipped", reason: `${person.address} is not here` };
    }

    const bytes = await new Response(object.body).arrayBuffer();
    const type = sniffImageType(new Uint8Array(bytes), avatarImage.types);

    if (!type) return { status: "skipped", reason: "not a profile photo" };
    const avatarId = newImageKey();
    const key = avatarObjectKey(userId, avatarId);
    await storeImage(env, key, bytes, type);

    const [updated] = await db
      .update(users)
      .set({ avatarId, updatedAt: new Date() })
      .where(and(eq(users.id, userId), isNull(users.avatarId)))
      .returning({ id: users.id });

    if (updated) return { status: "restored" };
    await deleteStoredImage(env, key);

    return { status: "exists" };
  },
};
