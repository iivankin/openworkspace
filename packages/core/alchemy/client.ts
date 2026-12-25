import { cpSync } from "node:fs";
import { join, resolve } from "node:path";

import { build } from "vite";
import type { InlineConfig, Plugin } from "vite";

/** The package root, one up from alchemy/. */
const packageDir = resolve(import.meta.dirname, "..");

/** A module's part of the browser app. */
export type WorkspaceModuleClient = {
  /**
   * Absolute path of the module's client entry, which default-exports its
   * `ClientModule` (see `app/modules/contract.ts`).
   */
  entry: string;
  /** Folders served as they are: `from` is copied to `/<to>` in the app. */
  assets?: { from: string; to: string }[];
};

const modulesId = "virtual:open-workspace/modules";

/**
 * Serves `virtual:open-workspace/modules`, the list of the modules' client
 * entries.
 */
export function workspaceModulesPlugin(modules: WorkspaceModuleClient[]) {
  return {
    name: "open-workspace:modules",
    enforce: "pre",
    resolveId(source) {
      return source === modulesId ? `\0${modulesId}` : undefined;
    },
    load(id) {
      if (id !== `\0${modulesId}`) return undefined;

      return [
        ...modules.map(
          (module, index) =>
            `import module${index} from ${JSON.stringify(module.entry)};`
        ),
        `export default [${modules.map((_, index) => `module${index}`).join(", ")}];`,
      ].join("\n");
    },
  } satisfies Plugin;
}

/**
 * Puts the entry's stylesheet (app.css, the base) before those of the chunks
 * it imports. Vite links an entry's own styles last, where the base would
 * win over a screen's rules of the same weight.
 */
function baseStylesFirst() {
  return {
    name: "open-workspace:base-styles-first",
    transformIndexHtml: {
      order: "post",
      handler(html, { chunk }) {
        const base = chunk?.viteMetadata?.importedCss ?? new Set<string>();

        const isBase = (link: string) =>
          [...base].some((file) => link.includes(file));

        const links =
          html.match(/[ \t]*<link rel="stylesheet"[^>]*>\n?/gu) ?? [];

        const ordered = [
          ...links.filter(isBase),
          ...links.filter((link) => !isBase(link)),
        ];

        let page = html;

        for (const link of links) page = page.replace(link, "");

        return page.replace("</head>", () => `${ordered.join("")}</head>`);
      },
    },
  } satisfies Plugin;
}

/**
 * Vite's config for the browser app with these modules. The app's root is
 * app/: index.html, the entry, and public/ (service worker, icons,
 * `_headers`).
 */
function clientConfig(props: {
  modules: WorkspaceModuleClient[];
  outDir: string;
}) {
  const appDir = join(packageDir, "app");

  return {
    configFile: false,
    root: appDir,
    // The service worker, icons and `_headers`, served as they are.
    publicDir: join(appDir, "public"),
    logLevel: "warn",
    plugins: [workspaceModulesPlugin(props.modules), baseStylesFirst()],
    resolve: {
      // Modules import Effect too; the app needs one copy, one set of type ids.
      dedupe: ["effect"],
    },
    build: { outDir: props.outDir, emptyOutDir: true },
  } satisfies InlineConfig;
}

/** Builds the browser app from core's UI and the modules' client entries. */
export async function buildClient(props: {
  modules: WorkspaceModuleClient[];
  outDir: string;
}) {
  // Vite sets NODE_ENV for its build; leave the deploying process as it was.
  const nodeEnv = process.env.NODE_ENV;

  try {
    await build({ ...clientConfig(props), mode: "production" });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }

  for (const asset of props.modules.flatMap((module) => module.assets ?? [])) {
    cpSync(asset.from, join(props.outDir, asset.to), { recursive: true });
  }

  return props.outDir;
}

// `bun run build`: core's app without modules, in dist/client, to check the
// build. Deployments build it with their modules (`OpenWorkspace`).
if (import.meta.main) {
  const outDir = join(packageDir, "dist", "client");
  await buildClient({ modules: [], outDir });
  console.log(`Built ${outDir}`);
}
