// The editor alone on a page, for the Playwright tests in ../e2e.
//   bunx vite --config packages/email/app/editor/harness/vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
  root: import.meta.dirname,
  server: { port: 5191, strictPort: true },
  logLevel: "warn",
});
