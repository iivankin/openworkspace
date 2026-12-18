// The editor on its harness page, in every browser installed.
//   bunx playwright test -c packages/email/app/editor/e2e
import { existsSync } from "node:fs";

import { defineConfig, devices, firefox } from "playwright/test";

export default defineConfig({
  testDir: ".",
  fullyParallel: true,
  reporter: "list",
  use: { baseURL: "http://localhost:5191" },
  webServer: {
    command: "bunx vite --config ../harness/vite.config.ts",
    url: "http://localhost:5191",
    reuseExistingServer: true,
    cwd: import.meta.dirname,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    // Firefox runs where it is installed (`bunx playwright install firefox`).
    ...(existsSync(firefox.executablePath())
      ? [{ name: "firefox", use: { ...devices["Desktop Firefox"] } }]
      : []),
  ],
});
