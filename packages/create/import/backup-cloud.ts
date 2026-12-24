import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import type { CredentialsReply } from "../setup/alchemy-protocol.ts";
import { authHeaders, CLOUDFLARE_API } from "../setup/cloudflare-api.ts";
import type { Choice } from "../setup/ui.ts";
import { UsageError } from "./cli.ts";
import { forEachConcurrent } from "./concurrency.ts";
import type { Fetch } from "./oauth.ts";

/**
 * Backups where the deploy keeps them: finds the backup buckets in the
 * Cloudflare account the project deploys to, and copies one snapshot to
 * this computer, in the layout of the bucket.
 */

/** Files copied at a time. */
const COPIES = 8;

const MAX_TRIES = 8;

const bucketsPage = z.object({
  result: z.object({ buckets: z.array(z.object({ name: z.string() })) }),
  result_info: z.object({ cursor: z.string().optional() }).nullish(),
});

const objectsPage = z.object({
  result: z.array(z.object({ key: z.string() })).nullable(),
  result_info: z
    .object({
      cursor: z.string().optional(),
      is_truncated: z.union([z.boolean(), z.string()]).optional(),
      delimited: z.array(z.string()).nullish(),
    })
    .nullish(),
});

const snapshotId = /^backups\/(\d{4}-\d{2}-\d{2}T\d{6}\.\d{3}Z)\/$/u;

/** Which workspace a bucket's snapshots are of, from core.json. */
const workspaceIdentity = z.object({
  people: z.array(z.object({ email: z.string(), role: z.string() })),
  branding: z.object({ name: z.string().nullable() }),
});

const manifest = z.object({
  items: z.number(),
  errors: z.array(z.string()),
});

export type CloudBackups = ReturnType<typeof cloudBackups>;

/** The account's R2, through the Cloudflare API with the deploy's own login. */
export function cloudBackups(
  login: Extract<CredentialsReply, { status: "ok" }>,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
  base = CLOUDFLARE_API
) {
  const root = `${base}/accounts/${encodeURIComponent(login.accountId)}/r2/buckets`;

  /** A GET, or null when there's no such thing. Waits out Cloudflare's limit of 1,200 requests in five minutes. */
  async function get(path: string) {
    for (let tried = 1; ; tried += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a retry waits for the attempt before it
      const response = await fetchImpl(`${root}${path}`, {
        headers: authHeaders(login.auth),
      });

      if (response.ok) return response;
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await response.body?.cancel();

      if (response.status === 404) return null;

      const passing = response.status === 429 || response.status >= 500;

      if (!passing || tried === MAX_TRIES) {
        throw new Error(
          response.status === 401 || response.status === 403
            ? "This Cloudflare login can't read R2. Sign in again with: bun alchemy profile edit --reconfigure Cloudflare"
            : `Cloudflare answered HTTP ${response.status} for R2`
        );
      }

      const wait = Number(response.headers.get("retry-after")) || 2 ** tried;
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await Bun.sleep(Math.min(wait, 300) * 1000);
    }
  }

  async function page<T>(path: string, schema: z.ZodType<T>) {
    const response = await get(path);

    return response ? schema.parse(await response.json()) : null;
  }

  const objectPath = (bucket: string, key: string) =>
    `/${encodeURIComponent(bucket)}/objects/${key.split("/").map(encodeURIComponent).join("/")}`;

  /** Every key under `prefix`; with `folders`, only the names of the folders in it. */
  async function list(bucket: string, prefix: string, folders = false) {
    const names: string[] = [];
    let cursor: string | undefined;

    do {
      const query = new URLSearchParams({ prefix, per_page: "1000" });

      if (folders) query.set("delimiter", "/");

      if (cursor) query.set("cursor", cursor);

      // oxlint-disable-next-line eslint/no-await-in-loop -- each page names the next
      const found = await page(
        `/${encodeURIComponent(bucket)}/objects?${query}`,
        objectsPage
      );

      names.push(
        ...(folders
          ? (found?.result_info?.delimited ?? [])
          : (found?.result ?? []).map((object) => object.key))
      );
      cursor =
        String(found?.result_info?.is_truncated) === "true"
          ? found?.result_info?.cursor
          : undefined;
    } while (cursor);

    return names;
  }

  async function json<T>(bucket: string, key: string, schema: z.ZodType<T>) {
    const response = await get(objectPath(bucket, key));

    return response ? schema.parse(await response.json()) : null;
  }

  const snapshotsOf = async (name: string) => ({
    name,
    snapshots: (await list(name, "backups/", true))
      .flatMap((folder) => snapshotId.exec(folder)?.[1] ?? [])
      .toSorted()
      .toReversed(),
  });

  return {
    /** The buckets that hold snapshots, each with their ids, newest first. */
    async buckets() {
      const names: string[] = [];
      let cursor: string | undefined;

      do {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each page names the next
        const found = await page(
          `?per_page=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          bucketsPage
        );

        names.push(...(found?.result.buckets ?? []).map(({ name }) => name));
        cursor = found?.result_info?.cursor || undefined;
      } while (cursor);

      const buckets = await Promise.all(
        // As the deploy names it: <stack>-backups-<stage>-<suffix>.
        names.flatMap((name) =>
          name.includes("backup") ? [snapshotsOf(name)] : []
        )
      );

      return buckets.filter((bucket) => bucket.snapshots.length > 0);
    },

    /** The workspace a snapshot is of: its name, or its administrator's domain. */
    async workspaceName(bucket: string, id: string) {
      const core = await json(
        bucket,
        `backups/${id}/core.json`,
        workspaceIdentity
      );

      const admin = core?.people.find((person) => person.role === "admin");

      return core?.branding.name ?? admin?.email.split("@")[1] ?? bucket;
    },

    /** What a snapshot says it holds; null while it's unfinished. */
    manifest: (bucket: string, id: string) =>
      json(bucket, `backups/${id}/complete.json`, manifest),

    /**
     * Copies a snapshot into `directory` and returns its folder. What an
     * earlier run copied stays: a file gets its name only once it's whole.
     */
    async copy(
      bucket: string,
      id: string,
      directory: string,
      onProgress: (copied: number, total: number) => void
    ) {
      const copy = async (key: string) => {
        const path = join(directory, key);

        if (existsSync(path)) return;
        const response = await get(objectPath(bucket, key));

        // The restore reports what a missing object leaves out.
        if (!response) return;
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        await Bun.write(`${path}.part`, response);
        renameSync(`${path}.part`, path);
      };

      const files = await list(bucket, `backups/${id}/`);
      await forEachConcurrent(files, COPIES, copy);

      const objects = new Set<string>();

      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        // oxlint-disable-next-line eslint/no-await-in-loop -- one file in memory at a time
        const text = await Bun.file(join(directory, file)).text();

        for (const match of text.matchAll(
          /"object":"([0-9a-f]{64}\.[a-z0-9]+)"/gu
        )) {
          objects.add(`backups/objects/${match[1]}`);
        }
      }

      let copied = 0;
      onProgress(0, objects.size);
      await forEachConcurrent(objects, COPIES, async (key) => {
        await copy(key);
        copied += 1;
        onProgress(copied, objects.size);
      });

      return join(directory, "backups", id);
    },
  };
}

export type BackupChoice = { bucket: string; id: string };

type Select = (prompt: {
  message: string;
  options: Choice<string>[];
}) => Promise<string>;

/** 2026-03-10T041700.000Z as the person's own date and time. */
function takenAt(id: string) {
  const time = `${id.slice(0, 13)}:${id.slice(13, 15)}:${id.slice(15)}`;

  return new Date(time).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * The bucket and snapshot to restore: `wanted`, else the only bucket and
 * its newest finished snapshot, else what the person picks. Without a
 * person (`select` null), several buckets need --bucket.
 */
export async function chooseBackup(
  cloud: CloudBackups,
  wanted: { bucket?: string; snapshot?: string },
  select: Select | null
) {
  const found = await cloud.buckets();

  const buckets = wanted.bucket
    ? found.filter((bucket) => bucket.name === wanted.bucket)
    : found;

  const [only] = buckets;

  if (!only) {
    throw new UsageError(
      wanted.bucket
        ? `No backups in a bucket named ${wanted.bucket}. This Cloudflare account has: ${found.map((bucket) => bucket.name).join(", ") || "none"}`
        : "No backups in this Cloudflare account. If yours are elsewhere, copy them here and name the snapshot's folder."
    );
  }

  let bucket = only;

  if (buckets.length > 1) {
    const options = await Promise.all(
      buckets.map(async ({ name, snapshots }) => ({
        value: name,
        label: await cloud.workspaceName(name, snapshots[0] ?? ""),
        hint: `${name}, ${snapshots.length} snapshots`,
      }))
    );

    if (!select) {
      throw new UsageError(
        `Several workspaces have backups here. Pass --bucket with one of:\n${options.map(({ label, value }) => `  ${value}  (${label})`).join("\n")}`
      );
    }

    const chosen = await select({ message: "Which workspace?", options });
    bucket = buckets.find(({ name }) => name === chosen) ?? only;
  }

  if (wanted.snapshot) {
    if (!bucket.snapshots.includes(wanted.snapshot)) {
      throw new UsageError(
        `No snapshot ${wanted.snapshot}. There are: ${bucket.snapshots.join(", ")}`
      );
    }

    return { bucket: bucket.name, id: wanted.snapshot } satisfies BackupChoice;
  }

  const finished = (
    await Promise.all(
      bucket.snapshots.map(async (id) => ({
        id,
        manifest: await cloud.manifest(bucket.name, id),
      }))
    )
  ).flatMap(({ id, manifest: holds }) => (holds ? [{ id, ...holds }] : []));

  const newest =
    finished.find((snapshot) => snapshot.errors.length === 0) ?? finished[0];

  if (!newest) {
    throw new UsageError(
      `No finished snapshot in ${bucket.name}. Name an unfinished one with --snapshot and --partial: ${bucket.snapshots.join(", ")}`
    );
  }

  const id =
    select && finished.length > 1
      ? await select({
          message: "Which snapshot?",
          options: finished.map((snapshot) => ({
            value: snapshot.id,
            label: takenAt(snapshot.id),
            hint: snapshot.errors.length
              ? `${snapshot.items} records, some data missing`
              : `${snapshot.items} records`,
          })),
        })
      : newest.id;

  return { bucket: bucket.name, id } satisfies BackupChoice;
}

/** The folder copies are kept in, for this user only and left alone by git: they hold everyone's mail. */
export function copiesFolder(stateDir: string, bucket: string) {
  const directory = join(stateDir, "backups", bucket);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(stateDir, ".gitignore"), "*\n");

  return directory;
}
