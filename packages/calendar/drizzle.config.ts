import { defineConfig } from "drizzle-kit";

// The calendar's D1 tables, in the workspace database next to core's and
// mail's. Migrations ship with the package and run on deploy, recorded as
// the calendar module's: never rename the module or its files.
export default defineConfig({
  schema: "./worker/schema.ts",
  out: "./migrations",
  dialect: "sqlite",
});
