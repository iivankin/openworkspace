import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { moduleFiles, moduleNames } from "../../module-templates.ts";

/**
 * `create module` writes a module that type-checks with the tsconfigs it
 * writes: the server half, and the app with `strict` and
 * `exactOptionalPropertyTypes`, which Effect UI needs. The
 * project's node_modules links this checkout's core and the packages core
 * resolves, so nothing is installed.
 */

const packagesDir = resolve(import.meta.dirname, "../../..");
const fromCore = createRequire(join(packagesDir, "core", "package.json"));

const project = realpathSync(
  mkdtempSync(join(tmpdir(), "openworkspace-module-"))
);

afterAll(() => rmSync(project, { recursive: true, force: true }));

function link(name: string, target: string) {
  const path = join(project, "node_modules", name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, "dir");
}

const names = moduleNames("time-off");
const outputs: { config: string; output: string; exitCode: number }[] = [];

beforeAll(() => {
  link("@open-workspace/core", join(packagesDir, "core"));

  for (const name of [
    "effect",
    "drizzle-orm",
    "drizzle-kit",
    "lucide",
    "@types/node",
  ]) {
    link(name, dirname(fromCore.resolve(`${name}/package.json`)));
  }

  for (const [path, contents] of Object.entries(moduleFiles(names))) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), contents);
  }

  // Fails to type-check unless the app's tsconfig keeps the setting.
  writeFileSync(
    join(project, "modules", names.name, "app", "exact-optional-probe.ts"),
    `// @ts-expect-error: an optional property can't be set to undefined\nexport const probe: { title?: string } = { title: undefined };\n`
  );

  const tsc = join(
    dirname(fromCore.resolve("typescript/package.json")),
    "bin",
    "tsc"
  );

  // The server half, then the browser app with Effect UI's settings.
  for (const config of [`modules/${names.name}`, `modules/${names.name}/app`]) {
    const run = Bun.spawnSync(["bun", tsc, "-p", config], {
      cwd: project,
      stdout: "pipe",
      stderr: "pipe",
    });

    outputs.push({
      config,
      output: `${run.stdout.toString()}${run.stderr.toString()}`,
      exitCode: run.exitCode,
    });
  }
  // Two whole type-checks: seconds on a CI runner.
}, 120_000);

it("a generated module type-checks with its own tsconfigs", () => {
  expect(outputs).toEqual([
    { config: `modules/${names.name}`, output: "", exitCode: 0 },
    { config: `modules/${names.name}/app`, output: "", exitCode: 0 },
  ]);
});
