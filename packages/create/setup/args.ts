// `bun create @open-workspace [name] [options]`.
import { parseCliArgs } from "../import/args.ts";
import { MODULES } from "../templates.ts";
import type { WorkspaceModule } from "../templates.ts";
import { parseDomainList } from "./domains.ts";

export const AI_CHOICES = [
  "cloudflare",
  "openai",
  "anthropic",
  "none",
] as const;

export type AiChoice = (typeof AI_CHOICES)[number];

export type CreateOptions = {
  name?: string;
  /** Cloudflare account id or name. */
  account?: string;
  /** Alchemy profile to sign in with; defaults to $ALCHEMY_PROFILE, else "default". */
  profile?: string;
  /** Mail domains, primary first. */
  domains?: string[];
  hostname?: string;
  ai?: AiChoice;
  /** The modules to install; asked when missing. */
  modules?: WorkspaceModule[];
  /** Calendar's AI search of incoming mail for appointments; asked when missing. */
  mailEvents?: boolean;
  deploy: boolean;
  /** Start a git repository with the project as its first commit. */
  git: boolean;
  /** Ask nothing: take defaults, and stop where a choice is needed. */
  yes: boolean;
  help: boolean;
};

export const createUsage = `Usage: bun create @open-workspace [name] [options]

Writes a project, signs in to Cloudflare with Alchemy, and deploys it.
After deployment, choose a source for directory, SSO app or mail migration.

Options:
  --account <id or name>   Cloudflare account to deploy to
  --profile <name>         Alchemy profile to sign in with
                           (default: $ALCHEMY_PROFILE, else "default")
  --domains <list>         The workspace's domains, primary first, comma-separated:
                           zones in the account
  --hostname <host>        Where the app is served (default: workspace.<primary>)
  --ai <provider>          cloudflare (default), openai, anthropic or none;
                           keys come from OPENAI_API_KEY / ANTHROPIC_API_KEY
  --modules <list>         Modules, comma-separated: email, calendar, or none
                           (default: all of them)
  --no-mail-events         Don't let AI look for appointments in incoming mail
                           to offer adding them to the calendar
  --no-deploy              Write and install the project, but don't deploy
  --no-git                 Don't start a git repository in the project
  -y, --yes                Ask nothing; fail where a choice is needed
  -h, --help               Show this help

Without a terminal, or with --yes, nothing is asked, and signing in
can't happen: it needs a Cloudflare login in your Alchemy profile (from
an earlier run), or CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.

Installs are counted anonymously; DO_NOT_TRACK=1 opts out:
https://openworkspace.dev/docs/deploy#telemetry`;

const options = {
  account: { type: "string" },
  profile: { type: "string" },
  domains: { type: "string" },
  hostname: { type: "string" },
  ai: { type: "string" },
  modules: { type: "string" },
  "no-mail-events": { type: "boolean" },
  "no-deploy": { type: "boolean" },
  "no-git": { type: "boolean" },
  yes: { type: "boolean", short: "y" },
  help: { type: "boolean", short: "h" },
} as const;

function isModule(value: string): value is WorkspaceModule {
  return MODULES.some((module) => module === value);
}

/** `--modules email,calendar` or `--modules none`: the modules, or what's wrong with them. */
function parseModules(value: string) {
  const names = value
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");

  if (names.length === 1 && names[0] === "none") return { modules: [] };

  const unknown = names.find((name) => !isModule(name));

  if (unknown !== undefined || names.length === 0) {
    return {
      error: `--modules takes ${MODULES.join(", ")} or none${unknown === undefined ? "" : `, not ${unknown}`}`,
    };
  }

  // In the order alchemy.run.ts lists them.
  return { modules: MODULES.filter((module) => names.includes(module)) };
}

function isAiChoice(value: string): value is AiChoice {
  return AI_CHOICES.some((choice) => choice === value);
}

/** The options, or what's wrong with them. */
export function parseCreateArgs(args: readonly string[]) {
  let parsed: ReturnType<typeof parse>;

  try {
    parsed = parse(args);
  } catch (failure) {
    return {
      error: failure instanceof Error ? failure.message : String(failure),
    };
  }

  const { values, positionals } = parsed;

  if (positionals.length > 1) {
    return { error: `Expected one project name, got ${positionals.join(" ")}` };
  }

  const ai = values.ai?.toLowerCase();

  if (ai !== undefined && !isAiChoice(ai)) {
    return { error: `--ai must be one of ${AI_CHOICES.join(", ")}` };
  }

  const modules =
    values.modules === undefined ? undefined : parseModules(values.modules);

  if (modules && "error" in modules) return { error: modules.error };

  if (
    ai !== undefined &&
    ai !== "none" &&
    modules &&
    !modules.modules.includes("email")
  ) {
    return { error: `--ai ${ai} needs the email module: AI works on mail` };
  }

  const domains =
    values.domains === undefined ? undefined : parseDomainList(values.domains);

  if (domains?.length === 0) {
    return { error: "--domains needs at least one domain" };
  }

  const createOptions: CreateOptions = {
    name: positionals[0],
    account: values.account,
    profile: values.profile,
    domains,
    hostname: values.hostname?.trim().toLowerCase(),
    ai,
    modules: modules?.modules,
    mailEvents: values["no-mail-events"] ? false : undefined,
    deploy: !values["no-deploy"],
    git: !values["no-git"],
    yes: values.yes ?? false,
    help: values.help ?? false,
  };

  return { options: createOptions };
}

function parse(args: readonly string[]) {
  return parseCliArgs({
    args: [...args],
    options,
    allowPositionals: true,
    strict: true,
  });
}
