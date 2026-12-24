import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chooseBackup, cloudBackups } from "../../import/backup-cloud.ts";

/** Cloudflare's R2 API over `buckets`, two keys a page, as the restore reads it. */
function fakeR2(buckets: Record<string, Record<string, string>>) {
  const asked: string[] = [];
  let busy = 0;

  const cloud = cloudBackups(
    {
      status: "ok",
      source: "environment",
      profile: "default",
      method: "environment",
      accountId: "acc",
      auth: { type: "token", token: "token" },
    },
    (input) => {
      const url = new URL(String(input));
      asked.push(url.pathname);

      if (busy > 0) {
        busy -= 1;

        return Promise.resolve(
          new Response("", { status: 429, headers: { "retry-after": "0.01" } })
        );
      }

      const [, bucket, key] =
        /\/r2\/buckets(?:\/([^/]+)\/objects(?:\/(.+))?)?$/u.exec(
          url.pathname
        ) ?? [];

      if (!bucket) {
        return Promise.resolve(
          Response.json({
            result: {
              buckets: Object.keys(buckets).map((name) => ({ name })),
            },
          })
        );
      }

      const objects = buckets[bucket] ?? {};

      if (key) {
        const body = objects[decodeURIComponent(key)];

        return Promise.resolve(
          body === undefined
            ? new Response("", { status: 404 })
            : new Response(body)
        );
      }

      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = Object.keys(objects).filter((k) => k.startsWith(prefix));

      const names = url.searchParams.get("delimiter")
        ? [
            ...new Set(
              keys.map(
                (k) => `${prefix}${k.slice(prefix.length).split("/")[0]}/`
              )
            ),
          ]
        : keys;

      const from = Number(url.searchParams.get("cursor") ?? 0);
      const page = names.slice(from, from + 2);

      return Promise.resolve(
        Response.json({
          result: url.searchParams.get("delimiter")
            ? []
            : page.map((k) => ({ key: k })),
          result_info: {
            delimited: url.searchParams.get("delimiter") ? page : [],
            is_truncated: from + 2 < names.length,
            cursor: String(from + 2),
          },
        })
      );
    }
  );

  return {
    cloud,
    asked,
    /** The next `times` requests are over Cloudflare's limit. */
    limit: (times: number) => {
      busy = times;
    },
  };
}

const object = `${"a".repeat(64)}.eml`;

const snapshot = (
  id: string,
  name: string | null,
  errors: string[] | null = []
) => ({
  [`backups/${id}/core.json`]: JSON.stringify({
    people: [{ email: "ada@acme.example", role: "admin" }],
    branding: { name },
  }),
  [`backups/${id}/email/ada@acme.example/000001.jsonl`]: `{"object":"${object}"}\n`,
  ...(errors && {
    [`backups/${id}/complete.json`]: JSON.stringify({ items: 1, errors }),
  }),
});

const OLD = "2026-03-09T041700.000Z";
const NEW = "2026-03-10T041700.000Z";
const UNFINISHED = "2026-03-11T041700.000Z";
const PARTIAL = "2026-03-12T041700.000Z";

const acme = {
  ...snapshot(OLD, "Acme"),
  ...snapshot(NEW, "Acme"),
  ...snapshot(UNFINISHED, "Acme", null),
  ...snapshot(PARTIAL, "Acme", ["a file is missing"]),
  [`backups/objects/${object}`]: "From: ada",
};

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});

test("without a person, takes the newest whole snapshot, and names the choices when there are several", async () => {
  const one = fakeR2({ "ws-backups-prod-x": acme, "ws-media-prod-x": {} });
  expect(await chooseBackup(one.cloud, {}, null)).toEqual({
    bucket: "ws-backups-prod-x",
    id: NEW,
  });
  expect(await chooseBackup(one.cloud, { snapshot: PARTIAL }, null)).toEqual({
    bucket: "ws-backups-prod-x",
    id: PARTIAL,
  });
  expect(chooseBackup(one.cloud, { snapshot: "nope" }, null)).rejects.toThrow(
    "No snapshot nope"
  );

  const two = fakeR2({
    "ws-backups-prod-x": acme,
    "other-backups-prod-y": snapshot(OLD, null),
  });

  expect(chooseBackup(two.cloud, {}, null)).rejects.toThrow(
    "ws-backups-prod-x  (Acme)\n  other-backups-prod-y  (acme.example)"
  );
  expect(chooseBackup(fakeR2({}).cloud, {}, null)).rejects.toThrow(
    "No backups in this Cloudflare account"
  );
});

test("a copy waits out Cloudflare's limit, and a second run copies only what's missing", async () => {
  const { cloud, asked, limit } = fakeR2({ "ws-backups-prod-x": acme });
  const directory = mkdtempSync(join(tmpdir(), "ow-copy-"));
  folders.push(directory);
  const copy = () => cloud.copy("ws-backups-prod-x", NEW, directory, () => {});

  limit(1);
  const folder = await copy();

  expect(folder).toBe(join(directory, "backups", NEW));
  expect(
    readFileSync(join(directory, "backups", "objects", object), "utf-8")
  ).toBe("From: ada");

  rmSync(join(folder, "core.json"));
  asked.length = 0;
  await copy();
  expect(asked.filter((path) => /\/objects\/./u.test(path))).toEqual([
    `/client/v4/accounts/acc/r2/buckets/ws-backups-prod-x/objects/backups/${NEW}/core.json`,
  ]);
});
