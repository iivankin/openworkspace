import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { cloudflareApi } from "../../setup/cloudflare-api.ts";
import { readMx, restoreMx } from "../../setup/mx-recovery.ts";
import { versions } from "../../templates.ts";
import { create, mockFetch, removeProjects, world } from "../create-harness.ts";

afterEach(removeProjects);

const ACME = { id: "a".repeat(32), name: "Acme" };
const LABS = { id: "b".repeat(32), name: "Acme Labs" };

const acmeZones = [
  { id: "zone-com", name: "acme.com", status: "active" },
  { id: "zone-org", name: "acme.org", status: "active" },
];

const google = [
  { id: "mx-1", name: "acme.com", content: "aspmx.l.google.com", priority: 1 },
];

function read(cwd: string, file: string) {
  return readFileSync(join(cwd, "acme-workspace", file), "utf-8");
}

describe("bun create @open-workspace", () => {
  test("with a saved login and flags, writes the project and deploys without asking", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "tok", accountId: ACME.id, method: "oauth" }],
      ]),
      accounts: [ACME, LABS],
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(
      [
        "acme-workspace",
        "--yes",
        "--account",
        "Acme",
        "--domains",
        "acme.org,acme.com",
      ],
      [],
      state
    );

    expect(run.exitCode).toBe(0);
    expect(state.calls).toEqual([
      "bun install",
      "bun install email calendar",
      "deploy default",
    ]);

    const alchemyRun = read(run.cwd, "alchemy.run.ts");

    expect(alchemyRun).toContain('Alchemy.Stack(\n  "ow-acme-workspace"');
    expect(alchemyRun).toContain('hostname: "workspace.acme.org"');
    expect(alchemyRun).toContain('domains: ["acme.org","acme.com"]');
    expect(alchemyRun).toContain('provider: "cloudflare"');
    expect(read(run.cwd, ".env")).not.toContain("ALCHEMY_PROFILE");
    expect(read(run.cwd, "README.md")).toContain(
      `It deploys to the Cloudflare account Acme (\`${ACME.id}\`), signed in as Alchemy\nprofile \`default\`.`
    );
    expect(run.transcript).toContain("https://workspace.acme.org");
  });

  test("signs in when there's no login, and asks for the account, domains and hostname", async () => {
    const state = world({
      // Alchemy's picker saved the first account; the person deploys to the other.
      nextLogin: { token: "fresh", accountId: ACME.id, method: "oauth" },
      accounts: [ACME, LABS],
      zones: { [LABS.id]: acmeZones },
      mx: { "zone-com": google },
    });

    const run = await create(
      [],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "Cloudflare account to deploy to", answer: "Acme Labs" },
        { prompt: "Choose modules", answer: ["Mail", "Calendar"] },
        { prompt: "Mail domains", answer: ["acme.com", "acme.org"] },
        { prompt: "Primary mail domain", answer: "acme.org" },
        { prompt: "What next?", answer: "Choose other mail domains" },
        { prompt: "Mail domains", answer: ["acme.org"] },
        { prompt: "Hostname the app is served on", answer: "app.acme.org" },
        { prompt: "AI for spam filtering", answer: "OpenAI" },
        { prompt: "find appointments in incoming mail", answer: true },
        { prompt: "OPENAI_API_KEY", answer: "sk-test" },
        { prompt: "Deploy to Acme Labs now?", answer: true },
        {
          prompt: "Bring people, single sign-on apps, mail, or calendars",
          answer: "Google Workspace",
        },
        { prompt: "service account or Desktop OAuth", answer: "/tmp/key.json" },
        { prompt: "Is this a service account key?", answer: true },
        { prompt: "super administrator email", answer: true },
        { prompt: "Bring everyone's calendars too?", answer: true },
        { prompt: "group posting rules", answer: false },
        { prompt: "SAML service provider metadata", answer: false },
      ],
      state
    );

    expect(run.exitCode).toBe(0);
    expect(run.transcript.split("\n")).toEqual(
      expect.arrayContaining(
        ["people", "calendar"].map(
          (what) =>
            `bunx @open-workspace/create import ${what} --google-credentials /tmp/key.json --admin admin@acme.org --workspace https://app.acme.org --dry-run`
        )
      )
    );
    expect(state.calls).toEqual([
      "bun install",
      "profile edit --profile default --add Cloudflare",
      `set-account default ${LABS.id}`,
      "bun install email calendar",
      "deploy default",
    ]);
    expect(state.profiles.get("default")?.accountId).toBe(LABS.id);
    expect(run.transcript).toContain("acme.com  MX 1 aspmx.l.google.com");
    expect(read(run.cwd, "alchemy.run.ts")).toContain(
      'hostname: "app.acme.org"'
    );
    expect(read(run.cwd, ".env")).toContain("OPENAI_API_KEY=sk-test");
    expect(read(run.cwd, "alchemy.run.ts")).toContain(
      "modules: [Email(), Calendar()]"
    );
    expect(read(run.cwd, "alchemy.run.ts")).toContain(
      'mail_events: { enabled: true, provider: "openai", model: "gpt-6-luna", reasoning: "low" }'
    );
    expect(read(run.cwd, "package.json")).toContain(
      `"@open-workspace/calendar": "${versions.openWorkspace}"`
    );
    // It holds the key: its owner's only.
    expect(statSync(join(run.cwd, "acme-workspace", ".env")).mode & 0o777).toBe(
      0o600
    );
  });

  const keep = [
    {
      id: "sub",
      name: "sub.acme.com",
      content: "mx.old.test",
      priority: 20,
    },
    {
      id: "cf",
      name: "acme.com",
      content: "route1.mx.cloudflare.net.",
      priority: 10,
    },
  ];

  test.each([
    {
      deploy: false,
      remove: false,
      calls: ["bun install", "bun install email"],
      mx: [...google, ...keep],
    },
    {
      deploy: true,
      remove: false,
      calls: ["bun install", "bun install email"],
      mx: [...google, ...keep],
    },
    {
      deploy: true,
      remove: true,
      calls: [
        "bun install",
        "bun install email",
        "delete MX mx-1",
        "deploy default",
      ],
      mx: keep,
    },
  ])(
    "removes only confirmed apex MX before deployment (deploy=$deploy, remove=$remove)",
    async ({ deploy, remove, calls, mx }) => {
      const state = world({
        environment: { token: "ci", accountId: ACME.id },
        zones: { [ACME.id]: acmeZones },
        mx: { "zone-com": [...google, ...keep] },
      });

      const run = await create(
        [
          "acme-workspace",
          "--domains",
          "acme.com",
          "--hostname",
          "workspace.acme.com",
          "--ai",
          "none",
          "--modules",
          "email",
        ],
        [
          { prompt: "Project name", answer: true },
          {
            prompt: "What next?",
            answer: "Remove these MX records when deploying",
          },
          { prompt: "Deploy to Acme now?", answer: deploy },
          ...(deploy
            ? [{ prompt: "Delete these MX records now?", answer: remove }]
            : []),
          ...(remove
            ? [
                { prompt: "Bring people", answer: "CSV directory" },
                {
                  prompt: "Path to the directory CSV",
                  answer: "/tmp/Acme's people.csv",
                },
              ]
            : []),
        ],
        state
      );

      expect(run.exitCode).toBe(0);
      expect(state.calls).toEqual([...calls]);
      expect(state.mx["zone-com"]).toEqual([...mx]);

      expect(
        existsSync(join(run.cwd, "acme-workspace", "previous-mx.json"))
      ).toBe(remove);

      // After a deploy, it prints the chosen import, quoted for the shell.
      const command = `bunx @open-workspace/create import idp csv --file '/tmp/Acme'"'"'s people.csv' --workspace https://workspace.acme.com`;
      expect(run.transcript.includes(`${command} --dry-run`)).toBe(remove);
      expect(run.transcript.split("\n").includes(command)).toBe(remove);
    }
  );

  test("can restore the old provider after a failed deploy and retry without duplicate MX", async () => {
    const record = {
      id: "mx-1",
      name: "acme.com",
      content: "aspmx.l.google.com",
      priority: 1,
      ttl: 3600,
    };

    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
      mx: { "zone-com": [record] },
      deployResult: false,
    });

    const run = await create(
      [
        "acme-workspace",
        "--domains",
        "acme.com",
        "--hostname",
        "workspace.acme.com",
        "--ai",
        "none",
        "--modules",
        "email,calendar",
      ],
      [
        { prompt: "Project name", answer: true },
        {
          prompt: "What next?",
          answer: "Remove these MX records when deploying",
        },
        { prompt: "Deploy to Acme now?", answer: true },
        { prompt: "Delete these MX records now?", answer: true },
      ],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(state.mx["zone-com"]).toEqual([]);
    expect(run.transcript).toContain(
      "cd acme-workspace && bunx @open-workspace/create restore-mx"
    );
    const snapshot = readMx(join(run.cwd, "acme-workspace"));
    const api = cloudflareApi({ type: "token", token: "ci" }, mockFetch(state));
    await restoreMx(api, snapshot.zones);
    await restoreMx(api, snapshot.zones);
    expect(state.mx["zone-com"]).toMatchObject([
      {
        name: "acme.com",
        content: "aspmx.l.google.com",
        priority: 1,
        ttl: 3600,
      },
    ]);
    expect(
      state.calls.filter((call) => call.startsWith("add MX"))
    ).toHaveLength(1);
  });

  test("keeps a saved profile on its account and signs in to the chosen one in a new profile", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "old", accountId: ACME.id, method: "oauth" }],
      ]),
      nextLogin: { token: "new", accountId: ACME.id, method: "oauth" },
      accounts: [ACME, LABS],
      zones: { [LABS.id]: acmeZones.slice(0, 1) },
    });

    const run = await create(
      ["acme-workspace"],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "Cloudflare account to deploy to", answer: "Acme Labs" },
        { prompt: "in a new profile, 'acme-workspace'", answer: true },
        { prompt: "Choose modules", answer: ["Mail"] },
        { prompt: "Hostname the app is served on", answer: true },
        { prompt: "AI for spam filtering", answer: "None" },
        { prompt: "Deploy to Acme Labs now?", answer: false },
      ],
      state
    );

    expect(run.exitCode).toBe(0);
    expect(state.calls).toEqual([
      "bun install",
      "profile create acme-workspace",
      "profile edit --profile acme-workspace --add Cloudflare",
      `set-account acme-workspace ${LABS.id}`,
      "bun install email",
    ]);
    expect(state.profiles.get("default")?.accountId).toBe(ACME.id);
    expect(read(run.cwd, ".env")).toContain("ALCHEMY_PROFILE=acme-workspace");
    expect(read(run.cwd, "alchemy.run.ts")).toContain("modules: [Email()],");
    expect(read(run.cwd, "package.json")).not.toContain("calendar");
    expect(read(run.cwd, "alchemy.run.ts")).toContain(
      'hostname: "workspace.acme.com"'
    );
    expect(run.transcript).toContain(
      "◇  Deploy when you're ready\n│  cd acme-workspace\n│  bun run deploy"
    );
  });

  test("declining a new profile for --account exits without deploying", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "old", accountId: ACME.id, method: "oauth" }],
      ]),
      accounts: [ACME, LABS],
    });

    const run = await create(
      ["acme-workspace", "--account", LABS.id],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "in a new profile", answer: false },
      ],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(run.transcript).toContain("Nothing was created.");
    expect(readdirSync(run.cwd)).toEqual([]);
    expect(state.calls).toEqual(["bun install"]);
  });

  test("uses another saved profile that already deploys to the chosen account", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "old", accountId: ACME.id, method: "oauth" }],
        ["labs", { token: "labs", accountId: LABS.id, method: "stored" }],
      ]),
      accounts: [ACME, LABS],
      zones: { [LABS.id]: acmeZones },
    });

    const run = await create(
      [
        "acme-workspace",
        "--account",
        LABS.id,
        "--domains",
        "acme.com",
        "--ai",
        "none",
        "--modules",
        "email,calendar",
        "--no-deploy",
      ],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "Hostname the app is served on", answer: true },
      ],
      state,
      { interactive: true }
    );

    expect(run.exitCode).toBe(0);
    expect(state.calls).toEqual(["bun install", "bun install email calendar"]);
    expect(run.transcript).toContain(
      "Using Alchemy profile 'labs', which deploys to Acme Labs."
    );
    expect(read(run.cwd, ".env")).toContain("ALCHEMY_PROFILE=labs");
  });

  test("deploys to CLOUDFLARE_ACCOUNT_ID when environment credentials are set", async () => {
    const state = world({
      environment: { token: "ci", accountId: LABS.id },
      accounts: [ACME, LABS],
      zones: { [LABS.id]: acmeZones },
    });

    const run = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com"],
      [],
      state
    );

    expect(run.exitCode).toBe(0);
    expect(state.calls).toEqual([
      "bun install",
      "bun install email calendar",
      "deploy default",
    ]);
    expect(read(run.cwd, "README.md")).toContain(
      "with the CLOUDFLARE_API_TOKEN and\nCLOUDFLARE_ACCOUNT_ID environment variables"
    );

    const conflicting = await create(
      [
        "acme-workspace",
        "--yes",
        "--account",
        ACME.id,
        "--domains",
        "acme.com",
      ],
      [],
      state
    );

    expect(conflicting.exitCode).toBe(1);
    expect(conflicting.transcript).toContain(
      `CLOUDFLARE_ACCOUNT_ID is set to ${LABS.id}`
    );
  });

  test("without a terminal, stops where a choice is needed and removes the project", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "tok", accountId: ACME.id, method: "oauth" }],
      ]),
      accounts: [ACME, LABS],
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(["acme-workspace", "--yes"], [], state);

    expect(run.exitCode).toBe(1);
    expect(run.transcript).toContain(
      "This login reaches 2 Cloudflare accounts; say which to deploy to with --account."
    );
    expect(run.transcript).toContain(`--account ${LABS.id}   Acme Labs`);
    expect(readdirSync(run.cwd)).toEqual([]);

    const noLogin = await create(["acme-workspace", "--yes"], [], world());

    expect(noLogin.exitCode).toBe(1);
    expect(noLogin.transcript).toContain(
      "Run bun create @open-workspace in a terminal to sign in, or set CLOUDFLARE_API_TOKEN"
    );
  });

  test("without a terminal, writes the project but doesn't deploy over another provider's MX records", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
      mx: { "zone-com": google },
    });

    const run = await create(
      [
        "acme-workspace",
        "--yes",
        "--domains",
        "acme.com",
        "--hostname",
        "mail.acme.org",
      ],
      [],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(state.calls).toEqual(["bun install", "bun install email calendar"]);
    expect(run.transcript).toContain(
      "◇  Before deploying\n│  Remove the other mail provider's MX records from the mail domains."
    );
    expect(existsSync(join(run.cwd, "acme-workspace", "alchemy.run.ts"))).toBe(
      true
    );
  });

  test("stops before writing anything on an account without Workers Paid", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
      freeAccounts: [ACME.id],
    });

    const run = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com"],
      [],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(state.calls).toEqual(["bun install"]);
    expect(run.transcript).toContain("isn't on the Workers Paid plan");
    expect(existsSync(join(run.cwd, "acme-workspace"))).toBe(false);
  });

  test("shows the Email Routing rules a domain already has, then deploys", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
      routing: {
        "zone-com": [
          {
            enabled: true,
            matchers: [{ type: "all" }],
            actions: [{ type: "forward", value: ["me@gmail.example"] }],
          },
          {
            enabled: true,
            matchers: [{ type: "literal", value: "hello@acme.com" }],
            actions: [{ type: "drop" }],
          },
          {
            enabled: false,
            matchers: [{ type: "literal", value: "old@acme.com" }],
            actions: [{ type: "drop" }],
          },
        ],
      },
    });

    const run = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com"],
      [],
      state
    );

    expect(run.exitCode).toBe(0);
    expect(run.transcript).toContain(
      "acme.com  catch-all → forward me@gmail.example\n│  hello@acme.com → drop\n"
    );
    expect(run.transcript).not.toContain("old@acme.com");
    expect(state.calls).toEqual([
      "bun install",
      "bun install email calendar",
      "deploy default",
    ]);
  });

  test.each([
    [[], 1],
    [["--no-deploy"], 0],
  ] as const)(
    "missing AI key with flags %j returns %i",
    async (flags, expected) => {
      const state = world({
        environment: { token: "ci", accountId: ACME.id },
        zones: { [ACME.id]: acmeZones },
      });

      const run = await create(
        [
          "acme-workspace",
          "--yes",
          "--domains",
          "acme.com",
          "--ai",
          "openai",
          ...flags,
        ],
        [],
        state
      );

      expect(run.exitCode).toBe(expected);
      expect(state.calls).toEqual([
        "bun install",
        "bun install email calendar",
      ]);
      expect(run.transcript).toContain("Add OPENAI_API_KEY to .env.");
    }
  );

  test("rejects a hostname outside the account's zones, and domains that aren't zones", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
    });

    const hostname = await create(
      [
        "acme-workspace",
        "--yes",
        "--domains",
        "acme.com",
        "--hostname",
        "mail.example.com",
      ],
      [],
      state
    );

    expect(hostname.exitCode).toBe(1);
    expect(hostname.transcript).toContain(
      "--hostname: mail.example.com isn't in a zone of this account (acme.com, acme.org)"
    );

    const domains = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com,example.com"],
      [],
      state
    );

    expect(domains.exitCode).toBe(1);
    expect(domains.transcript).toContain(
      "example.com isn't a zone in this account."
    );
  });

  test("a failed deploy keeps the project and prints the command to retry", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
      deployResult: false,
    });

    const run = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com"],
      [],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(run.transcript).toContain(
      "◇  Fix it, then deploy again\n│  cd acme-workspace\n│  bun run deploy"
    );
    expect(existsSync(join(run.cwd, "acme-workspace", "alchemy.run.ts"))).toBe(
      true
    );
  });

  test.each([
    ["a finished deploy", [], {}, true, 1],
    ["a failed deploy", [], {}, false, 0],
    ["a project that isn't deployed", ["--no-deploy"], {}, true, 0],
    ["DO_NOT_TRACK", [], { DO_NOT_TRACK: "1" }, true, 0],
  ] as const)(
    "counts installs: %s",
    async (_case, flags, env, deployResult, installs) => {
      const state = world({
        environment: { token: "ci", accountId: ACME.id },
        zones: { [ACME.id]: acmeZones },
        deployResult,
      });

      const run = await create(
        ["acme-workspace", "--yes", "--domains", "acme.com", ...flags],
        [],
        state,
        { env }
      );

      expect(run.installs).toBe(installs);
    }
  );

  test("preserves files added to the destination while setup is running", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(
      ["acme-workspace", "--yes", "--domains", "acme.com"],
      [],
      state,
      {
        duringInstall(cwd) {
          const directory = join(cwd, "acme-workspace");
          mkdirSync(directory);
          writeFileSync(join(directory, "migration.csv"), "kept");
        },
      }
    );

    expect(run.exitCode).toBe(1);
    expect(read(run.cwd, "migration.csv")).toBe("kept");
    expect(readdirSync(run.cwd)).toEqual(["acme-workspace"]);
    expect(state.calls).toEqual(["bun install", "bun install email calendar"]);
  });

  test("choosing no modules installs only core, and says --ai does nothing", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(
      ["acme-workspace", "--domains", "acme.com", "--ai", "openai"],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "Choose modules", answer: [] },
        { prompt: "Hostname the app is served on", answer: true },
        { prompt: "now?", answer: false },
      ],
      state,
      { interactive: true }
    );

    expect(run.exitCode).toBe(0);
    expect(state.calls).toEqual(["bun install"]);
    expect(run.transcript).toContain("--ai openai does nothing without Mail");
  });

  test("cancelling a prompt removes the project", async () => {
    const state = world({
      profiles: new Map([
        ["default", { token: "tok", accountId: ACME.id, method: "oauth" }],
      ]),
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(
      ["acme-workspace"],
      [
        { prompt: "Project name", answer: "acme-workspace" },
        { prompt: "Choose modules", answer: true },
        { prompt: "Mail domains", answer: "cancel" },
      ],
      state
    );

    expect(run.exitCode).toBe(1);
    expect(run.transcript).toContain("└  Nothing was created.");
    expect(readdirSync(run.cwd)).toEqual([]);
  });
});

describe("the generated project", () => {
  test("--modules and --no-mail-events leave out modules or the calendar's AI", async () => {
    const project = async (flags: string[]) => {
      const state = world({
        environment: { token: "ci", accountId: ACME.id },
        zones: { [ACME.id]: acmeZones },
      });

      const run = await create(
        [
          "acme-workspace",
          "--yes",
          "--domains",
          "acme.com",
          "--no-deploy",
          ...flags,
        ],
        [],
        state
      );

      expect(run.exitCode).toBe(0);

      return read(run.cwd, "alchemy.run.ts");
    };

    const mailOnly = await project(["--modules", "email"]);

    expect(mailOnly).toContain("modules: [Email()],");
    expect(mailOnly).not.toContain("Calendar");
    expect(mailOnly).not.toContain("mail_events");

    const noMailEvents = await project(["--no-mail-events"]);

    expect(noMailEvents).toContain("modules: [Email(), Calendar()]");
    expect(noMailEvents).toContain("classification: {");
    expect(noMailEvents).not.toContain("mail_events");

    const noAi = await project(["--ai", "none"]);

    expect(noAi).toContain("modules: [Email(), Calendar()]");
    expect(noAi).not.toContain("ai: {");

    // The calendar without mail: no AI, which reads mail.
    const calendarOnly = await project(["--modules", "calendar"]);

    expect(calendarOnly).toContain("modules: [Calendar()],");
    expect(calendarOnly).not.toContain("@open-workspace/email");
    expect(calendarOnly).not.toContain("ai: {");

    // Core alone: no mail, so no AI either.
    const coreOnly = await project(["--modules", "none"]);

    expect(coreOnly).toContain("modules: [],");
    expect(coreOnly).not.toContain("@open-workspace/email");
    expect(coreOnly).not.toContain("ai: {");
  });

  test("is a deployable Alchemy project for the answers", async () => {
    const state = world({
      environment: { token: "ci", accountId: ACME.id },
      zones: { [ACME.id]: acmeZones },
    });

    const run = await create(
      [
        "acme-workspace",
        "--yes",
        "--domains",
        "acme.com,acme.org",
        "--ai",
        "anthropic",
        "--no-deploy",
      ],
      [],
      state,
      { env: { ANTHROPIC_API_KEY: "sk-ant-test" } }
    );

    expect(run.exitCode).toBe(0);
    expect(readdirSync(join(run.cwd, "acme-workspace")).sort()).toEqual([
      ".env",
      ".gitignore",
      "README.md",
      "alchemy.run.ts",
      "package.json",
      "tsconfig.json",
    ]);

    const manifest = z
      .object({
        name: z.string(),
        scripts: z.record(z.string(), z.string()),
        devDependencies: z.record(z.string(), z.string()),
      })
      .parse(JSON.parse(read(run.cwd, "package.json")));

    expect(manifest.name).toBe("acme-workspace");
    // One stage for everyone who deploys it, not Alchemy's live_$USER.
    expect(manifest.scripts).toEqual({
      deploy: "alchemy deploy --stage production",
      plan: "alchemy plan --stage production",
      dev: "alchemy dev",
      destroy: "alchemy destroy --stage production",
      logs: "alchemy logs --tail --stage production",
      update: "bunx @open-workspace/create@latest update",
    });
    expect(read(run.cwd, "README.md")).toContain(
      "The workspace is Alchemy stage `production`, fixed in the `deploy`, `plan`,"
    );
    expect(manifest.devDependencies.alchemy).toBe(versions.alchemy);
    expect(manifest.devDependencies["@alchemy.run/cloudflare"]).toBe(
      versions.alchemy
    );

    const source = read(run.cwd, "alchemy.run.ts");
    const transpiler = new Bun.Transpiler({ loader: "ts" });

    expect(
      transpiler
        .scanImports(source)
        .map((entry) => entry.path)
        .sort()
    ).toEqual([
      "@alchemy.run/cloudflare",
      "@open-workspace/calendar/alchemy",
      "@open-workspace/core/alchemy",
      "@open-workspace/email/alchemy",
      "alchemy",
      "effect/Effect",
    ]);
    expect(() => transpiler.transformSync(source)).not.toThrow();
    // The deploy prints the stack's result: only the URL, not every endpoint.
    expect(source).toContain("return workspace.url;");
    expect(source).toContain('hostname: "workspace.acme.com"');
    expect(source).toContain('domains: ["acme.com","acme.org"]');
    expect(source).toContain('apiKeyEnv: "ANTHROPIC_API_KEY"');
    // Every module, and with AI the calendar's search of incoming mail.
    expect(source).toContain("modules: [Email(), Calendar()]");
    expect(source).toContain(
      'mail_events: { enabled: true, provider: "anthropic", model: "claude-haiku-5-5" }'
    );
    expect(source).toContain("state: Cloudflare.state()");

    expect(read(run.cwd, ".env")).toContain("ANTHROPIC_API_KEY=sk-ant-test");
    expect(run.transcript).toContain(
      "Using ANTHROPIC_API_KEY from the environment."
    );
  });
});
