/**
 * The browser app with hot reload while you work on it: Vite serves app/ on
 * :5174 and proxies the Worker (the dev stack on :5173, `bun run dev` at the
 * repo root) for everything the app calls. Sign in with "Open the demo".
 *
 *   bun packages/core/dev/client-dev.ts
 */
import { join, resolve } from "node:path";

import { createServer } from "vite";

import { workspaceModulesPlugin } from "../alchemy/client.ts";

const packageDir = resolve(import.meta.dirname, "..");
const worker = process.env.WORKER_ORIGIN ?? "http://localhost:5173";
const modules = [{ entry: resolve(packageDir, "../email/app/client.ts") }];

const proxied = [
  "/api",
  "/oauth",
  "/saml/sso",
  "/saml/metadata",
  "/saml/launch",
  "/saml/resume",
  "/.well-known",
  "/mcp",
  "/jmap",
  "/manifest.webmanifest",
];

const server = await createServer({
  configFile: false,
  root: join(packageDir, "app"),
  publicDir: join(packageDir, "app", "public"),
  plugins: [workspaceModulesPlugin(modules)],
  resolve: { dedupe: ["effect"] },
  server: {
    port: Number(process.env.PORT ?? 5174),
    strictPort: true,
    proxy: Object.fromEntries(
      proxied.map((path) => [
        path,
        {
          target: worker,
          changeOrigin: true,
          ws: true,
          // The Worker accepts writes and sockets only from its own origin.
          configure: (proxy: {
            on: (
              event: string,
              listener: (request: {
                setHeader: (name: string, value: string) => void;
              }) => void
            ) => void;
          }) => {
            proxy.on("proxyReq", (request) =>
              request.setHeader("origin", worker)
            );
            proxy.on("proxyReqWs", (request) =>
              request.setHeader("origin", worker)
            );
          },
        },
      ])
    ),
  },
});

await server.listen();

server.printUrls();
