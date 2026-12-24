import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { z } from "zod";

import { coreBackupSchema } from "#backup-schema";

import { projectAlchemy } from "../setup/alchemy.ts";
import { clackUi } from "../setup/ui.ts";
import { parseCliArgs } from "./args.ts";
import { chooseBackup, cloudBackups, copiesFolder } from "./backup-cloud.ts";
import {
  backupItems,
  inspectSnapshot,
  restoreBody,
  sha256,
} from "./backup-snapshot.ts";
import type { BackupLine } from "./backup-snapshot.ts";
import {
  commonOptions,
  concurrency,
  connect,
  progressPrinter,
  reportedRun,
  UsageError,
} from "./cli.ts";
import type { CliDeps } from "./cli.ts";
import { ResumeState, runResumable } from "./uploader.ts";
import type { Workspace } from "./workspace.ts";

export { backupItems } from "./backup-snapshot.ts";

export type { BackupItem } from "./backup-snapshot.ts";

/**
 * `import backup`: a snapshot of the workspace's scheduled backups, copied
 * from its bucket (backup-cloud.ts) or already in a folder (`backups/<id>/`
 * next to `backups/objects/`).
 * core.json goes back first (people, teams, addresses, SSO apps, webhooks,
 * branding), then each module's lines, each with the object it names
 * (`@open-workspace/core`, worker/backups/). What exists is left alone.
 */

/**
 * What a full restore needs, from an administrator: the workspace restores
 * each part only as far as the token reaches, as its admin API would
 * (people and their addresses, teams and theirs, webhooks, single sign-on
 * apps; roles and apps also need admin.access), and mail as far as its
 * own routes would let it be written (messages and settings into any
 * mailbox with admin.import_mail, settings with mail.organize, drafts with
 * mail.send, the workspace's blocked senders with admin.blocked_senders),
 * and the calendar with calendar.write. A module's scopes are asked for
 * only if the workspace has it.
 */
const CORE_BACKUP_SCOPES = [
  "admin.workspace",
  "admin.people",
  "admin.teams",
  "admin.webhooks",
  "admin.apps",
  "admin.access",
  "offline_access",
];

const EMAIL_BACKUP_SCOPES = [
  "admin.import_mail",
  "admin.blocked_senders",
  "mail.organize",
  "mail.send",
];

const CALENDAR_BACKUP_SCOPES = ["calendar.write"];

const MODULE_BACKUP_SCOPES = [
  ...EMAIL_BACKUP_SCOPES,
  ...CALENDAR_BACKUP_SCOPES,
];

export const BACKUP_SCOPES = [...CORE_BACKUP_SCOPES, ...MODULE_BACKUP_SCOPES];

const restoreAnswer = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["restored", "exists"]) }),
  z.object({ status: z.literal("skipped"), reason: z.string() }),
]);

/** Sends one line to its module, as `runResumable` sends each. */
async function restoreLine(workspace: Workspace, line: BackupLine) {
  const path = `/api/admin/backups/restore/${encodeURIComponent(line.module)}?folder=${encodeURIComponent(line.folder)}`;

  for (const part of line.parts) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a line's parts go before it, in order
    const answer = await workspace.json(path, restoreAnswer, {
      method: "POST",
      raw: restoreBody(
        JSON.stringify({ kind: "backup-part", object: basename(part) }),
        part
      ),
    });

    if (answer.status === "skipped") {
      return { skipped: answer.reason };
    }
  }

  const answer = await workspace.json(path, restoreAnswer, {
    method: "POST",
    raw: line.body,
  });

  // A line the workspace skipped (its address is missing, say) is not
  // done: it is sent again once that changes.
  return answer.status === "skipped"
    ? { skipped: answer.reason }
    : { done: answer.status };
}

const coreAnswer = z.object({
  restored: z.record(z.string(), z.union([z.number(), z.boolean()])),
  /** What the workspace left out, and why. */
  skipped: z.array(z.string()),
  clientsNeedingSecret: z.array(z.string()),
});

const HELP = `bunx @open-workspace/create import backup [<backups/<id> folder>]

  Restores a snapshot of a workspace's backups into a workspace: people
  (invited again), teams, addresses, SSO apps, webhooks and branding that are
  missing, then each module's data, such as mail each address is missing.
  Nothing that's there is changed or removed.

  Run it in the workspace's project folder: it finds the backups in the
  Cloudflare account the project deploys to, and asks which to restore. For a
  copy kept elsewhere, name the snapshot's folder, the one with core.json.

  --bucket <name>    the backup bucket, when the account has several
  --snapshot <id>    the snapshot (default: asks, or the newest finished one)
  --partial          restore available data from an incomplete or damaged snapshot
  --workspace, --concurrency, --state-dir, --dry-run as for mbox`;

const DEFAULT_STATE_DIR = ".openworkspace-import";

function counted(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** What core.json holds, or why it can't be restored. */
function readCore(snapshot: string) {
  const raw: unknown = JSON.parse(
    readFileSync(join(snapshot, "core.json"), "utf-8")
  );

  const core = coreBackupSchema.safeParse(raw);

  if (core.success) return core.data;

  if (core.error.issues.some((issue) => issue.path[0] === "version")) {
    throw new UsageError(
      "Unsupported snapshot format. Restore this snapshot with its matching OpenWorkspace release."
    );
  }

  throw new UsageError(`Invalid core.json: ${z.prettifyError(core.error)}`);
}

/** What's left for people to do after a restore: nobody else can. */
function whatsLeft(input: {
  origin: string;
  people: number;
  clientsNeedingSecret: string[];
  webhooks: number;
  copy: string | null;
}) {
  const { origin, people, clientsNeedingSecret, webhooks, copy } = input;

  return [
    ...(people
      ? [
          `Send ${people === 1 ? "the person" : `the ${people} people`} restored a new invitation link: ${origin}/admin/people. Passkeys can't be backed up.`,
        ]
      : []),
    ...clientsNeedingSecret.map(
      (name) =>
        `${name}: rotate the client secret, put it in the app, then turn sign-in on: ${origin}/admin/apps`
    ),
    ...(webhooks
      ? [
          `Webhooks are off. Rotate each secret, then turn it on: ${origin}/admin/webhooks`,
        ]
      : []),
    ...(copy
      ? [
          `The copy in ${copy} holds everyone's mail. Delete it once you've checked the workspace.`,
        ]
      : []),
  ];
}

export async function backupCommand(args: string[], deps: CliDeps) {
  const { values, positionals } = parseCliArgs({
    args,
    allowPositionals: true,
    options: {
      ...commonOptions,
      partial: { type: "boolean" },
      bucket: { type: "string" },
      snapshot: { type: "string" },
    },
  });

  if (values.help) {
    console.log(HELP);

    return 0;
  }

  const log = deps.log ?? ((message: string) => console.error(message));
  const stateDir = values["state-dir"] ?? DEFAULT_STATE_DIR;

  const signIn = () =>
    connect(values, CORE_BACKUP_SCOPES, deps, {
      optionalScopes: MODULE_BACKUP_SCOPES,
      needsAll: true,
    });

  let [snapshot] = positionals;
  let workspace: Workspace | null = null;
  let copy: string | null = null;

  if (!snapshot) {
    const person = process.stdin.isTTY && process.stdout.isTTY ? clackUi : null;
    const cloud = cloudBackups(await cloudflareLogin(), deps.fetch);
    const choice = await chooseBackup(cloud, values, person?.select ?? null);

    // Every question comes before the copy, which may take a while.
    if (!values["dry-run"]) {
      if (person && !values.workspace && !process.env.OPENWORKSPACE_URL) {
        values.workspace = await person.text({
          message: "Restore into which workspace?",
          placeholder: "https://workspace.example.com",
          validate: (url) =>
            URL.canParse(url) ? undefined : "Its address, with https://",
        });
      }

      workspace = await signIn();
    }

    copy = copiesFolder(stateDir, choice.bucket);
    log(`Copying snapshot ${choice.id} from ${choice.bucket} to ${copy}`);
    snapshot = await cloud.copy(
      choice.bucket,
      choice.id,
      copy,
      copyProgress(progressPrinter(deps), log)
    );
  }

  if (!existsSync(join(snapshot, "core.json"))) {
    throw new UsageError("Name a snapshot folder, the one with core.json");
  }

  const core = readCore(snapshot);

  // complete.json is written last: without it the snapshot was still being
  // written (or failed) when it was copied, and may lack part of the data.
  const manifestPath = join(snapshot, "complete.json");

  const manifest = existsSync(manifestPath)
    ? z
        .object({
          id: z.string().min(1),
          items: z.number().int().nonnegative(),
          errors: z.array(z.string()),
        })
        .parse(JSON.parse(readFileSync(manifestPath, "utf-8")))
    : null;

  const problem = manifest
    ? manifest.errors.length > 0
      ? `This snapshot recorded ${manifest.errors.length} backup error(s)`
      : null
    : "This snapshot is incomplete (no complete.json)";

  if (problem) {
    for (const reason of manifest?.errors ?? []) log(reason);

    if (!values.partial) {
      throw new UsageError(
        `${problem}: pick an earlier snapshot, or pass --partial to restore what it has`
      );
    }

    log(`${problem}. Restoring available data only.`);
  }

  const inspection = inspectSnapshot(snapshot, manifest?.items, log);

  log(
    `The snapshot holds ${[
      counted(core.people.length, "person", "people"),
      counted(core.teams.length, "team"),
      counted(core.ssoApps.oidc.length + core.ssoApps.saml.length, "app"),
      counted(core.webhooks.length, "webhook"),
    ].join(
      ", "
    )} and ${counted(inspection.total, "record")} of ${[...inspection.modules].join(" and ")}.`
  );

  if (values["dry-run"]) {
    for (const [key, count] of inspection.counts) log(`${key}: ${count} lines`);
  }

  if (inspection.incomplete && !values.partial) {
    throw new UsageError(
      "Copy the missing or damaged records again, or use --partial to restore available records."
    );
  }

  if (values["dry-run"]) return inspection.incomplete ? 1 : 0;

  const snapshotKey = manifest?.id ?? `partial:${snapshot}`;
  workspace ??= await signIn();

  const { restored, skipped, clientsNeedingSecret } = await workspace.json(
    "/api/admin/backups/restore",
    coreAnswer,
    {
      method: "POST",
      body: core,
    }
  );

  log(
    `Workspace: ${Object.entries(restored)
      .map(([kind, count]) => `${kind} ${String(count)}`)
      .join(", ")} restored`
  );

  for (const reason of skipped) log(`Workspace: skipped ${reason}`);

  // By the sign-in too: a workspace built anew at the same address has none
  // of what an earlier restore sent.
  const state = new ResumeState(
    stateDir,
    `restore-in-progress-${sha256(JSON.stringify([workspace.origin, workspace.signInId, snapshotKey]))}`
  );

  const stats = await reportedRun({
    deps,
    label: "Records",
    outcomes: { restored: "restored", exists: "already there" },
    state,
    run: (onProgress) =>
      runResumable<BackupLine>({
        // A damaged object is skipped here; the workspace checks what arrives too.
        items: backupItems(snapshot, values.partial ? null : undefined),
        state,
        total: inspection.total,
        concurrency: concurrency(values),
        exclusive: (line) => !("skipped" in line) && line.ordered,
        size: (line) => line.bytes,
        send: (line) => restoreLine(workspace, line),
        onProgress,
      }),
  });

  const incomplete =
    inspection.incomplete ||
    skipped.length > 0 ||
    stats.failed > 0 ||
    stats.skipped.size > 0;

  // A later restore of the same snapshot must check what the workspace still has.
  if (!incomplete) state.clearProgress();

  log(
    incomplete
      ? "Not everything came back: see what was skipped or failed above. Fix it and run the command again; what's there isn't added twice."
      : "Everything in the snapshot is in the workspace."
  );

  const left = whatsLeft({
    origin: workspace.origin,
    people: Number(restored.people ?? 0),
    clientsNeedingSecret,
    webhooks: Number(restored.webhooks ?? 0),
    copy: incomplete ? null : copy,
  });

  if (left.length) {
    log(["Left to do:", ...left.map((item) => `  - ${item}`)].join("\n"));
  }

  return incomplete ? 1 : 0;
}

/** The Cloudflare login the project in this folder deploys with. */
async function cloudflareLogin() {
  const reply = existsSync("alchemy.run.ts")
    ? await projectAlchemy(process.cwd(), {
        profile: process.env.ALCHEMY_PROFILE,
        interactive: false,
      }).credentials()
    : null;

  if (reply?.status === "ok") return reply;

  throw new UsageError(
    reply
      ? `Can't sign in to Cloudflare: ${reply.message}\nSign in with: bun alchemy profile edit --add Cloudflare`
      : "Run this in the workspace's project folder (the one with alchemy.run.ts) to restore from Cloudflare, or name a snapshot's folder"
  );
}

/** Reports a copy as it goes; a long one says that Cloudflare sets the pace. */
function copyProgress(
  print: (line: string) => void,
  log: (message: string) => void
) {
  return (copied: number, total: number) => {
    // Cloudflare's API takes 1,200 requests in five minutes.
    if (copied === 0 && total > 2400) {
      log(
        `${total} files: about ${Math.ceil(total / 240)} minutes, at the pace Cloudflare's API allows. If it stops, run the command again to go on. rclone is faster: https://openworkspace.dev/docs/configuration#restore`
      );
    }

    print(`Copied ${copied}/${total} files`);

    if (copied === total && process.stderr.isTTY) process.stderr.write("\n");
  };
}
