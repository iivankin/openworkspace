import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import * as p from "@clack/prompts";
import { z } from "zod";

import { parseCliArgs } from "../args.ts";
import {
  commonOptions,
  concurrency,
  connect,
  mapRows,
  UsageError,
} from "../cli.ts";
import type { CliDeps } from "../cli.ts";
import { forEachConcurrent } from "../concurrency.ts";
import { serviceAccountKeySchema } from "../directory/google.ts";
import { CALENDAR_IMPORT_SCOPES } from "../protocol.ts";
import {
  isSignInFailure,
  sendWithRetry,
  WorkspaceError,
} from "../workspace.ts";
import type { Workspace } from "../workspace.ts";
import { googleAccounts, googleCalendars } from "./google.ts";
import { EMPTY_ICS, icsParts, readIcsFile } from "./ics.ts";
import type { SourceCalendar } from "./ics.ts";
import {
  graphApp,
  microsoftAccounts,
  microsoftCalendars,
} from "./microsoft.ts";
import { NoCalendars } from "./source.ts";
import type { Source } from "./source.ts";

const HELP = `Bring calendars into an OpenWorkspace.

From files (Google Takeout, or any app that exports .ics):
  bunx @open-workspace/create import calendar <.ics file or folder>... --workspace <url>

  --into <person>        Whose calendar, by their address (default: your own)
  --calendar <name>      One calendar for everything, made if they have none of
                         that name (default: each file's own name, and the
                         person's default calendar for their main one)
  --map <file.csv>       Many people at once: rows of "path,person"

A whole Google Workspace, with a service account (domain-wide delegation):
  bunx @open-workspace/create import calendar --google-credentials <key.json> --admin <admin@acme.com> --workspace <url>

  --admin <email>        The super administrator it lists people as
  --customer <id>        The Google Workspace customer ID (default my_customer)

A whole Microsoft 365, with an Entra app (Graph application permissions
User.Read.All and Calendars.Read; its secret in MICROSOFT_CLIENT_SECRET or a hidden prompt):
  bunx @open-workspace/create import calendar --tenant <directory ID> --client-id <application ID> --workspace <url>

Both take:
  --only <addresses>     Only these people, comma-separated
  --map <file.csv>       Only these, with rows of "their address there,their address here"

Every event someone has goes in, without its guests, and no one is emailed.
Run it again to bring what changed there since: what changed later in the
workspace stays. Importing for others needs the "Manage calendars" permission.
See https://openworkspace.dev/docs/migration.`;

/** Whose calendars to import, and how to read them. */
type Job = {
  label: string;
  /** Their address in the workspace; undefined for whoever signed in. */
  person: string | undefined;
  read: () => Promise<SourceCalendar[]>;
};

type Totals = {
  calendars: number;
  events: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: { title: string; reason: string }[];
};

const answerSchema = z.object({
  added: z.number(),
  updated: z.number(),
  unchanged: z.number(),
  skipped: z.array(z.object({ title: z.string(), reason: z.string() })),
});

/** Files as given, and *.ics files in folders. */
function icsFiles(paths: string[]) {
  const files: string[] = [];

  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path).sort()) walk(join(path, entry));
    } else if (/\.ics$/iu.test(path) || paths.includes(path)) {
      files.push(path);
    }
  };

  for (const path of paths) walk(path);

  if (files.length === 0) {
    throw new UsageError(`No .ics files in ${paths.join(", ")}`);
  }

  const archive = files.find((file) => /\.(?:zip|tgz|gz)$/iu.test(file));

  if (archive !== undefined) {
    throw new UsageError(
      `Extract ${archive} first, then pass the .ics files in it.`
    );
  }

  return files;
}

/** Google names a person's main calendar by their address. */
const isMain = (name: string) => /^[^\s@]+@[^\s@]+$/u.test(name);

function readFiles(files: string[], calendar: string | undefined) {
  return files.flatMap((file) => {
    const found = readIcsFile(readFileSync(file, "utf-8"));

    if (!found) throw new Error(`${file} isn't an iCalendar file`);

    return found.map((one) => {
      const own = one.name ?? basename(file).replace(/\.ics$/iu, "");

      return { ...one, name: calendar ?? (isMain(own) ? null : own) };
    });
  });
}

function send(
  workspace: Workspace,
  person: string | undefined,
  calendar: string | null,
  ics: string
) {
  return sendWithRetry(() =>
    workspace.json("/api/calendar/import", answerSchema, {
      method: "POST",
      body: { person, calendar: calendar ?? undefined, ics },
    })
  );
}

/** One person's calendars, sent a part at a time; counted only, without a workspace. */
async function importJob(job: Job, workspace: Workspace | null) {
  // Before reading years of events: whether they're there, and may be imported for.
  if (workspace) await send(workspace, job.person, null, EMPTY_ICS);

  const totals: Totals = {
    calendars: 0,
    events: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    skipped: [],
  };

  for (const calendar of await job.read()) {
    totals.calendars += 1;
    totals.events += calendar.events.length;

    if (!workspace) continue;

    for (const part of icsParts(calendar)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the first part makes the calendar the others go into
      const answer = await send(workspace, job.person, calendar.name, part);
      totals.added += answer.added;
      totals.updated += answer.updated;
      totals.unchanged += answer.unchanged;
      totals.skipped.push(...answer.skipped);
    }
  }

  return totals;
}

const counted = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

function report(
  job: Job,
  totals: Totals,
  log: (line: string) => void,
  options: { dry: boolean; titles: boolean }
) {
  const what = `${job.label}: ${counted(totals.calendars, "calendar")}, ${counted(totals.events, "event")}`;

  if (options.dry) {
    log(what);

    return;
  }

  log(
    `${what}; ${totals.added} added, ${totals.updated} updated, ${totals.unchanged} unchanged`
  );

  // Other people's plans aren't the administrator's to read: only how many.
  if (options.titles) {
    for (const { title, reason } of totals.skipped) {
      log(`  skipped “${title}”: ${reason}`);
    }

    return;
  }

  const reasons = new Map<string, number>();

  for (const { reason } of totals.skipped) {
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }

  for (const [reason, count] of reasons) log(`  skipped ${count}: ${reason}`);
}

async function microsoftSecret() {
  const given = process.env.MICROSOFT_CLIENT_SECRET;

  if (given) return given;

  if (!process.stdin.isTTY) throw new UsageError("Set MICROSOFT_CLIENT_SECRET");

  const entered = await p.password({
    message: "The Entra app's client secret",
  });

  if (p.isCancel(entered) || !entered) {
    throw new UsageError("The Entra app's client secret is required");
  }

  return entered;
}

export async function calendarCommand(args: string[], deps: CliDeps) {
  const { values, positionals } = parseCliArgs({
    args,
    allowPositionals: true,
    options: {
      ...commonOptions,
      calendar: { type: "string" },
      "google-credentials": { type: "string" },
      admin: { type: "string" },
      customer: { type: "string" },
      tenant: { type: "string" },
      "client-id": { type: "string" },
      only: { type: "string" },
    },
  });

  if (values.help) {
    console.log(HELP);

    return 0;
  }

  const log = deps.log ?? ((message: string) => console.error(message));
  const fetchImpl = deps.fetch ?? fetch;

  function google(path: string) {
    const key = serviceAccountKeySchema.safeParse(
      JSON.parse(readFileSync(path, "utf-8"))
    );

    if (!key.success) {
      throw new UsageError(
        "Reading everyone's calendars needs a service account key with domain-wide delegation (see https://openworkspace.dev/docs/migration-google)"
      );
    }

    return {
      accounts: () => {
        if (!values.admin) {
          throw new UsageError(
            "Pass --admin admin@your-domain to list everyone, or --only"
          );
        }

        return googleAccounts(key.data, {
          admin: values.admin,
          customer: values.customer,
          fetch: fetchImpl,
        });
      },
      calendars: ({ address }) => googleCalendars(key.data, address, fetchImpl),
    } satisfies Source;
  }

  async function microsoft(tenant: string) {
    const client = values["client-id"];

    if (!client) throw new UsageError("Pass --client-id with --tenant");

    const token = graphApp(
      { tenant, client, secret: await microsoftSecret() },
      fetchImpl
    );

    return {
      accounts: () => microsoftAccounts(token, fetchImpl),
      calendars: (account) => microsoftCalendars(token, account, fetchImpl),
    } satisfies Source;
  }

  /** The people picked at a source: with --map, --only, or all it has. */
  async function accountJobs(source: Source) {
    if (positionals.length > 0 || values.into || values.calendar) {
      throw new UsageError(
        "Files, --into and --calendar aren't for a whole organization; pick people with --only or --map"
      );
    }

    const only = values.only
      ?.split(",")
      .map((address) => address.trim())
      .filter(Boolean);

    const picked = values.map
      ? mapRows(values.map)
      : only?.map((address) => ({ source: address, target: address }));

    const accounts = picked
      ? picked.map((row) => ({
          account: { id: row.source, address: row.source },
          person: row.target,
        }))
      : (await source.accounts()).map((account) => ({
          account,
          person: account.address,
        }));

    return accounts.map(({ account, person }) => ({
      label:
        account.address === person ? person : `${account.address} → ${person}`,
      person,
      read: () => source.calendars(account),
    })) satisfies Job[];
  }

  function fileJobs() {
    if (values.map) {
      return mapRows(values.map).map(({ source, target }) => {
        const files = icsFiles([source]);

        return {
          label: `${source} → ${target}`,
          person: target,
          read: () => Promise.resolve(readFiles(files, values.calendar)),
        };
      }) satisfies Job[];
    }

    if (positionals.length === 0) throw new UsageError(HELP);
    const files = icsFiles(positionals);

    return [
      {
        label: values.into ?? "Your calendar",
        person: values.into,
        read: () => Promise.resolve(readFiles(files, values.calendar)),
      },
    ] satisfies Job[];
  }

  const source = values["google-credentials"]
    ? google(values["google-credentials"])
    : values.tenant
      ? await microsoft(values.tenant)
      : null;

  const jobs: Job[] = source ? await accountJobs(source) : fileJobs();
  const dry = Boolean(values["dry-run"]);

  const workspace = dry
    ? null
    : await connect(values, CALENDAR_IMPORT_SCOPES, deps);

  let failed = 0;

  await forEachConcurrent(
    jobs,
    // Rows of a --map may be the same person's: one after another.
    values.map ? 1 : concurrency(values),
    async (job) => {
      try {
        const totals = await importJob(job, workspace);
        report(job, totals, log, { dry, titles: source === null });
      } catch (error) {
        if (isSignInFailure(error)) throw error;
        const message = error instanceof Error ? error.message : String(error);

        // Not here (yet), or without a calendar there: the others go on.
        const absent =
          error instanceof NoCalendars ||
          (source !== null &&
            error instanceof WorkspaceError &&
            error.status === 404);

        if (!absent) failed += 1;
        log(`${job.label}: ${absent ? "skipped" : "failed"}. ${message}`);
      }
    }
  );

  if (failed > 0) {
    log(`${failed} failed. Run the same command again to retry them.`);
  }

  return failed > 0 ? 1 : 0;
}
