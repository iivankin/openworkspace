import { z } from "zod";

import { versions } from "./templates";

/**
 * `bunx @open-workspace/create module <name>`: the files of a new module in
 * a deployment project (`modules/<name>/`), and the edits that wire it in.
 * Pure functions; module.ts writes their results.
 */

/** Module names: lowercase words joined by dashes. They also name scopes, so no digits. */
export const MODULE_NAME = /^[a-z]+(?:-[a-z]+)*$/u;

/** What the generated module imports, at the versions core is built with. */
export const moduleDependencies = {
  "drizzle-orm": "0.45.4",
  effect: versions.effect,
  lucide: "1.89.0",
} satisfies Record<string, string>;

export const moduleDevDependencies = {
  "drizzle-kit": "0.31.11",
} satisfies Record<string, string>;

export type ModuleNames = {
  /** The module's id and folder, e.g. "time-off". */
  name: string;
  /** Its Alchemy factory, e.g. "TimeOff". */
  pascal: string;
  /** Its server factory, e.g. "timeOff". */
  camel: string;
  /** Its constants' prefix, e.g. "TIME_OFF". */
  constant: string;
  /** Its scope group and table prefix, e.g. "time_off". */
  snake: string;
  /** What people read, e.g. "Time off". */
  label: string;
};

export function moduleNames(name: string) {
  if (!MODULE_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a module name: use lowercase letters, words joined by dashes (e.g. time-off)`
    );
  }

  const words = name.split("-");
  const [first = "", ...rest] = words;

  const capital = (word: string) =>
    word.charAt(0).toUpperCase() + word.slice(1);

  return {
    name,
    pascal: words.map(capital).join(""),
    camel: first + rest.map(capital).join(""),
    constant: words.join("_").toUpperCase(),
    snake: words.join("_"),
    label: capital(words.join(" ")),
  };
}

/** The module's files, by path relative to the project. */
export function moduleFiles(names: ModuleNames) {
  const { name, pascal, camel, constant, snake, label } = names;
  const dir = `modules/${name}`;

  return {
    [`${dir}/shared/module.ts`]: `import type { WebhookEventDeclaration } from "@open-workspace/core/shared";

/**
 * The module's id, repeated by its three halves. Its migrations are
 * recorded as modules/${name}/<file>, so it never changes.
 */
export const ${constant}_MODULE = "${name}";

/** Where its app lives in the browser. */
export const ${constant}_PATH = "/${name}";

/** The OAuth scopes an app (an MCP client) needs for its endpoints and tools. */
export const ${constant}_READ_SCOPE = "${snake}.read";
export const ${constant}_WRITE_SCOPE = "${snake}.write";

/** The scopes as the consent screen lists them. An app that asks for nothing may read. */
export const ${camel}OauthScopes = {
  group: "${snake}",
  title: "${label}",
  scopes: [
    { id: ${constant}_READ_SCOPE, label: "Read your ${label.toLowerCase()} items", byDefault: true },
    { id: ${constant}_WRITE_SCOPE, label: "Add ${label.toLowerCase()} items as you" },
  ],
};

/** The webhook events the module sends, offered in the webhook editor. */
export const ${camel}WebhookEvents: Record<string, WebhookEventDeclaration> = {
  "${snake}.item_created": {
    label: "${label} item created",
    description: "When someone adds an item, with its title and author.",
  },
};
`,
    [`${dir}/worker/schema.ts`]: `import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "@open-workspace/core/schema";

/**
 * The module's D1 tables, next to core's in the workspace's database. After
 * a change, \`bun run db:generate:${name}\` writes the migration.
 */
export const ${camel}Items = sqliteTable("${snake}_items", {
  id: text("id").primaryKey(),
  authorUserId: text("author_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql\`(unixepoch() * 1000)\`),
});
`,
    [`${dir}/shared/api.ts`]: `import { Schema, SchemaTransformation } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { ApiFailure, Authenticated, OAuthScope } from "@open-workspace/core/shared/api";
import { ${constant}_READ_SCOPE, ${constant}_WRITE_SCOPE } from "./module";

/**
 * The module's JSON API, shared by the Worker (worker/api.ts) and the
 * browser (app/api.ts). Bodies keep the workspace's wire format:
 * \`{ ok: true, ... }\`, and \`ApiFailure\` (\`{ ok: false, error: { code, message } }\`).
 */
const ok = { ok: Schema.Literal(true) };

export const ${pascal}Item = Schema.Struct({ id: Schema.String, title: Schema.String });

/** The person's items, under /api/${name}; each endpoint names the OAuth scope a token needs. */
export class ${pascal}Group extends HttpApiGroup.make("items")
  .add(
    HttpApiEndpoint.get("list", "/api/${name}", {
      success: Schema.Struct({ ...ok, items: Schema.Array(${pascal}Item) }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [${constant}_READ_SCOPE] }),
    HttpApiEndpoint.post("create", "/api/${name}", {
      payload: Schema.Struct({
        title: Schema.String.pipe(Schema.decodeTo(Schema.String, SchemaTransformation.trim()))
          .check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      }),
      success: Schema.Struct({ ...ok, item: ${pascal}Item }).pipe(HttpApiSchema.status(201)),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [${constant}_WRITE_SCOPE] }),
  )
  // A session cookie, or an app's token with the endpoint's scope; provides CurrentUser.
  .middleware(Authenticated) {}

export class ${pascal}Api extends HttpApi.make("${name}").add(${pascal}Group) {}
`,
    [`${dir}/worker/api.ts`]: `import { desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  type MountedApi,
  createDb,
  createId,
  deferWebhookTask,
  queueWebhookEvent,
  run,
  WorkerRequest,
} from "@open-workspace/core/module";
import { CurrentUser } from "@open-workspace/core/shared/api";
import { ${pascal}Api } from "../shared/api";
import { ${camel}Items } from "./schema";

const ItemsHandlers = HttpApiBuilder.group(${pascal}Api, "items", (handlers) =>
  handlers
    .handle("list", () =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;
        const rows = yield* run(() =>
          createDb(c.env.DB).select().from(${camel}Items)
            .where(eq(${camel}Items.authorUserId, user.id))
            .orderBy(desc(${camel}Items.createdAt)),
        );
        return { ok: true as const, items: rows.map((row) => ({ id: row.id, title: row.title })) };
      }),
    )
    .handle("create", ({ payload }) =>
      Effect.gen(function* () {
        const c = yield* WorkerRequest;
        const { user } = yield* CurrentUser;
        const item = { id: createId("${snake.slice(0, 8)}"), title: payload.title };
        yield* run(() => createDb(c.env.DB).insert(${camel}Items).values({ ...item, authorUserId: user.id }));
        // Webhooks go out from the queue; a failure to queue never fails the request.
        deferWebhookTask((eventId) => queueWebhookEvent(c.env, {
          eventId,
          eventType: "${snake}.item_created",
          occurredAt: Date.now(),
          source: { kind: "data", data: { item, author: { id: user.id, name: user.name } } },
        }));
        return { ok: true as const, item };
      }),
    ),
);

/** For \`WorkspaceModule.httpApi\`: core serves it under /api, and to the MCP tools. */
export const ${camel}HttpApi: MountedApi = {
  api: ${pascal}Api as never,
  handlers: ItemsHandlers,
};
`,
    [`${dir}/worker/mcp.ts`]: `import { type McpToolRegistrar, runTool } from "@open-workspace/core/module";
import { ${constant}_READ_SCOPE } from "../shared/module";

/** MCP tools; each registered through \`tool(scope)\` and backed by the module's own API, called in-process. */
export const register${pascal}Tools: McpToolRegistrar = (tool, { api }) => {
  tool(${constant}_READ_SCOPE)(
    "list_${snake}_items",
    {
      title: "List ${label.toLowerCase()} items",
      description: "List the signed-in person's ${label.toLowerCase()} items, newest first.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => runTool(() => api.json("/${name}")),
  );
};
`,
    [`${dir}/worker/module.ts`]: `import type { WorkspaceModule } from "@open-workspace/core/module";
import { ${constant}_MODULE, ${camel}OauthScopes, ${camel}WebhookEvents } from "../shared/module";
import { ${camel}HttpApi } from "./api";

/** The module's Worker half; the generated Worker entry calls this factory (../index.ts). */
export function ${camel}() {
  return {
    name: ${constant}_MODULE,
    httpApi: ${camel}HttpApi,
    oauthScopes: ${camel}OauthScopes,
    webhookEvents: ${camel}WebhookEvents,
    mcpTools: () => import("./mcp").then((tools) => tools.register${pascal}Tools),
  } satisfies WorkspaceModule;
}
`,
    [`${dir}/index.ts`]: `// The module's server entry: its default export is the factory of its WorkspaceModule.
export { ${camel} as default } from "./worker/module";
`,
    [`${dir}/alchemy.ts`]: `import { join } from "node:path";
import type { WorkspaceModuleInfra } from "@open-workspace/core/alchemy";
import { ${constant}_MODULE } from "./shared/module";

/** The module's Alchemy half: \`OpenWorkspace({ modules: [${pascal}()] })\`. */
export function ${pascal}() {
  return {
    name: ${constant}_MODULE,
    server: { entry: join(import.meta.dirname, "index.ts") },
    migrations: join(import.meta.dirname, "migrations"),
    client: { entry: join(import.meta.dirname, "app", "client.ts") },
  } satisfies WorkspaceModuleInfra;
}
`,
    [`${dir}/app/client.ts`]: `import type { ClientModule } from "@open-workspace/core/ui";
import { lazyFallback } from "@open-workspace/core/ui";
import { Component } from "effect/ui";
import { Boxes } from "lucide";
import { ${constant}_MODULE, ${constant}_PATH, ${camel}WebhookEvents } from "../shared/module";

/** The screen is its own chunk, loaded when it is first shown. */
const ItemsPage = Component.lazy("${pascal}ItemsPage", () =>
  import("./ItemsPage.ts").then((module) => module.ItemsPage),
);

/** The module's part of the browser app: its place in the rail and its screen. */
const ${camel}Client: ClientModule = {
  name: ${constant}_MODULE,
  app: { label: "${label}", icon: Boxes, path: ${constant}_PATH },
  routes: [{
    prefix: ${constant}_PATH,
    view: (h) =>
      ItemsPage(h, {
        key: "${name}",
        fallback: lazyFallback(h, 3),
      }),
  }],
  webhookEvents: ${camel}WebhookEvents,
};

export default ${camel}Client;
`,
    [`${dir}/app/api.ts`]: `import { Context, Layer } from "effect";
import { HttpApiClient } from "effect/http-api";
import { Query, UiHttpApi } from "effect/ui";
import { ${pascal}Api } from "../shared/api";

/** The API's typed client; the app provides the HttpClient. */
export class ${pascal}Client extends Context.Service<${pascal}Client, HttpApiClient.ForApi<typeof ${pascal}Api>>()(
  "${name}/Client",
) {
  static readonly layer = Layer.effect(${pascal}Client, HttpApiClient.make(${pascal}Api));
}

/** Reads of items carry it; writes invalidate it. */
export const ItemsTag = Query.Tag("${name}/items");

export class GetItems extends UiHttpApi.QueryService<GetItems>()("${name}/GetItems", {
  api: ${pascal}Api,
  client: ${pascal}Client,
  group: "items",
  endpoint: "list",
  staleTime: "30 seconds",
  tags: [ItemsTag],
}) {}

export class CreateItem extends UiHttpApi.CommandService<CreateItem>()("${name}/CreateItem", {
  api: ${pascal}Api,
  client: ${pascal}Client,
  group: "items",
  endpoint: "create",
  invalidates: () => [ItemsTag],
}) {}
`,
    [`${dir}/app/ItemsPage.ts`]: `import { ApiFailure } from "@open-workspace/core/shared/api";
import { addToast, EmptyState, LoadFailed, LoadingRows, PageHeader, TextField } from "@open-workspace/core/ui";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Boxes } from "lucide";
import { CreateItem, GetItems, ${pascal}Client } from "./api";

const ItemForm = Validation.make({
  title: {
    required: "Give the item a title",
    // The API trims the title: spaces alone are no title.
    isEmpty: (value) => value.trim() === "",
    rules: [Validation.Rule.maxLength(200)],
  },
});

export const ItemsPageMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { value: Schema.String },
  SubmittedItemForm: {},
  SucceededCreateItem: {},
  FailedCreateItem: { message: Schema.String },
});

/** The endpoints' refusals, as the API declares them: their message is for people. */
const isRefusal = Schema.is(Schema.Union(ApiFailure));

const failureMessage = (error: ApiFailure | { readonly _tag: string }) =>
  isRefusal(error) ? error.error.message : "Couldn't reach the workspace. Try again.";

/** The app's screen: a form, and the person's items. Server data stays in the query, not the Model. */
export const ItemsPageNoDeps = Html.component({
  name: "${pascal}ItemsPage",
  model: Schema.Struct({ form: ItemForm.State, submitting: Schema.Boolean }),
  message: ItemsPageMessage,
  queries: { items: { query: GetItems, args: () => ({}) } },
  restore: (model) => ({ ...model, submitting: false }),
}).make({
  init: () => ({ form: ItemForm.init({ title: "" }), submitting: false }),
  update: {
    UpdatedTitle: ($, { value }) => $.evolve({ form: ItemForm.change("title", value) }),
    SubmittedItemForm: ($) => {
      if ($.model.submitting) return $.model;
      const form = ItemForm.submit($.model.form);
      return Option.match(ItemForm.validate(form).value, {
        onNone: () => $.evolve({ form }),
        onSome: ({ title }) =>
          $.evolve({ form, submitting: true }).run(
            CreateItem.make({ payload: { title } }).pipe(
              Command.match({
                onSuccess: () => ItemsPageMessage.SucceededCreateItem(),
                onFailure: (error) => ItemsPageMessage.FailedCreateItem({ message: failureMessage(error) }),
              }),
            ),
          ),
      });
    },
    SucceededCreateItem: ($) => $.evolve({ form: ItemForm.init({ title: "" }), submitting: false }),
    FailedCreateItem: ($, { message }) =>
      $.evolve({ submitting: false }).send(ToastProvider, addToast("${name}", message, "error")),
  },
  view: (h, model) =>
    h.div.class("page").children(
      PageHeader(h, "${label}"),
      h.form
        .attrs({ "aria-label": "New item", novalidate: "" })
        .on("submit", ItemsPageMessage.SubmittedItemForm())
        .children(
          TextField(h, {
            key: "title",
            label: "Title",
            placeholder: "Add an item",
            value: model.form.values.title,
            field: ItemForm.validate(model.form).fields.title,
            onUpdate: (value) => ItemsPageMessage.UpdatedTitle({ value }),
          }),
          h.button.class("btn btn-primary").attr("type", "submit").disabled(model.submitting).children("Add"),
        ),
      AsyncResult.match(h.queries.items, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "your items"),
        onSuccess: ({ value }) =>
          value.items.length === 0
            ? EmptyState(h, { icon: Boxes, title: "Nothing yet", detail: "Items you add are listed here." })
            : h.ul.class("group").children(
                value.items.map((item) => h.li.key(item.id).class("row").children(item.title)),
              ),
      }),
    ),
});

export const ItemsPage = ItemsPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetItems.layer, CreateItem.layer).pipe(Layer.provide(${pascal}Client.layer))),
);
`,
    [`${dir}/app/env.d.ts`]: `// Vite bundles the module's client with core's app: a stylesheet import adds its CSS.
declare module "*.css";
`,
    [`${dir}/drizzle.config.ts`]: `import { defineConfig } from "drizzle-kit";

// Migrations ship with the module and run on deploy, recorded as
// modules/${name}/<file>: never rename the module or a migration.
export default defineConfig({
  schema: "./worker/schema.ts",
  out: "./migrations",
  dialect: "sqlite",
});
`,
    // The server half (worker, shared, alchemy) type-checks with core's
    // server code, which it imports as source.
    [`${dir}/tsconfig.json`]: `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "ESNext.TypedArrays", "DOM", "DOM.Iterable"],
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          isolatedModules: true,
          verbatimModuleSyntax: true,
          resolveJsonModule: true,
          allowImportingTsExtensions: true,
          types: ["node"],
        },
        include: ["."],
        exclude: ["app"],
      },
      null,
      2
    )}\n`,
    // The browser app: Effect UI needs `strict` and
    // `exactOptionalPropertyTypes`, or some component types are inferred too
    // widely and mounting them fails to type-check.
    [`${dir}/app/tsconfig.json`]: `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          exactOptionalPropertyTypes: true,
          skipLibCheck: true,
          noEmit: true,
          isolatedModules: true,
          verbatimModuleSyntax: true,
          allowImportingTsExtensions: true,
          types: [],
        },
        // Core's browser API reads the build's module list, a Vite virtual module.
        include: [
          ".",
          "../../../node_modules/@open-workspace/core/app/modules/virtual.d.ts",
        ],
      },
      null,
      2
    )}\n`,
  };
}

/** The lines that put the module in `alchemy.run.ts`, for people to add by hand. */
export function wiringLines(names: ModuleNames) {
  return {
    importLine: `import { ${names.pascal} } from "./modules/${names.name}/alchemy.ts";`,
    entry: `${names.pascal}()`,
  };
}

/**
 * `alchemy.run.ts` with the module imported and listed in `modules`, or null
 * when that cannot be done safely: no single `modules: [...]` on one line.
 * An already wired file comes back unchanged.
 */
export function wireAlchemyRun(source: string, names: ModuleNames) {
  const { importLine, entry } = wiringLines(names);

  if (source.includes(importLine)) return source;

  const lists = [
    ...source.matchAll(/^(\s*modules:\s*\[)([^\]\n]*)(\],?)\s*$/gmu),
  ];

  const imports = [...source.matchAll(/^import .*;\s*$/gmu)];
  const [list] = lists;
  const lastImport = imports.at(-1);

  if (lists.length !== 1 || !list || !lastImport) return null;
  const [line, opening, listItems, closing] = list;
  const items = listItems.trim();
  const listed = `${opening}${items ? `${items.replace(/,\s*$/u, "")}, ` : ""}${entry}${closing}`;

  let wired =
    source.slice(0, list.index) +
    listed +
    source.slice(list.index + line.replace(/\s*$/u, "").length);

  const end = lastImport.index + lastImport[0].trimEnd().length;
  wired = `${wired.slice(0, end)}\n${importLine}${wired.slice(end)}`;

  return wired;
}

const stringRecord = z.record(z.string(), z.string());

/** A package.json, the fields edited here; every other field is kept as it is. */
const packageManifestSchema = z.looseObject({
  dependencies: stringRecord.optional(),
  devDependencies: stringRecord.optional(),
  scripts: stringRecord.optional(),
});

/**
 * The project's package.json with what the module needs added: its
 * dependencies (versions already there are kept) and its migration script.
 */
export function withModuleDependencies(
  packageJson: string,
  names: ModuleNames
) {
  const manifest = packageManifestSchema.parse(JSON.parse(packageJson));

  // A project lists effect (and Alchemy's) in devDependencies: keep it there.
  const missing = Object.entries(moduleDependencies).filter(
    ([name]) => !manifest.devDependencies?.[name]
  );

  manifest.dependencies = {
    ...Object.fromEntries(missing),
    ...manifest.dependencies,
  };
  manifest.devDependencies = {
    ...moduleDevDependencies,
    ...manifest.devDependencies,
  };
  manifest.scripts = {
    ...manifest.scripts,
    [`db:generate:${names.name}`]: `cd modules/${names.name} && drizzle-kit generate`,
  };

  const sort = (record: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(record).sort(([a], [b]) => a.localeCompare(b))
    );

  manifest.dependencies = sort(manifest.dependencies);
  manifest.devDependencies = sort(manifest.devDependencies);

  return `${JSON.stringify(manifest, null, 2)}\n`;
}
