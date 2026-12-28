// `bun create @open-workspace`: writes and installs the project, signs in to
// Cloudflare with the project's Alchemy, picks the account, the mail domains
// and the hostname from what that login can see, and deploys.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import {
  alchemyRunTs,
  envFile,
  gitignore,
  MODULES,
  packageJson,
  readme,
  tsconfigJson,
} from "../templates.ts";
import type { ProjectAnswers, WorkspaceModule } from "../templates.ts";
import type { CredentialsReply, CloudflareAuth } from "./alchemy-protocol.ts";
import type { ProjectAlchemy } from "./alchemy.ts";
import type { AiChoice, CreateOptions } from "./args.ts";
import { CloudflareApiError } from "./cloudflare-api.ts";
import type { CloudflareApi } from "./cloudflare-api.ts";
import {
  describeMx,
  findAccount,
  describeRouting,
  foreignMx,
  hostnameProblem,
  primaryFirst,
  suggestedHostname,
  zonesNamed,
} from "./domains.ts";
import type { Account, MxRecord, Zone } from "./domains.ts";
import { migrationGuide } from "./migration-guide.ts";
import { saveMx } from "./mx-recovery.ts";
import { Cancelled } from "./ui.ts";
import type { Ui } from "./ui.ts";

export type CreateDeps = {
  ui: Ui;
  /** Where the project's directory is made. */
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether a person answers prompts. Without one, nothing is asked. */
  interactive: boolean;
  install(directory: string): Promise<{ ok: boolean; output: string }>;
  alchemy(directory: string, profile: string | undefined): ProjectAlchemy;
  cloudflare(auth: CloudflareAuth): CloudflareApi;
  /**
   * Starts a git repository in the new project with everything as its first
   * commit: "committed", "initialized" (no commit, e.g. git has no identity
   * set), or "skipped" (no git, or the directory is already in a repository).
   */
  git(directory: string): Promise<"committed" | "initialized" | "skipped">;
  /** Tells openworkspace.dev that one more workspace was installed, and nothing else. */
  countInstall(): Promise<void>;
};

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;

const DEFAULT_PROFILE = "default";

/** Ends the run with a message, and what to do about it. */
class Stop extends Error {
  constructor(
    message: string,
    readonly next?: string
  ) {
    super(message);
  }
}

type SignedIn = Extract<CredentialsReply, { status: "ok" }>;

type Connection = {
  alchemy: ProjectAlchemy;
  credentials: SignedIn;
  accounts: Account[];
  /** Whether the profile was signed in by this run (so its account is this run's to set). */
  signedInNow: boolean;
};

/** Runs create; resolves to the exit code. */
export async function runCreate(options: CreateOptions, deps: CreateDeps) {
  const { ui } = deps;

  let staging: string | undefined;
  let written = false;

  ui.intro("OpenWorkspace");

  try {
    const name = await projectName(options, deps);
    const directory = resolve(deps.cwd, name);

    if (existsSync(directory) && readdirSync(directory).length > 0) {
      throw new Stop(`${directory} is not empty.`);
    }

    // Work in a private sibling so cancellation can only remove our own files.
    staging = mkdtempSync(join(deps.cwd, `.${name}-`));

    await install(name, staging, deps);

    const connection = await connect(staging, options, deps);

    const { account, credentials } = await bindAccount(
      connection,
      name,
      staging,
      options,
      deps
    );

    await checkPlan(account, deps.cloudflare(credentials.auth), deps);

    const zones = await ui.progress(
      `Listing the zones in ${account.name}`,
      async () =>
        (await deps.cloudflare(credentials.auth).zones(account.id)).sort(
          (a, b) => a.name.localeCompare(b.name)
        ),
      (found) =>
        `${found.length} ${found.length === 1 ? "zone" : "zones"} in ${account.name}`
    );

    if (zones.length === 0) {
      throw new Stop(
        `${account.name} has no zones. Mail domains and the app's hostname must be zones in it.`,
        `Add your domain at https://dash.cloudflare.com/${account.id}/add-site, then run bun create @open-workspace again.`
      );
    }

    const api = deps.cloudflare(credentials.auth);

    const modules = await chooseModules(options, deps);

    const mail = await chooseDomains(
      zones,
      api,
      { requested: options.domains, previous: [] },
      { deploying: options.deploy, mail: modules.includes("email") },
      deps
    );

    const hostname = await chooseHostname(
      mail.domains[0] ?? "",
      zones,
      options,
      deps
    );

    const ai = await chooseAi(options, modules, deps);

    const pinnedProfile =
      credentials.source === "profile" &&
      credentials.profile !== DEFAULT_PROFILE
        ? credentials.profile
        : undefined;

    const answers: ProjectAnswers = {
      name,
      hostname,
      domains: mail.domains,
      ai: ai.choice,
      modules,
      mailEvents: ai.mailEvents,
      cloudflare: {
        account,
        profile:
          credentials.source === "profile" ? credentials.profile : undefined,
      },
    };

    writeProject(staging, answers, ai.key, pinnedProfile);

    // The first install was core's alone: the modules weren't chosen yet.
    if (modules.length > 0) {
      await installed(staging, "Installing the modules with bun", deps);
    }

    if (existsSync(directory)) {
      if (readdirSync(directory).length) {
        throw new Stop(`${directory} is not empty.`);
      }

      rmdirSync(directory);
    }

    renameSync(staging, directory);
    staging = undefined;
    written = true;
    ui.success(`Wrote ${name}/alchemy.run.ts and ${name}/.env`);

    if (options.git) {
      const repository = await deps.git(directory);

      if (repository === "committed") {
        ui.success(
          "Started a git repository with the project as its first commit"
        );
      } else if (repository === "initialized") {
        ui.info(
          "Started a git repository; commit the project when git knows who you are"
        );
      }
    }

    const alchemy = deps.alchemy(directory, credentials.profile);

    return await deploy(
      {
        name,
        hostname,
        account,
        primary: mail.domains[0] ?? "",
        mail: modules.includes("email"),
        calendar: modules.includes("calendar"),
        alchemy,
        profile: credentials.profile,
      },
      {
        mxBlocked: mail.mxBlocked,
        removeMx: mail.removeMx,
        missingKey: ai.key && !ai.key.value ? ai.key.name : undefined,
      },
      options,
      deps
    );
  } catch (failure) {
    if (failure instanceof Cancelled) {
      ui.cancel(written ? "Stopped." : "Nothing was created.");

      return 1;
    }

    if (failure instanceof Stop) {
      ui.error(failure.message);

      if (failure.next) ui.info(failure.next);

      ui.cancel(written ? "Stopped." : "Nothing was created.");

      return 1;
    }

    throw failure;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

function projectName(options: CreateOptions, deps: CreateDeps) {
  if (options.name !== undefined) {
    if (!NAME.test(options.name)) {
      throw new Stop(
        `"${options.name}" can't be the project name: use lowercase letters, digits, and dashes.`
      );
    }

    if (!deps.interactive) return options.name;
  }

  if (!deps.interactive) {
    throw new Stop(
      "The project name is missing.",
      "Pass it first: bun create @open-workspace acme-workspace --yes"
    );
  }

  return deps.ui.text({
    message: "Project name",
    placeholder: "acme-workspace",
    initialValue: options.name ?? "",
    validate: (value) =>
      NAME.test(value)
        ? undefined
        : "Use lowercase letters, digits, and dashes",
  });
}

/** Writes package.json and installs it: signing in uses the project's own Alchemy. */
async function install(name: string, directory: string, deps: CreateDeps) {
  const answers: ProjectAnswers = {
    name,
    hostname: "",
    domains: [],
    ai: "none",
    modules: [],
    mailEvents: false,
  };

  writeFileSync(join(directory, "package.json"), packageJson(answers));
  writeFileSync(join(directory, "tsconfig.json"), tsconfigJson);
  writeFileSync(join(directory, ".gitignore"), gitignore);

  await installed(directory, "Installing dependencies with bun", deps);
}

/** `bun install`, or a stop with what it said. */
async function installed(directory: string, title: string, deps: CreateDeps) {
  const result = await deps.ui.progress(
    title,
    () => deps.install(directory),
    (done) => (done.ok ? "Dependencies installed" : "bun install failed")
  );

  if (!result.ok) {
    throw new Stop(
      `bun install failed:\n${result.output.trim()}`,
      "Fix the problem above, then run bun create @open-workspace again."
    );
  }
}

function describeLogin(credentials: SignedIn) {
  return credentials.source === "environment"
    ? "Signed in to Cloudflare with CLOUDFLARE_API_TOKEN"
    : `Signed in to Cloudflare (Alchemy profile '${credentials.profile}')`;
}

/** The Cloudflare login a deploy will use, signing in first when there's none, and the accounts it reaches. */
async function connect(
  directory: string,
  options: CreateOptions,
  deps: CreateDeps
) {
  const { ui } = deps;
  const alchemy = deps.alchemy(directory, options.profile);

  const found = await ui.progress(
    "Checking for a Cloudflare login",
    () => alchemy.credentials(),
    (reply) =>
      reply.status === "ok" ? describeLogin(reply) : "No Cloudflare login yet"
  );

  if (found.status === "ok") {
    try {
      return {
        alchemy,
        credentials: found,
        accounts: await listAccounts(found, deps),
        signedInNow: false,
      };
    } catch (failure) {
      const rejected =
        failure instanceof CloudflareApiError &&
        (failure.status === 401 || failure.status === 403);

      if (!rejected || found.source === "environment" || !deps.interactive) {
        throw failure;
      }

      ui.warn(`Cloudflare rejected the saved login: ${failure.message}`);
    }
  } else if (found.status === "invalid") {
    ui.warn(found.message);
  }

  if (!deps.interactive) {
    throw new Stop(
      found.status === "ok"
        ? "Cloudflare rejected the saved login."
        : `There's no usable Cloudflare login: ${found.message}`,
      "Run bun create @open-workspace in a terminal to sign in, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, then run this again."
    );
  }

  const credentials = await signIn(alchemy, options.profile, deps);

  return {
    alchemy,
    credentials,
    accounts: await listAccounts(credentials, deps),
    signedInNow: true,
  };
}

/** Alchemy's own sign-in (`alchemy profile edit`), on this terminal, then the login it saved. */
async function signIn(
  alchemy: ProjectAlchemy,
  profile: string | undefined,
  deps: CreateDeps
) {
  const { ui } = deps;
  const listed = await alchemy.profiles();

  const name =
    profile ?? (listed.status === "ok" ? listed.active : DEFAULT_PROFILE);

  const existing =
    listed.status === "ok"
      ? listed.profiles.find((entry) => entry.name === name)
      : undefined;

  if (
    !existing &&
    name !== DEFAULT_PROFILE &&
    !(await alchemy.createProfile(name))
  ) {
    throw new Stop(`Couldn't create the Alchemy profile '${name}'.`);
  }

  ui.step(
    [
      `Signing in to Cloudflare with Alchemy (profile '${name}').`,
      "Choose OAuth and All Scopes: the deploy sets up Workers, D1, R2, DNS and Email Routing.",
    ].join("\n")
  );

  const finished = await alchemy.signIn(
    existing?.cloudflare ? "reconfigure" : "add"
  );

  const credentials = await alchemy.credentials();

  if (!finished || credentials.status !== "ok") {
    throw new Stop(
      `Signing in to Cloudflare didn't finish${credentials.status === "ok" ? "" : `: ${credentials.message}`}`,
      `Run bun create @open-workspace again, or sign in yourself with \`bun alchemy profile edit --add Cloudflare\`.`
    );
  }

  ui.success(describeLogin(credentials));

  return credentials;
}

async function listAccounts(credentials: SignedIn, deps: CreateDeps) {
  const accounts = await deps.ui.progress(
    "Listing the Cloudflare accounts this login reaches",
    () => deps.cloudflare(credentials.auth).accounts(),
    (found) =>
      `${found.length} Cloudflare ${found.length === 1 ? "account" : "accounts"}`
  );

  if (accounts.length === 0) {
    throw new Stop(
      "This login reaches no Cloudflare account.",
      "Sign in again with `bun alchemy profile edit --reconfigure Cloudflare` and choose All Scopes."
    );
  }

  return accounts;
}

/** Which account to deploy to: always asked when the login reaches several. */
async function chooseAccount(
  connection: Connection,
  options: CreateOptions,
  deps: CreateDeps
) {
  const { accounts, credentials } = connection;

  const current = accounts.find(
    (account) => account.id === credentials.accountId
  );

  if (credentials.source === "environment") {
    const account = current ?? {
      id: credentials.accountId,
      name: credentials.accountId,
    };

    const wanted = options.account && findAccount([account], options.account);

    if (options.account && !wanted) {
      throw new Stop(
        `CLOUDFLARE_ACCOUNT_ID is set to ${credentials.accountId}, and the deploy uses it, not --account ${options.account}.`
      );
    }

    return account;
  }

  if (options.account) {
    const account = findAccount(accounts, options.account);

    if (!account) {
      throw new Stop(
        `This login can't reach a Cloudflare account "${options.account}".`,
        `It reaches: ${accounts.map((entry) => `${entry.name} (${entry.id})`).join(", ")}`
      );
    }

    return account;
  }

  const [only] = accounts;

  if (accounts.length === 1 && only) return only;

  if (!deps.interactive) {
    throw new Stop(
      `This login reaches ${accounts.length} Cloudflare accounts; say which to deploy to with --account.`,
      accounts
        .map((entry) => `--account ${entry.id}   ${entry.name}`)
        .join("\n")
    );
  }

  const id = await deps.ui.select({
    message: "Cloudflare account to deploy to",
    options: accounts.map((account) => ({
      value: account.id,
      label: account.name,
      hint:
        account.id === credentials.accountId
          ? `${account.id}, the profile's account`
          : account.id,
    })),
    initialValue: current?.id,
  });

  return accounts.find((account) => account.id === id) ?? accounts[0];
}

/**
 * Makes sure the deploy goes to the chosen account. Alchemy deploys to the
 * account stored in the profile, so the profile must hold it: a profile this
 * run signed in is pointed at it; a profile other projects may already deploy
 * with is left alone, and another profile on that account is used, or a new
 * one, named after the project, is signed in.
 */
async function bindAccount(
  connection: Connection,
  name: string,
  directory: string,
  options: CreateOptions,
  deps: CreateDeps
) {
  const { ui } = deps;
  const account = await chooseAccount(connection, options, deps);
  const { alchemy, credentials } = connection;

  if (account?.id === undefined) throw new Stop("No account was chosen.");

  if (account.id === credentials.accountId) {
    return { account, alchemy, credentials };
  }

  if (connection.signedInNow) {
    return {
      account,
      alchemy,
      credentials: await pointAt(alchemy, account, deps),
    };
  }

  const other = await profileOn(account, connection, directory, deps);

  if (other) {
    ui.info(
      `Using Alchemy profile '${other.credentials.profile}', which deploys to ${account.name}.`
    );

    return { account, ...other };
  }

  const current =
    connection.accounts.find((entry) => entry.id === credentials.accountId)
      ?.name ?? credentials.accountId;

  if (!deps.interactive) {
    throw new Stop(
      `Alchemy profile '${credentials.profile}' deploys to ${current}, not ${account.name}.`,
      `Pass --profile with a profile signed in to ${account.name}, or sign one in: bun alchemy profile create ${name} && bun alchemy profile edit --profile ${name} --add Cloudflare`
    );
  }

  const fresh = await uniqueProfileName(name, connection.alchemy);

  const proceed = await ui.confirm({
    message: `Alchemy profile '${credentials.profile}' deploys to ${current}, and other projects may rely on that. Sign in to ${account.name} in a new profile, '${fresh}', for this project?`,
    initialValue: true,
  });

  if (!proceed) {
    if (options.account || connection.accounts.length === 1) {
      throw new Cancelled();
    }

    return bindAccount(connection, name, directory, options, deps);
  }

  const alchemyForProject = deps.alchemy(directory, fresh);
  const signedIn = await signIn(alchemyForProject, fresh, deps);

  return {
    account,
    alchemy: alchemyForProject,
    credentials:
      signedIn.accountId === account.id
        ? signedIn
        : await pointAt(alchemyForProject, account, deps),
  };
}

/** Points a profile this run signed in at the chosen account. */
async function pointAt(
  alchemy: ProjectAlchemy,
  account: Account,
  deps: CreateDeps
) {
  const set = await alchemy.setAccount(account.id);
  const credentials = await alchemy.credentials();

  if (set.status !== "ok" || credentials.status !== "ok") {
    throw new Stop(
      `Couldn't point the Alchemy profile at ${account.name}: ${set.status === "ok" ? "" : set.message}`
    );
  }

  deps.ui.success(
    `Alchemy profile '${set.profile}' now deploys to ${account.name}.`
  );

  return credentials;
}

/** Another profile that already deploys to the account, if one does and its login still works. */
async function profileOn(
  account: Account,
  connection: Connection,
  directory: string,
  deps: CreateDeps
) {
  const listed = await connection.alchemy.profiles();

  if (listed.status !== "ok") return undefined;

  const candidates = listed.profiles.filter(
    (profile) =>
      profile.name !== connection.credentials.profile &&
      profile.cloudflare?.accountId === account.id
  );

  const checked = await Promise.all(
    candidates.map(async (candidate) => {
      const alchemy = deps.alchemy(directory, candidate.name);

      return { alchemy, credentials: await alchemy.credentials() };
    })
  );

  for (const { alchemy, credentials } of checked) {
    if (credentials.status === "ok" && credentials.accountId === account.id) {
      return { alchemy, credentials };
    }
  }

  return undefined;
}

async function uniqueProfileName(name: string, alchemy: ProjectAlchemy) {
  const listed = await alchemy.profiles();

  const taken = new Set(
    listed.status === "ok" ? listed.profiles.map((profile) => profile.name) : []
  );

  let candidate = name;

  for (let index = 2; taken.has(candidate); index++) {
    candidate = `${name}-${index}`;
  }

  return candidate;
}

/**
 * The workspace's domains, primary first, chosen from the account's zones;
 * with the mail module, warns about another provider's MX records and the
 * Email Routing rules the deploy changes.
 */
async function chooseDomains(
  zones: Zone[],
  api: CloudflareApi,
  picked: { requested: string[] | undefined; previous: string[] },
  setup: { deploying: boolean; mail: boolean },
  deps: CreateDeps
) {
  const { deploying, mail } = setup;

  const chosen = await pickMailZones(
    zones,
    picked.requested,
    picked.previous,
    mail,
    deps
  );

  if (!mail) {
    return {
      domains: chosen.map((zone) => zone.name),
      mxBlocked: false,
      removeMx: undefined,
    };
  }

  const outcome = await settleMx(
    chosen,
    zones.length > 1,
    deploying,
    api,
    deps
  );

  if (
    outcome === "back" ||
    (await settleRouting(chosen, zones.length > 1, api, deps)) === "back"
  ) {
    return chooseDomains(
      zones,
      api,
      { requested: undefined, previous: chosen.map((zone) => zone.name) },
      setup,
      deps
    );
  }

  return {
    domains: chosen.map((zone) => zone.name),
    mxBlocked: outcome === "blocked",
    removeMx:
      outcome === "remove"
        ? (backup: BeforeMxDelete) =>
            removeConflictingMx(chosen, api, deps.ui, backup)
        : undefined,
  };
}

/** Checks the zones for another provider's MX records until there are none, or the person moves on. */
async function settleMx(
  chosen: Zone[],
  canGoBack: boolean,
  deploying: boolean,
  api: CloudflareApi,
  deps: CreateDeps
) {
  const { ui } = deps;
  const verdict = await checkMx(chosen, api, deps);

  if (verdict.length === 0) return "clear";

  ui.warn(
    [
      "Another mail provider's MX records are in:",
      ...verdict.flatMap((entry) => describeMx(entry.records)),
      "",
      "Cloudflare Email Routing needs these records removed before deployment.",
      "Removing them stops mail delivery to the old provider.",
    ].join("\n")
  );

  if (!deps.interactive) return "blocked";

  const next = await ui.select({
    message: "What next?",
    options: [
      ...(deploying
        ? [{ value: "remove", label: "Remove these MX records when deploying" }]
        : []),
      { value: "recheck", label: "I removed them: check again" },
      ...(canGoBack
        ? [{ value: "back", label: "Choose other mail domains" }]
        : []),
      {
        value: "continue",
        label: "Keep these domains",
        hint: "deploy after removing the records",
      },
    ],
  });

  if (next === "recheck") {
    return settleMx(chosen, canGoBack, deploying, api, deps);
  }

  if (next === "remove") return "remove";

  return next === "back" ? "back" : "blocked";
}

/**
 * Stops unless the account is on Workers Paid: the deploy needs Containers
 * (Office previews), which a Free account can't create, and would fail
 * partway through.
 */
async function checkPlan(
  account: Account,
  api: CloudflareApi,
  deps: CreateDeps
) {
  let paid = true;

  try {
    paid = await deps.ui.progress(
      `Checking ${account.name}'s Workers plan`,
      () => api.workersPaid(account.id),
      (onPaid) => (onPaid ? "On Workers Paid" : "Not on Workers Paid")
    );
  } catch (failure) {
    deps.ui.warn(
      `Couldn't check ${account.name}'s Workers plan (${failure instanceof Error ? failure.message : String(failure)}). The deploy needs Workers Paid.`
    );
  }

  if (!paid) {
    throw new Stop(
      `${account.name} isn't on the Workers Paid plan, or this login can't use Containers. OpenWorkspace needs both.`,
      `Subscribe at https://dash.cloudflare.com/${account.id}/workers/plans, then run bun create @open-workspace again.`
    );
  }
}

/**
 * Shows the Email Routing rules the chosen zones already have: the deploy
 * points each catch-all at the workspace, and an address with a rule of its
 * own keeps getting mail past it.
 */
async function settleRouting(
  chosen: Zone[],
  canGoBack: boolean,
  api: CloudflareApi,
  deps: CreateDeps
) {
  const { ui } = deps;

  const lines = (
    await Promise.all(
      chosen.map(async (zone) =>
        describeRouting(
          zone.name,
          await api.routingRules(zone.id).catch(() => [])
        )
      )
    )
  ).flat();

  if (!lines.length) return "clear";

  ui.warn(
    [
      "These domains already use Cloudflare Email Routing:",
      ...lines,
      "",
      "The deploy points each catch-all at the workspace.",
      "Addresses with a rule of their own keep it, and their mail bypasses the workspace until you delete the rule.",
    ].join("\n")
  );

  if (!deps.interactive || !canGoBack) return "clear";

  const next = await ui.select({
    message: "What next?",
    options: [
      { value: "continue", label: "Keep these domains" },
      { value: "back", label: "Choose other mail domains" },
    ],
  });

  return next === "back" ? "back" : "clear";
}

type BeforeMxDelete = (pending: { zone: Zone; records: MxRecord[] }[]) => void;

/** Re-read immediately before asking: the displayed record IDs are the only ones we delete. */
async function removeConflictingMx(
  zones: Zone[],
  api: CloudflareApi,
  ui: Ui,
  beforeDelete: BeforeMxDelete
) {
  const read = () =>
    Promise.all(
      zones.map(async (zone) => ({
        zone,
        records: foreignMx(await api.mxRecords(zone.id), zone.name),
      }))
    );

  const pending = await read();
  const lines = pending.flatMap((entry) => describeMx(entry.records));

  if (!lines.length) return true;
  ui.note(lines.join("\n"), "MX records to remove");

  if (
    !(await ui.confirm({
      message:
        "Delete these MX records now? Mail will stop reaching the old provider.",
      initialValue: false,
    }))
  ) {
    return false;
  }

  beforeDelete(pending);

  for (const { zone, records } of pending) {
    if (records.length) {
      // oxlint-disable-next-line no-await-in-loop -- report completed zones and stop on the first failed deletion
      await api.deleteMx(zone.id, records);
      ui.success(`Removed ${records.length} MX record(s) from ${zone.name}`);
    }
  }

  if ((await read()).some((entry) => entry.records.length)) {
    throw new Error(
      "Conflicting MX records are still present. Check DNS before retrying."
    );
  }

  return true;
}

async function pickMailZones(
  zones: Zone[],
  requested: string[] | undefined,
  previous: string[],
  mail: boolean,
  deps: CreateDeps
) {
  const { ui } = deps;
  const kind = mail ? "mail domain" : "workspace domain";

  if (requested) {
    const { found, missing } = zonesNamed(requested, zones);

    if (missing.length === 0) return found;

    const problem = `${missing.join(", ")} ${missing.length === 1 ? "isn't a zone" : "aren't zones"} in this account. Zones: ${zones.map((zone) => zone.name).join(", ")}`;

    if (!deps.interactive) throw new Stop(problem);

    ui.warn(problem);
  }

  const [only] = zones;

  if (zones.length === 1 && only && !requested && previous.length === 0) {
    ui.info(
      `${mail ? "Mail" : "Workspace"} domain: ${only.name}, the account's only zone.`
    );

    return [only];
  }

  if (!deps.interactive) {
    throw new Stop(
      `Say which zones are ${kind}s with --domains, primary first.`,
      `Zones: ${zones.map((zone) => zone.name).join(", ")}`
    );
  }

  const ids = await ui.multiselect({
    message: `${mail ? "Mail" : "Workspace"} domains (space to select, enter to confirm)`,
    options: zones.map((zone) => ({
      value: zone.id,
      label: zone.name,
      hint: zone.status === "active" ? undefined : zone.status,
    })),
    initialValues: zonesNamed(requested ?? previous, zones).found.map(
      (zone) => zone.id
    ),
  });

  const chosen = zones.filter((zone) => ids.includes(zone.id));
  const [first] = chosen;

  if (chosen.length < 2 || !first) return chosen;

  const primaryId = await ui.select({
    message: `Primary ${kind} (the first administrator's address is on it)`,
    options: chosen.map((zone) => ({ value: zone.id, label: zone.name })),
    initialValue: first.id,
  });

  const primary = chosen.find((zone) => zone.id === primaryId) ?? first;

  return primaryFirst(
    chosen.map((zone) => zone.name),
    primary.name
  ).flatMap((domain) => chosen.filter((zone) => zone.name === domain));
}

/** Zones whose MX records point at another provider. A zone whose records can't be read is reported, not blocked. */
async function checkMx(zones: Zone[], api: CloudflareApi, deps: CreateDeps) {
  const results = await deps.ui.progress(
    "Checking the mail domains' MX records",
    () =>
      Promise.all(
        zones.map(async (zone) => {
          try {
            return {
              zone,
              records: foreignMx(await api.mxRecords(zone.id), zone.name),
            };
          } catch (failure) {
            return {
              zone,
              records: [] satisfies MxRecord[],
              unreadable:
                failure instanceof Error ? failure.message : String(failure),
            };
          }
        })
      ),
    (checked) =>
      checked.some((entry) => entry.records.length > 0)
        ? "Found another mail provider's MX records"
        : checked.some((entry) => entry.unreadable)
          ? "Could not verify all MX records"
          : "No other mail provider's MX records"
  );

  for (const entry of results) {
    if (entry.unreadable) {
      deps.ui.warn(
        `Couldn't read ${entry.zone.name}'s DNS records (${entry.unreadable}). Check that it has no other provider's MX records before deploying.`
      );
    }
  }

  return results.filter((entry) => entry.records.length > 0);
}

async function chooseHostname(
  primary: string,
  zones: Zone[],
  options: CreateOptions,
  deps: CreateDeps
) {
  const suggested = options.hostname ?? suggestedHostname(primary);
  const problem = hostnameProblem(suggested, zones);

  if (!deps.interactive) {
    if (problem) throw new Stop(`--hostname: ${problem}`);

    return suggested;
  }

  if (options.hostname && !problem) return options.hostname;

  if (options.hostname && problem) deps.ui.warn(`--hostname: ${problem}`);

  const hostname = await deps.ui.text({
    message: "Hostname the app is served on",
    initialValue: suggested,
    validate: (value) => hostnameProblem(value, zones),
  });

  return hostname.trim().toLowerCase();
}

const AI_KEYS = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
} as const;

const MODULE_CHOICES: Record<WorkspaceModule, { label: string; hint: string }> =
  {
    email: {
      label: "Mail",
      hint: "mailboxes and team inboxes on your domains",
    },
    calendar: {
      label: "Calendar",
      hint: "events, booking pages, CalDAV; guests are invited with Mail",
    },
  };

/** The modules to install: all of them unless asked otherwise. */
async function chooseModules(options: CreateOptions, deps: CreateDeps) {
  if (options.modules) return options.modules;

  if (!deps.interactive) return [...MODULES];

  const chosen = await deps.ui.multiselect<WorkspaceModule>({
    message: "Choose modules (space toggles, enter confirms)",
    options: MODULES.map((value) => ({ value, ...MODULE_CHOICES[value] })),
    initialValues: [...MODULES],
    // None is an answer too: core alone.
    required: false,
  });

  // In the order alchemy.run.ts lists them.
  return MODULES.filter((module) => chosen.includes(module));
}

async function chooseAi(
  options: CreateOptions,
  modules: readonly WorkspaceModule[],
  deps: CreateDeps
) {
  const { ui } = deps;

  // Every AI feature is mail's or reads mail.
  if (!modules.includes("email")) {
    if (options.ai !== undefined && options.ai !== "none") {
      ui.warn(`--ai ${options.ai} does nothing without Mail, so AI stays off.`);
    }

    return { choice: "none" as const, mailEvents: false, key: undefined };
  }

  const choice: AiChoice =
    options.ai ??
    (deps.interactive
      ? await ui.select<AiChoice>({
          message: "AI for spam filtering, folders, and translation",
          options: [
            {
              value: "cloudflare",
              label: "Cloudflare AI Gateway",
              hint: "no key; uses your account's AI credits",
            },
            { value: "openai", label: "OpenAI", hint: "needs an API key" },
            {
              value: "anthropic",
              label: "Anthropic",
              hint: "needs an API key",
            },
            { value: "none", label: "None" },
          ],
        })
      : "cloudflare");

  const mailEvents =
    choice !== "none" &&
    modules.includes("calendar") &&
    (options.mailEvents ??
      (!deps.interactive ||
        (await ui.confirm({
          message:
            "Also let AI find appointments in incoming mail (bookings, visits, flights) and offer adding them to the calendar?",
          initialValue: true,
        }))));

  if (choice !== "openai" && choice !== "anthropic") {
    return { choice, mailEvents, key: undefined };
  }

  const name = AI_KEYS[choice];
  const fromEnv = deps.env[name];

  if (fromEnv) {
    ui.info(`Using ${name} from the environment.`);

    return { choice, mailEvents, key: { name, value: fromEnv } };
  }

  const value = deps.interactive
    ? await ui.password({
        message: `${name} (stored in .env; the deploy needs it, so leave it empty only to add it there later)`,
      })
    : "";

  return { choice, mailEvents, key: { name, value } };
}

function writeProject(
  directory: string,
  answers: ProjectAnswers,
  aiKey: { name: string; value: string } | undefined,
  alchemyProfile: string | undefined
) {
  const files = {
    "package.json": packageJson(answers),
    "alchemy.run.ts": alchemyRunTs(answers),
    "tsconfig.json": tsconfigJson,
    ".gitignore": gitignore,
    "README.md": readme(answers),
  } satisfies Record<string, string>;

  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(directory, file), content);
  }

  // It may hold the AI provider's key: for its owner only, like every
  // secret the CLI writes (one already there keeps no wider mode).
  const env = join(directory, ".env");
  writeFileSync(
    env,
    envFile({
      aiKey,
      alchemyProfile,
      modules: answers.modules,
    }),
    { mode: 0o600 }
  );
  chmodSync(env, 0o600);
}

async function deploy(
  target: {
    name: string;
    hostname: string;
    account: Account;
    primary: string;
    /** The mail module is installed: mail can be brought over. */
    mail: boolean;
    /** So is the calendar: calendars can be. */
    calendar: boolean;
    profile: string;
    alchemy: ProjectAlchemy;
  },
  blockers: {
    mxBlocked: boolean;
    removeMx?: (backup: BeforeMxDelete) => Promise<boolean>;
    missingKey: string | undefined;
  },
  options: CreateOptions,
  deps: CreateDeps
) {
  const { ui } = deps;
  const retry = `cd ${target.name}\nbun run deploy`;
  const url = `https://${target.hostname}`;
  const firstAdmin = `create the first administrator with a passkey, on an address at ${target.primary}`;

  const before = [
    ...(blockers.mxBlocked || (blockers.removeMx && blockers.missingKey)
      ? ["Remove the other mail provider's MX records from the mail domains."]
      : []),
    ...(blockers.missingKey ? [`Add ${blockers.missingKey} to .env.`] : []),
  ];

  const migrating = () =>
    ui.note(
      "bunx @open-workspace/create import --help   # bring people, teams, SSO apps, mail and calendars into the workspace",
      "Migrating?"
    );

  if (!options.deploy || before.length > 0) {
    ui.note(
      [...before, ...(before.length > 0 ? [""] : []), retry].join("\n"),
      before.length > 0 ? "Before deploying" : "Deploy when you're ready"
    );
    migrating();
    ui.outro(`Then open ${url} and ${firstAdmin}.`);

    return options.deploy && !deps.interactive ? 1 : 0;
  }

  const now =
    !deps.interactive ||
    (await ui.confirm({
      message: `Deploy to ${target.account.name} now?`,
      initialValue: true,
    }));

  if (!now) {
    ui.note(
      blockers.removeMx
        ? `Remove the conflicting MX records before deploying.\n\n${retry}`
        : retry,
      "Deploy when you're ready"
    );
    migrating();
    ui.outro(`Then open ${url} and ${firstAdmin}.`);

    return 0;
  }

  let recovery = "";

  function savePreviousMx(pending: Parameters<BeforeMxDelete>[0]) {
    saveMx(
      join(deps.cwd, target.name),
      target.account.id,
      target.profile,
      pending
    );
    recovery = `cd ${target.name} && bunx @open-workspace/create restore-mx`;
    ui.note(recovery, "Restore previous MX records if deployment fails");
  }

  if (blockers.removeMx) {
    try {
      if (!(await blockers.removeMx(savePreviousMx))) {
        ui.note(retry, "Deploy after switching your MX records");
        ui.outro("Project saved.");

        return 0;
      }
    } catch (error) {
      ui.error(error instanceof Error ? error.message : String(error));

      if (recovery) ui.note(recovery, "Restore previous MX records");
      ui.note(retry, "Check your DNS records before retrying");

      return 1;
    }
  }

  // https://consoledonottrack.com
  const counted = ["", "0"].includes(deps.env.DO_NOT_TRACK ?? "");

  if (counted) {
    ui.aside(
      "OpenWorkspace counts installs anonymously. Learn more or opt out: https://openworkspace.dev/docs/deploy#telemetry"
    );
  }

  ui.step(
    "Deploying with Alchemy (bun run deploy). The first deploy takes a few minutes."
  );

  try {
    if (!(await target.alchemy.deploy())) {
      throw new Error("The deploy failed. Alchemy printed why above.");
    }
  } catch (error) {
    ui.error(error instanceof Error ? error.message : String(error));

    if (recovery) ui.note(recovery, "Restore previous MX records");
    ui.note(retry, "Fix it, then deploy again");
    ui.outro(`Then open ${url} and ${firstAdmin}.`);

    return 1;
  }

  ui.success(`Deployed to ${target.account.name}.`);

  if (counted) await deps.countInstall();

  ui.note(
    `Open ${url}
Create the first administrator with an address at ${target.primary} and register a passkey.
Then invite your team in Administration → People.`,
    "Get started"
  );

  if (deps.interactive) {
    try {
      await migrationGuide(ui, url, target.primary, {
        mail: target.mail,
        calendar: target.calendar,
      });
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error;
    }
  } else {
    ui.info("Migration guide: https://openworkspace.dev/docs/migration");
  }

  ui.outro(`Workspace: ${url}`);

  return 0;
}
